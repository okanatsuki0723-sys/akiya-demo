// 専用アプリ内の地図(キャンバス描画)。端末内の道路データと記録で描く。
// 背景の写真(最新・昔の空中写真)と重ねる情報(ハザード)は、本人が選んだときだけ、見ている範囲の分を読み込む。
// 色だけに頼らず、線種(実線・点線・破線)・記号(✓ ! ✕ ⚠ ▶)でも区別する。
import { subPolyline } from '../core/geo.js';
import { ancestorOf, findLayer, tileCorner, tilesForView, zoomFor } from '../core/tiles.js';
import { camFor } from '../core/nativemap.js';
import { fmtLen, pathLength, segmentLengths } from '../core/measure.js';
import { edgeView, subtractIntervals } from '../core/coverage.js';
import { BICYCLE_TURN, isFrontageRoad, turnBetween } from '../core/turns.js';
export const DEFAULT_LAYERS = { roads: true, track: true, inspected: true, candidate: true, planned: true, revisit: true, props: true, gaps: true, base: null, overlay: null };
/** 読み込んだ航空写真を覚えておく枚数(古いものから捨てる) */
const TILE_CACHE_MAX = 700;
/** 読み込みに失敗した写真を、もう一度試すまでの時間 */
const TILE_RETRY_MS = 60_000;
export const COLORS = {
    road: '#7b8794',
    roadFaint: '#c3cad2',
    track: '#1565c0',
    trackTransit: '#64a1e6',
    done: '#1e8e3e',
    candidate: '#34a853',
    /** まだ走っていない、家が面した道 */
    todo: '#f29900',
    plan: '#7b1fa2',
    /** 次に曲がるところまで */
    planNext: '#0b57d0',
    revisit: '#f57c00',
    excluded: '#3c4043',
    gap: '#b3261e',
    me: '#1a73e8'
};
function offsetPts(pts, d) {
    const out = [];
    for (let i = 0; i < pts.length; i++) {
        const a = pts[Math.max(0, i - 1)];
        const b = pts[Math.min(pts.length - 1, i + 1)];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const l = Math.hypot(dx, dy) || 1;
        // 進行方向の左 = (-dy, dx)
        out.push({ x: pts[i].x + (-dy / l) * d, y: pts[i].y + (dx / l) * d });
    }
    return out;
}
export class MapView {
    canvas;
    ctx;
    model = null;
    cx = 0;
    cy = 0;
    scale = 1;
    dpr = 1;
    follow = false;
    /** 道順の確認で「回る順番を見る」:道順の何割まで進んだか(0〜1)。null なら描かない */
    previewFrac = null;
    onTap = () => { };
    onUserMove = () => { };
    /** 指でつまむ・ホイールで拡大縮小したとき(ナビの自動の拡大をしばらく止める) */
    onUserZoom = () => { };
    /** 動かし終わった(指を離した・滑りが止まった・拡大縮小が終わった)ときに呼ぶ */
    onMoveEnd = () => { };
    pointers = new Map();
    lastPinch = 0;
    dragMoved = 0;
    raf = 0;
    tiles = new Map();
    /** 1つ前の背景(切り替えた直後、新しい写真が読めるまで下に描いて白く抜けないようにする) */
    prevBase = null;
    curBase = null;
    /** ＋−ボタンの滑らかな拡大縮小・指を離したあとの慣性 */
    anim = null;
    vel = { x: 0, y: 0, t: 0 };
    glide = 0;
    /** 航空写真が読み込めなかったとき(通信なしなど)に呼ぶ */
    onAerialError = () => { };
    /** 画面の回転(ラジアン。進む向きを上にするとき)。目標へ滑らかに近づける */
    rot = 0;
    rotGoal = 0;
    rotRaf = 0;
    /** なぞる(指1本で動かすと、地図を動かす代わりに線を描く) */
    traceMode = false;
    onTrace = () => { };
    tracing = false;
    /** 画面の細かさの上限(斜めから見るときは大きな画面を描くので下げる) */
    maxDpr = 3;
    /**
     * 背景の写真を描かず、キャンバスを透明にして、下に敷いた端末の衛星写真(Apple)を見せる。
     * そのあいだは描くたびに onCamera で地図の映し方を知らせる(下の地図を同じ所に合わせるため)。
     */
    underlay = false;
    onCamera = null;
    /** 拡大の上限(1m が何 px)。下の地図がそれ以上寄れないときは下げる */
    maxScale = 40;
    /**
     * 現在地を追いかけるとき、自分の印を画面の真ん中より下に置く割合(画面の高さに対して)。
     * ナビで進む向きを上にしているとき、Google マップのように前の道を広く見せる
     */
    followLead = 0;
    /** 自分の印を、前の位置から新しい位置へなめらかに動かす(1秒に1回の位置でも跳ばないように) */
    meAnim = null;
    constructor(canvas) {
        this.canvas = canvas;
        this.ctx = canvas.getContext('2d');
        canvas.addEventListener('pointerdown', (e) => this.down(e));
        canvas.addEventListener('pointermove', (e) => this.move(e));
        canvas.addEventListener('pointerup', (e) => this.up(e));
        canvas.addEventListener('pointercancel', (e) => this.up(e));
        canvas.addEventListener('wheel', (e) => {
            e.preventDefault();
            this.zoomAt(e.offsetX, e.offsetY, Math.exp(-e.deltaY * 0.0015));
            this.onUserZoom();
        }, { passive: false });
        new ResizeObserver(() => this.resize()).observe(canvas);
        this.resize();
    }
    setModel(m) {
        const prev = this.model?.me ?? null;
        this.model = m;
        if (m.me) {
            const cur = this.meNow();
            const jump = !prev || !cur || Math.hypot(m.me.x - cur.x, m.me.y - cur.y) > 60;
            if (jump)
                this.meAnim = null;
            else if (prev && (prev.x !== m.me.x || prev.y !== m.me.y))
                this.meAnim = { fx: cur.x, fy: cur.y, tx: m.me.x, ty: m.me.y, t0: performance.now() };
        }
        else
            this.meAnim = null;
        if (this.follow && m.me)
            this.centerOnMe();
        this.requestDraw();
    }
    /** いま描く自分の位置(なめらかに動かしている途中なら、その途中の点) */
    meNow() {
        const me = this.model?.me;
        if (!me)
            return null;
        const a = this.meAnim;
        if (!a)
            return { x: me.x, y: me.y };
        const k = Math.min(1, (performance.now() - a.t0) / 900);
        if (k >= 1)
            return { x: a.tx, y: a.ty };
        return { x: a.fx + (a.tx - a.fx) * k, y: a.fy + (a.ty - a.fy) * k };
    }
    /** 追いかけているとき:自分の印が画面の決まった所に来るよう、地図の真ん中を合わせる */
    centerOnMe() {
        const p = this.meNow();
        if (!p)
            return;
        const lead = (this.followLead * (this.canvas.clientHeight || 0)) / this.scale;
        const b = (this.upBearing * Math.PI) / 180;
        this.cx = p.x + Math.sin(b) * lead;
        this.cy = p.y + Math.cos(b) * lead;
    }
    /** 回る順番を見せる点の位置(道順の 0〜1)。null で消す */
    setPreview(frac) {
        this.previewFrac = frac;
        this.requestDraw();
    }
    setFollow(on) {
        this.follow = on;
        if (on && this.model?.me) {
            this.centerOnMe();
            this.requestDraw();
        }
    }
    /** 範囲(平面メートル座標)が画面に収まるように合わせる。pad は画面の余白(px) */
    fitBounds(b, pad = 24) {
        const w = Math.max(50, (this.canvas.clientWidth || 360) - pad * 2);
        const h = Math.max(50, (this.canvas.clientHeight || 480) - pad * 2);
        this.cx = (b.minX + b.maxX) / 2;
        this.cy = (b.minY + b.maxY) / 2;
        this.scale = Math.max(0.2, Math.min(this.maxScale, 6, Math.min(w / Math.max(20, b.maxX - b.minX), h / Math.max(20, b.maxY - b.minY))));
        this.requestDraw();
    }
    /** 拡大の上限を変える(いまそれより寄っていれば戻す) */
    setMaxScale(s) {
        this.maxScale = Math.max(0.2, s);
        if (this.anim && this.anim.s1 > this.maxScale)
            this.anim.s1 = this.maxScale;
        if (this.scale > this.maxScale) {
            this.scale = this.maxScale;
            this.requestDraw();
        }
    }
    /** いまの縮尺(1m が何ピクセルか) */
    get viewScale() {
        return this.scale;
    }
    get following() {
        return this.follow;
    }
    /**
     * 画面の上にする向き(方位、北=0・東=90)。null で北が上。
     * smooth なら少しずつ回す(曲がったときに画面が急に回らない)。
     */
    setUpBearing(deg, smooth = true) {
        const goal = deg == null ? 0 : (-deg * Math.PI) / 180;
        // いまの角度から近い回り方になるよう、2πの差をそろえる
        let d = goal - this.rot;
        d = Math.atan2(Math.sin(d), Math.cos(d));
        this.rotGoal = this.rot + d;
        if (!smooth) {
            this.rot = this.rotGoal;
            this.requestDraw();
            return;
        }
        if (this.rotRaf)
            return;
        let last = performance.now();
        const step = (now) => {
            const dt = Math.min(50, now - last);
            last = now;
            const k = 1 - Math.exp(-dt / 220);
            this.rot += (this.rotGoal - this.rot) * k;
            if (Math.abs(this.rotGoal - this.rot) < 0.002)
                this.rot = this.rotGoal;
            this.draw();
            this.rotRaf = this.rot === this.rotGoal ? 0 : requestAnimationFrame(step);
        };
        this.rotRaf = requestAnimationFrame(step);
    }
    /** 画面の上が向いている方位(北=0) */
    get upBearing() {
        return (((-this.rot * 180) / Math.PI) % 360 + 360) % 360;
    }
    fit() {
        const g = this.model?.graph;
        if (!g || g.nodes.length === 0)
            return;
        const b = g.bounds();
        this.cx = (b.minX + b.maxX) / 2;
        this.cy = (b.minY + b.maxY) / 2;
        const w = this.canvas.clientWidth || 360;
        const h = this.canvas.clientHeight || 480;
        this.scale = Math.min(w / (b.maxX - b.minX + 60), h / (b.maxY - b.minY + 60));
        this.requestDraw();
    }
    /** 平面メートル座標 → 地図キャンバス内の画面座標(試験・案内用) */
    toScreen(x, y) {
        return this.screenOf(x, y);
    }
    /** 平面メートル座標 → 回った画面の点 */
    screenOf(x, y) {
        const px = this.sx(x);
        const py = this.sy(y);
        if (this.rot === 0)
            return { x: px, y: py };
        const W2 = this.canvas.clientWidth / 2;
        const H2 = this.canvas.clientHeight / 2;
        const dx = px - W2;
        const dy = py - H2;
        const c = Math.cos(this.rot);
        const s = Math.sin(this.rot);
        return { x: dx * c - dy * s + W2, y: dx * s + dy * c + H2 };
    }
    /** 画面に表示されている範囲(平面メートル座標) */
    viewBounds() {
        const w = this.canvas.clientWidth;
        const h = this.canvas.clientHeight;
        const pts = [this.toWorld(0, 0), this.toWorld(w, 0), this.toWorld(0, h), this.toWorld(w, h)];
        return {
            minX: Math.min(...pts.map((q) => q.x)),
            maxX: Math.max(...pts.map((q) => q.x)),
            minY: Math.min(...pts.map((q) => q.y)),
            maxY: Math.max(...pts.map((q) => q.y))
        };
    }
    /** 画面の点(回っている画面) → 回る前の画面の点 */
    unrot(px, py) {
        if (this.rot === 0)
            return { x: px, y: py };
        const W2 = this.canvas.clientWidth / 2;
        const H2 = this.canvas.clientHeight / 2;
        const dx = px - W2;
        const dy = py - H2;
        const c = Math.cos(this.rot);
        const s = Math.sin(this.rot);
        return { x: dx * c + dy * s + W2, y: -dx * s + dy * c + H2 };
    }
    /** 画面の動き(回っている画面) → 回る前の画面の動き */
    unrotVec(dx, dy) {
        if (this.rot === 0)
            return { x: dx, y: dy };
        const c = Math.cos(this.rot);
        const s = Math.sin(this.rot);
        return { x: dx * c + dy * s, y: -dx * s + dy * c };
    }
    /** 画面の点 → 平面メートル座標 */
    toWorld(px, py) {
        const u = this.unrot(px, py);
        return { x: this.wx(u.x), y: this.wy(u.y) };
    }
    /** 画面の真ん中を中心に、滑らかに拡大(f>1)・縮小(f<1)する */
    zoomBy(f) {
        const W = this.canvas.clientWidth;
        const H = this.canvas.clientHeight;
        const s0 = this.scale;
        const s1 = Math.max(0.2, Math.min(this.maxScale, (this.anim ? this.anim.s1 : s0) * f));
        this.stopGlide();
        this.anim = { t0: performance.now(), dur: 260, s0, s1, px: W / 2, py: H / 2 };
        const step = (now) => {
            const a = this.anim;
            if (!a)
                return;
            const k = Math.min(1, (now - a.t0) / a.dur);
            const e = 1 - (1 - k) ** 3;
            const target = a.s0 * (a.s1 / a.s0) ** e;
            // 現在地を追いかけている間は、現在地を中心にしたまま拡大縮小する
            if (this.follow && this.model?.me) {
                this.scale = target;
                this.centerOnMe();
                this.requestDraw();
            }
            else
                this.zoomAt(a.px, a.py, target / this.scale);
            if (k < 1)
                requestAnimationFrame(step);
            else {
                this.anim = null;
                this.onMoveEnd();
            }
        };
        requestAnimationFrame(step);
    }
    /** 縮尺 s(1m が何 px)へ滑らかに合わせる(ナビの自動の拡大) */
    zoomTo(s) {
        const cur = this.anim ? this.anim.s1 : this.scale;
        if (Math.abs(Math.log(s / cur)) < 0.12)
            return; // 小さな差では動かさない(ちらつき防止)
        this.zoomBy(s / cur);
    }
    stopGlide() {
        if (this.glide)
            cancelAnimationFrame(this.glide);
        this.glide = 0;
    }
    centerOn(x, y, scale) {
        this.cx = x;
        this.cy = y;
        if (scale)
            this.scale = scale;
        this.requestDraw();
    }
    /** 大きさが変わったとき(斜めから見る表示の切り替えなど)に描き直す */
    relayout() {
        this.resize();
    }
    resize() {
        this.dpr = Math.min(this.maxDpr, window.devicePixelRatio || 1);
        const w = this.canvas.clientWidth;
        const h = this.canvas.clientHeight;
        this.canvas.width = Math.max(1, Math.round(w * this.dpr));
        this.canvas.height = Math.max(1, Math.round(h * this.dpr));
        this.requestDraw();
    }
    requestDraw() {
        if (this.raf)
            return;
        this.raf = requestAnimationFrame(() => {
            this.raf = 0;
            this.draw();
        });
    }
    sx(x) {
        return (x - this.cx) * this.scale + this.canvas.clientWidth / 2;
    }
    sy(y) {
        return (this.cy - y) * this.scale + this.canvas.clientHeight / 2;
    }
    wx(px) {
        return (px - this.canvas.clientWidth / 2) / this.scale + this.cx;
    }
    wy(py) {
        return this.cy - (py - this.canvas.clientHeight / 2) / this.scale;
    }
    zoomAt(spx, spy, f) {
        const u = this.unrot(spx, spy);
        const px = u.x;
        const py = u.y;
        const wx = this.wx(px);
        const wy = this.wy(py);
        this.scale = Math.max(0.2, Math.min(this.maxScale, this.scale * f));
        this.cx = wx - (px - this.canvas.clientWidth / 2) / this.scale;
        this.cy = wy + (py - this.canvas.clientHeight / 2) / this.scale;
        this.requestDraw();
    }
    down(e) {
        this.stopGlide();
        this.anim = null;
        this.vel = { x: 0, y: 0, t: performance.now() };
        try {
            this.canvas.setPointerCapture(e.pointerId);
        }
        catch {
            // 捕まえられない指(試験の合成イベントなど)でも操作は続ける
        }
        this.pointers.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
        this.dragMoved = 0;
        if (this.traceMode && this.pointers.size === 1) {
            this.tracing = true;
            const w = this.toWorld(e.offsetX, e.offsetY);
            this.onTrace('start', w.x, w.y);
            return;
        }
        if (this.tracing && this.pointers.size > 1) {
            // 2本目の指が来たら、なぞるのをやめて普通の操作(拡大縮小)へ
            this.tracing = false;
            this.onTrace('end', 0, 0);
        }
        if (this.pointers.size === 2) {
            const [a, b] = [...this.pointers.values()];
            this.lastPinch = Math.hypot(a.x - b.x, a.y - b.y);
        }
    }
    move(e) {
        const p = this.pointers.get(e.pointerId);
        if (!p)
            return;
        const dx = e.offsetX - p.x;
        const dy = e.offsetY - p.y;
        p.x = e.offsetX;
        p.y = e.offsetY;
        if (this.tracing && this.pointers.size === 1) {
            const w = this.toWorld(e.offsetX, e.offsetY);
            this.onTrace('move', w.x, w.y);
            return;
        }
        if (this.pointers.size === 1) {
            const r = this.unrotVec(dx, dy);
            this.cx -= r.x / this.scale;
            this.cy += r.y / this.scale;
            // 指を離したあとに少し滑らせるための速さ(回る前の画面のピクセル/ミリ秒。直近を重く)
            const now = performance.now();
            const dt = Math.max(1, now - this.vel.t);
            this.vel = { x: this.vel.x * 0.6 + (r.x / dt) * 0.4, y: this.vel.y * 0.6 + (r.y / dt) * 0.4, t: now };
            this.dragMoved += Math.abs(dx) + Math.abs(dy);
            if (this.dragMoved > 6 && this.follow) {
                this.follow = false;
                this.onUserMove();
            }
            this.requestDraw();
        }
        else if (this.pointers.size === 2) {
            const [a, b] = [...this.pointers.values()];
            const d = Math.hypot(a.x - b.x, a.y - b.y);
            if (this.lastPinch > 0) {
                this.zoomAt((a.x + b.x) / 2, (a.y + b.y) / 2, d / this.lastPinch);
                this.onUserZoom();
            }
            this.lastPinch = d;
            this.dragMoved += 10;
        }
    }
    up(e) {
        const had = this.pointers.has(e.pointerId);
        this.pointers.delete(e.pointerId);
        if (this.tracing) {
            this.tracing = false;
            const w = this.toWorld(e.offsetX, e.offsetY);
            this.onTrace('end', w.x, w.y);
            this.lastPinch = 0;
            return;
        }
        if (had && this.pointers.size === 0 && this.dragMoved < 8)
            this.tap(e.offsetX, e.offsetY);
        else if (had && this.pointers.size === 0) {
            if (!this.follow && performance.now() - this.vel.t < 80 && this.startGlide()) {
                /* 滑り終わりで onMoveEnd */
            }
            else
                this.onMoveEnd();
        }
        this.lastPinch = 0;
    }
    /** 指を離したあと、だんだん遅くなりながら少し滑る(Googleマップのような手触り) */
    startGlide() {
        let vx = this.vel.x;
        let vy = this.vel.y;
        if (Math.hypot(vx, vy) < 0.15)
            return false;
        let last = performance.now();
        const step = (now) => {
            const dt = Math.min(40, now - last);
            last = now;
            this.cx -= (vx * dt) / this.scale;
            this.cy += (vy * dt) / this.scale;
            const k = Math.exp(-dt / 280);
            vx *= k;
            vy *= k;
            this.draw();
            if (Math.hypot(vx, vy) > 0.02)
                this.glide = requestAnimationFrame(step);
            else {
                this.glide = 0;
                this.onMoveEnd();
            }
        };
        this.glide = requestAnimationFrame(step);
        return true;
    }
    tap(px, py) {
        const m = this.model;
        if (!m)
            return;
        if (m.layers.props) {
            // ピンは画面の上向きに立てて描くので、回った画面の点で比べる
            for (const p of m.pins) {
                const sp = this.screenOf(p.x, p.y);
                if (Math.hypot(sp.x - px, sp.y - (p.mark ? 22 : 14) - py) < 22) {
                    this.onTap({ kind: 'pin', id: p.id });
                    return;
                }
            }
        }
        const w = this.toWorld(px, py);
        if (m.graph) {
            const hits = m.graph.nearest(w, 16 / this.scale, 1);
            if (hits.length > 0) {
                this.onTap({ kind: 'edge', edge: hits[0].edge, x: w.x, y: w.y });
                return;
            }
        }
        this.onTap({ kind: 'map', x: w.x, y: w.y });
    }
    // ---------- 描画 ----------
    path(pts) {
        const c = this.ctx;
        c.beginPath();
        pts.forEach((p, i) => (i === 0 ? c.moveTo(this.sx(p.x), this.sy(p.y)) : c.lineTo(this.sx(p.x), this.sy(p.y))));
    }
    strokeSlices(e, ivs, sidePx) {
        for (const iv of ivs) {
            const sub = subPolyline(e.pts, e.cum, iv.s * e.len, iv.e * e.len);
            this.path(offsetPts(sub, sidePx / this.scale));
            this.ctx.stroke();
        }
    }
    draw() {
        const c = this.ctx;
        const m = this.model;
        const W = this.canvas.clientWidth;
        const H = this.canvas.clientHeight;
        c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
        c.clearRect(0, 0, W, H);
        if (!m) {
            c.fillStyle = '#f4f6f8';
            c.fillRect(0, 0, W, H);
            return;
        }
        // 自分の印をなめらかに動かしている間は、描き続ける
        if (this.meAnim) {
            if (performance.now() - this.meAnim.t0 >= 900)
                this.meAnim = null;
            else
                this.requestDraw();
        }
        if (this.follow && m.me)
            this.centerOnMe();
        const under = this.underlay && !!m.proj;
        if (under && m.proj && this.onCamera) {
            // 先に知らせる(下の地図が同じ画面の更新に間に合いやすい)
            const r = this.canvas.getBoundingClientRect();
            this.onCamera(camFor(m.proj, { x: this.cx, y: this.cy }, this.scale, this.upBearing, { x: r.left, y: r.top, w: r.width, h: r.height }));
        }
        if (this.rot !== 0) {
            c.translate(W / 2, H / 2);
            c.rotate(this.rot);
            c.translate(-W / 2, -H / 2);
        }
        if (m.proj && !under) {
            if (m.layers.base !== this.curBase) {
                this.prevBase = this.curBase;
                this.curBase = m.layers.base;
            }
            const base = findLayer(m.layers.base);
            if (base) {
                // 切り替えた直後は、前の背景を下に描いておく(新しい写真が読めた所から上書きされる)
                const prev = findLayer(this.prevBase);
                const missing = this.drawTiles(base, m.proj, W, H, 1, true);
                if (missing > 0 && prev && prev.id !== base.id) {
                    c.save();
                    c.globalCompositeOperation = 'destination-over';
                    this.drawTiles(prev, m.proj, W, H, 1, false);
                    c.restore();
                }
                else if (missing === 0)
                    this.prevBase = null;
            }
        }
        // 写真の無い所の地の色(写真の下に敷く。回っていても画面全体に)。下に端末の衛星写真を敷いているときは透明のまま
        if (!under) {
            c.save();
            c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
            c.globalCompositeOperation = 'destination-over';
            c.fillStyle = '#f4f6f8';
            c.fillRect(0, 0, W, H);
            c.restore();
        }
        if (m.proj && !under) {
            const base = findLayer(m.layers.base);
            if (base) {
                // 写真の上でも道の線が見えるよう、ごく薄く白をかける(地図は不要)
                if (base.id !== 'std') {
                    c.save();
                    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
                    c.fillStyle = 'rgba(255,255,255,0.08)';
                    c.fillRect(0, 0, W, H);
                    c.restore();
                }
            }
        }
        c.lineJoin = 'round';
        c.lineCap = 'round';
        const g = m.graph;
        const L = m.layers;
        if (g) {
            // 1) 道路(未調査の基本線)
            if (L.roads) {
                c.setLineDash([]);
                // まだ走っていない家の面した道は、写真の上でも分かるよう白のふち+橙。走った道・確認済みの道は薄く
                const todo = [];
                for (const e of g.edges) {
                    const v = edgeView(g, m.cov, e, m.cand ?? undefined);
                    if (v.visual === 'untouched' && isFrontageRoad(e)) {
                        todo.push(e);
                        continue;
                    }
                    c.strokeStyle = v.visual === 'excluded' ? COLORS.excluded : v.visual === 'untouched' ? COLORS.road : COLORS.roadFaint;
                    c.lineWidth = e.highway === 'aux' ? 2 : e.highway === 'footway' || e.highway === 'path' ? 1.6 : 3;
                    if (e.highway === 'aux')
                        c.setLineDash([3, 3]);
                    else if (v.visual === 'excluded')
                        c.setLineDash([2, 5]);
                    else
                        c.setLineDash([]);
                    this.path(e.pts);
                    c.stroke();
                }
                c.setLineDash([]);
                for (const [color, w] of [['rgba(255,255,255,0.85)', 6], [COLORS.todo, 3]]) {
                    c.strokeStyle = color;
                    c.lineWidth = w;
                    for (const e of todo) {
                        if (e.highway === 'aux')
                            c.setLineDash([3, 3]);
                        this.path(e.pts);
                        c.stroke();
                        c.setLineDash([]);
                    }
                }
            }
            // 2) 確認候補(調査中に通った・まだ確認済みではない): 薄い緑の破線
            if (L.candidate && m.cand) {
                // 走った道(確認はまだ): 緑の線。日付の設定に関係なく、過去に走った分も出す
                c.strokeStyle = COLORS.candidate;
                c.lineWidth = 3.5;
                c.setLineDash([10, 3]);
                const bySide = new Map();
                for (const it of m.cand.items) {
                    const k = `${it.edge}|${it.side}`;
                    bySide.set(k, [...(bySide.get(k) ?? []), { s: it.s, e: it.e }]);
                }
                for (const [k, ivs] of bySide) {
                    const [ei, side] = k.split('|');
                    this.strokeSlices(g.edges[Number(ei)], ivs, side === 'L' ? 5 : -5);
                }
                c.setLineDash([]);
            }
            // 3) 確認済み: 左右それぞれの実線(緑)。両側済みの区間には ✓
            if (L.inspected) {
                c.strokeStyle = COLORS.done;
                c.lineWidth = 3;
                for (const [id, cov] of m.cov.edges) {
                    const ei = g.edgeIndexById.get(id);
                    if (ei == null)
                        continue;
                    const e = g.edges[ei];
                    // 根拠が確かな範囲(GPSの確認・現地目視)は実線、記憶・おおよその範囲だけのところは点線で区別する
                    this.strokeSlices(e, cov.verified.L, 5);
                    this.strokeSlices(e, cov.verified.R, -5);
                    const aL = subtractIntervals(cov.approx.L, cov.verified.L);
                    const aR = subtractIntervals(cov.approx.R, cov.verified.R);
                    if (aL.length || aR.length) {
                        c.setLineDash([1.5, 5]);
                        c.lineWidth = 3.5;
                        this.strokeSlices(e, aL, 5);
                        this.strokeSlices(e, aR, -5);
                        c.setLineDash([]);
                        c.lineWidth = 3;
                    }
                    const v = edgeView(g, m.cov, e);
                    if (v.visual === 'done')
                        this.mark(e, aL.length || aR.length ? '≒' : '✓', COLORS.done, 'white');
                }
            }
            // 4) 通行不可・立入不可・対象外: ✕
            for (const [id, cov] of m.cov.edges) {
                if (!cov.status)
                    continue;
                const ei = g.edgeIndexById.get(id);
                if (ei == null)
                    continue;
                this.mark(g.edges[ei], '✕', COLORS.excluded, 'white');
            }
            // 5) 要確認(あとで戻る・位置不確か): オレンジの印
            if (L.revisit) {
                for (const ei of m.revisitEdges)
                    this.mark(g.edges[ei], '!', COLORS.revisit, 'white', true);
                if (m.cand)
                    for (const a of m.cand.ambiguous)
                        this.mark(g.edges[a.edge], '?', COLORS.revisit, 'white', true);
            }
            // 6) 予定経路: 紫の点線+矢印(提案を選んでいるときは、提案の色の上に後で描く)
            if (L.planned && m.plan && !m.proposals?.some((p) => p.sel))
                this.drawPlan(g, m.plan, m.planIdx);
        }
        // 7) 通った道(GPS): 青の実線
        if (L.track) {
            c.setLineDash([]);
            for (const piece of m.track.pieces) {
                if (piece.pts.length < 2)
                    continue;
                c.strokeStyle = piece.mode === 'survey' ? COLORS.track : COLORS.trackTransit;
                c.lineWidth = piece.mode === 'survey' ? 4 : 2.5;
                this.path(piece.pts);
                c.stroke();
            }
        }
        // 8) 欠測: 前後に ⚠ 。線で結ばない
        if (L.gaps) {
            for (const gp of m.track.gaps) {
                for (const p of [gp.from, gp.to])
                    this.badge(this.sx(p.x), this.sy(p.y), '⚠', COLORS.gap, 'white', 9);
            }
        }
        // 選択中の区間
        if (g && m.selectedEdge != null) {
            const e = g.edges[m.selectedEdge];
            c.strokeStyle = 'rgba(0,0,0,0.75)';
            c.lineWidth = 1.5;
            c.setLineDash([]);
            for (const off of [9, -9]) {
                this.path(offsetPts(e.pts, off / this.scale));
                c.stroke();
            }
        }
        // 追加中の道(確定前): 橙の破線と、タップした点
        if (m.draft && m.draft.length > 0) {
            c.strokeStyle = COLORS.revisit;
            c.lineWidth = 4;
            c.setLineDash([8, 6]);
            this.path(m.draft);
            c.stroke();
            c.setLineDash([]);
            for (const p of m.draft) {
                c.beginPath();
                c.arc(this.sx(p.x), this.sy(p.y), 5, 0, Math.PI * 2);
                c.fillStyle = '#fff';
                c.fill();
                c.strokeStyle = COLORS.revisit;
                c.lineWidth = 2;
                c.stroke();
            }
        }
        // 範囲の登録中(確定前): 橙の枠+薄い塗り
        if (m.area && m.area.length > 0) {
            c.beginPath();
            m.area.forEach((p, i) => (i ? c.lineTo(this.sx(p.x), this.sy(p.y)) : c.moveTo(this.sx(p.x), this.sy(p.y))));
            if (m.area.length >= 3) {
                c.closePath();
                c.fillStyle = 'rgba(245,124,0,0.14)';
                c.fill();
            }
            c.strokeStyle = COLORS.revisit;
            c.lineWidth = 3;
            c.setLineDash([8, 6]);
            c.stroke();
            c.setLineDash([]);
            for (const p of m.area) {
                c.beginPath();
                c.arc(this.sx(p.x), this.sy(p.y), 5, 0, Math.PI * 2);
                c.fillStyle = '#fff';
                c.fill();
                c.strokeStyle = COLORS.revisit;
                c.lineWidth = 2;
                c.stroke();
            }
        }
        // 範囲の提案:案ごとの色の太い半透明の線と、真ん中の番号
        if (m.proposals && m.proposals.length > 0 && m.graph) {
            const g = m.graph;
            c.setLineDash([]);
            c.lineCap = 'round';
            for (const p of m.proposals) {
                c.globalAlpha = p.dim ? 0.18 : p.sel ? 0.42 : 0.55;
                c.strokeStyle = p.color;
                c.lineWidth = p.sel ? 14 : 9;
                for (const ei of p.edges) {
                    this.path(g.edges[ei].pts);
                    c.stroke();
                }
                c.globalAlpha = p.dim ? 0.5 : 1;
                const x = this.sx(p.at.x);
                const y = this.sy(p.at.y);
                c.save();
                this.upright(x, y);
                c.beginPath();
                c.arc(x, y, p.sel ? 17 : 14, 0, Math.PI * 2);
                c.fillStyle = p.color;
                c.fill();
                c.strokeStyle = '#fff';
                c.lineWidth = 2.5;
                c.stroke();
                c.fillStyle = '#fff';
                c.font = 'bold 15px sans-serif';
                c.textAlign = 'center';
                c.textBaseline = 'middle';
                c.fillText(p.label, x, y);
                c.restore();
                c.globalAlpha = 1;
            }
            // 選んだ案の道順は、案の色の上に重ねて描く(下の「予定経路」)
            if (L.planned && m.plan && m.proposals.some((p) => p.sel))
                this.drawPlan(g, m.plan, 0);
        }
        // 道順を直しているとき:外す道は赤の破線と ✕、入れる道は緑と ＋
        if (m.editMarks && m.graph) {
            for (const mk of m.editMarks) {
                const e = m.graph.edges[mk.edge];
                c.setLineDash(mk.kind === 'x' ? [6, 5] : []);
                c.strokeStyle = 'rgba(255,255,255,0.95)';
                c.lineWidth = 10;
                this.path(e.pts);
                c.stroke();
                c.strokeStyle = mk.kind === 'x' ? '#d93025' : '#188038';
                c.lineWidth = 6;
                this.path(e.pts);
                c.stroke();
                c.setLineDash([]);
                this.mark(e, mk.kind === 'x' ? '✕' : '＋', mk.kind === 'x' ? '#d93025' : '#188038', 'white');
            }
        }
        // 距離を測る線:黒い線(白い縁取り)と点。区間ごとの長さと合計を表示
        if (m.measure && m.measure.length > 0)
            this.drawMeasure(m.measure);
        // 物件ピン(対象物件。現在地とは別の形)。種類があれば印(家・古・更・他)で描く
        if (L.props)
            for (const p of m.pins) {
                if (p.mark)
                    this.markPin(this.sx(p.x), this.sy(p.y), p.color, p.mark, p.label);
                else
                    this.pin(this.sx(p.x), this.sy(p.y), p.color, p.label);
            }
        // 打ったばかりのピン(まだ登録していない)
        if (m.draftPin)
            this.draftPin(this.sx(m.draftPin.x), this.sy(m.draftPin.y));
        // 現在地(青い丸+精度円+向き)
        if (m.me)
            this.drawMe(m.me);
    }
    /**
     * 写真の画像。見ている範囲のタイルだけを読む。
     * まだ読めていない所は、読み込み済みの粗い写真(親)を引き伸ばすか、細かい写真(子)を並べて埋め、白く抜けないようにする。
     * 戻り値は、どれでも埋められなかった枚数。
     */
    drawTiles(layer, proj, W, H, alpha, load) {
        const c = this.ctx;
        void W;
        void H;
        const vb = this.viewBounds();
        const sw = proj.toLL({ x: vb.minX, y: vb.minY });
        const ne = proj.toLL({ x: vb.maxX, y: vb.maxY });
        let list;
        try {
            // 端末の画面の細かさも見て、1段細かい写真まで使う(iPhone は1ポイント=3画素。読む枚数が増えすぎないよう2倍まで)
            list = tilesForView(sw, ne, zoomFor(this.scale * Math.min(2, this.dpr), (sw.lat + ne.lat) / 2, layer), undefined, layer.minZoom);
        }
        catch {
            return 0;
        }
        const rect = (t) => {
            const a = proj.toXY(tileCorner(t.z, t.x, t.y));
            const b = proj.toXY(tileCorner(t.z, t.x + 1, t.y + 1));
            // 継ぎ目に細い隙間が出ないよう、端を整数にそろえる
            const x0 = Math.floor(this.sx(a.x));
            const y0 = Math.floor(this.sy(a.y));
            return { x0, y0, w: Math.ceil(this.sx(b.x)) - x0, h: Math.ceil(this.sy(b.y)) - y0 };
        };
        let missing = 0;
        c.save();
        c.globalAlpha = alpha;
        for (const t of list) {
            const r = rect(t);
            const img = load ? this.tile(layer, t) : this.cached(layer, t);
            if (img) {
                c.drawImage(img, r.x0, r.y0, r.w, r.h);
                continue;
            }
            // 親(1〜5段上)の一部を引き伸ばす
            let filled = false;
            for (let dz = 1; dz <= Math.min(5, t.z); dz++) {
                const an = ancestorOf(t, dz);
                const pimg = this.cached(layer, an.parent);
                if (!pimg)
                    continue;
                const iw = pimg.naturalWidth || 256;
                c.drawImage(pimg, an.sx * iw, an.sy * iw, an.size * iw, an.size * iw, r.x0, r.y0, r.w, r.h);
                filled = true;
                break;
            }
            // 子(1段下の4枚)が揃っていれば並べる(縮小した直後)
            if (!filled) {
                const kids = [0, 1].flatMap((dx) => [0, 1].map((dy) => ({ z: t.z + 1, x: t.x * 2 + dx, y: t.y * 2 + dy })));
                const imgs = kids.map((k) => this.cached(layer, k));
                if (imgs.every(Boolean)) {
                    kids.forEach((k, i) => {
                        const kr = rect(k);
                        c.drawImage(imgs[i], kr.x0, kr.y0, kr.w, kr.h);
                    });
                    filled = true;
                }
            }
            if (!filled && !this.failed(layer, t))
                missing++;
        }
        c.restore();
        return missing;
    }
    /** 読み込みに失敗した(その場所・年代に写真が無い)タイルか */
    failed(layer, t) {
        const hit = this.tiles.get(`${layer.id}/${t.z}/${t.x}/${t.y}`);
        return !!hit && hit.failedAt > 0;
    }
    /** 読み込み済みのタイルだけを返す(読み込みは始めない) */
    cached(layer, t) {
        const hit = this.tiles.get(`${layer.id}/${t.z}/${t.x}/${t.y}`);
        return hit && hit.ok ? hit.img : null;
    }
    /** 読み込み済みならその画像を返す。まだなら読み込みを始めて null を返す */
    tile(layer, t) {
        const key = `${layer.id}/${t.z}/${t.x}/${t.y}`;
        const hit = this.tiles.get(key);
        if (hit) {
            if (hit.ok) {
                // よく使うものを後ろへ回す(古いものから捨てるため)
                this.tiles.delete(key);
                this.tiles.set(key, hit);
                return hit.img;
            }
            // 読み込み中、または失敗してから間もないものは待つ
            if (hit.failedAt === 0 || Date.now() - hit.failedAt < TILE_RETRY_MS)
                return null;
            this.tiles.delete(key);
        }
        const img = new Image();
        const rec = { img, ok: false, failedAt: 0 };
        img.onload = () => {
            rec.ok = true;
            this.requestDraw();
        };
        img.onerror = () => {
            rec.failedAt = Date.now();
            // ハザードは「区域がない所」の画像が無いのが普通なので、知らせるのは写真だけ
            if (layer.host.includes('cyberjapandata'))
                this.onAerialError();
        };
        img.src = layer.url(t);
        this.tiles.set(key, rec);
        while (this.tiles.size > TILE_CACHE_MAX) {
            const first = this.tiles.keys().next().value;
            this.tiles.delete(first);
        }
        return null;
    }
    drawMeasure(pts) {
        const c = this.ctx;
        c.save();
        c.setLineDash([]);
        if (pts.length >= 2) {
            this.path(pts);
            c.strokeStyle = 'white';
            c.lineWidth = 6;
            c.stroke();
            this.path(pts);
            c.strokeStyle = '#202124';
            c.lineWidth = 3;
            c.stroke();
        }
        for (const p of pts) {
            c.beginPath();
            c.arc(this.sx(p.x), this.sy(p.y), 5, 0, Math.PI * 2);
            c.fillStyle = '#fff';
            c.fill();
            c.strokeStyle = '#202124';
            c.lineWidth = 2;
            c.stroke();
        }
        const label = (x, y, text, bold) => {
            c.font = `${bold ? 'bold ' : ''}13px sans-serif`;
            const w = c.measureText(text).width + 10;
            c.fillStyle = bold ? '#202124' : 'rgba(255,255,255,0.92)';
            c.fillRect(x - w / 2, y - 10, w, 20);
            c.fillStyle = bold ? '#fff' : '#202124';
            c.textAlign = 'center';
            c.textBaseline = 'middle';
            c.fillText(text, x, y);
        };
        const segs = segmentLengths(pts);
        // 区間が2つ以上のときだけ、区間ごとの長さも出す
        if (segs.length >= 2) {
            segs.forEach((d, i) => {
                const a = pts[i];
                const b = pts[i + 1];
                label(this.sx((a.x + b.x) / 2), this.sy((a.y + b.y) / 2) - 14, fmtLen(d), false);
            });
        }
        if (pts.length >= 2) {
            const last = pts[pts.length - 1];
            // 合計は最後の点の右横に(区間の長さの表示と重ならないように)
            label(this.sx(last.x) + 42, this.sy(last.y), `計 ${fmtLen(pathLength(pts))}`, true);
        }
        c.restore();
    }
    mark(e, ch, bg, fg, diamond = false) {
        const mid = subPolyline(e.pts, e.cum, e.len / 2, e.len / 2)[0];
        this.badge(this.sx(mid.x), this.sy(mid.y), ch, bg, fg, 8, diamond);
    }
    badge(x, y, ch, bg, fg, r, diamond = false) {
        const c = this.ctx;
        c.save();
        c.setLineDash([]);
        c.fillStyle = bg;
        c.strokeStyle = 'white';
        c.lineWidth = 1.5;
        c.beginPath();
        if (diamond) {
            c.moveTo(x, y - r - 2);
            c.lineTo(x + r + 2, y);
            c.lineTo(x, y + r + 2);
            c.lineTo(x - r - 2, y);
            c.closePath();
        }
        else
            c.arc(x, y, r, 0, Math.PI * 2);
        c.fill();
        c.stroke();
        c.fillStyle = fg;
        c.font = `bold ${Math.round(r * 1.25)}px sans-serif`;
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        c.fillText(ch, x, y + 0.5);
        c.restore();
    }
    drawPlan(g, plan, idx) {
        const c = this.ctx;
        const steps = plan.steps;
        if (steps.length === 0)
            return;
        const ptsOf = (i) => {
            const e = g.edges[steps[i].edge];
            return steps[i].dir === 1 ? e.pts : [...e.pts].reverse();
        };
        // 次に曲がるところまで(いまの道から、まっすぐ続く道)
        let nextEnd = Math.max(0, idx);
        while (nextEnd + 1 < steps.length && steps[nextEnd + 1].via === steps[nextEnd].via) {
            const t = turnBetween(g, steps[nextEnd].edge, steps[nextEnd].dir, steps[nextEnd + 1].edge, steps[nextEnd + 1].dir, BICYCLE_TURN);
            if (t.kind !== 'straight')
                break;
            nextEnd++;
        }
        const k = 1 / this.scale;
        // 走った分(薄い灰)→ これから(白のふち+紫。移動だけの所は細い破線)→ 次に曲がるところまで(青で太く)
        const layer = (from, to, color, w, svcOnly, dash = []) => {
            c.strokeStyle = color;
            c.lineWidth = w;
            c.setLineDash(dash);
            for (let i = from; i < to; i++) {
                if (svcOnly === true && steps[i].kind !== 'service')
                    continue;
                if (svcOnly === false && steps[i].kind === 'service')
                    continue;
                this.path(ptsOf(i));
                c.stroke();
            }
            c.setLineDash([]);
        };
        const doneTo = Math.max(0, Math.min(idx, steps.length));
        if (doneTo > 0) {
            c.globalAlpha = 0.45;
            layer(0, doneTo, '#9aa0a6', 3, null);
            c.globalAlpha = 1;
        }
        layer(doneTo, steps.length, 'rgba(255,255,255,0.9)', 8, true);
        layer(doneTo, steps.length, 'rgba(255,255,255,0.8)', 5, false);
        layer(doneTo, steps.length, COLORS.plan, 5, true);
        layer(doneTo, steps.length, COLORS.plan, 2.5, false, [8, 6]);
        if (doneTo < steps.length) {
            layer(doneTo, nextEnd + 1, 'rgba(255,255,255,0.95)', 11, null);
            layer(doneTo, nextEnd + 1, COLORS.planNext, 7, null);
        }
        // 進む向きの矢印: 画面で約45pxごと(道が短くても向きが分かるように)
        const gapM = 45 * k;
        let carry = gapM / 2;
        for (let i = doneTo; i < steps.length; i++) {
            const pts = ptsOf(i);
            const cum = cumOf(pts);
            const len = cum[cum.length - 1];
            let s = carry;
            while (s < len) {
                const a = subPolyline(pts, cum, s, s)[0];
                const b = subPolyline(pts, cum, Math.min(len, s + 1), Math.min(len, s + 1))[0];
                const ang = Math.atan2(-(b.y - a.y), b.x - a.x);
                this.arrow(this.sx(a.x), this.sy(a.y), ang, 1, 'white');
                s += gapM;
            }
            carry = s - len;
        }
        // 回る順番を見る:出発からここまでを青で太く、先頭に点
        if (this.previewFrac != null && doneTo === 0)
            this.drawPreview(steps.map((_, i) => ptsOf(i)), this.previewFrac);
        // 出発と終わりの印
        const p0 = ptsOf(0)[0];
        const lastPts = ptsOf(steps.length - 1);
        const pz = lastPts[lastPts.length - 1];
        const same = Math.hypot(p0.x - pz.x, p0.y - pz.y) < 15;
        if (!same)
            this.badge(this.sx(pz.x), this.sy(pz.y), '終', '#3c4043', 'white', 11);
        if (doneTo === 0 || same)
            this.badge(this.sx(p0.x), this.sy(p0.y), same ? '戻' : '出', '#188038', 'white', 11);
    }
    drawPreview(lines, frac) {
        const c = this.ctx;
        const cums = lines.map(cumOf);
        const total = cums.reduce((a, cu) => a + cu[cu.length - 1], 0);
        if (total <= 0)
            return;
        let left = Math.max(0, Math.min(1, frac)) * total;
        const done = [];
        let head = null;
        for (let i = 0; i < lines.length && left > 0; i++) {
            const len = cums[i][cums[i].length - 1];
            if (left >= len) {
                done.push(lines[i]);
                head = lines[i][lines[i].length - 1];
                left -= len;
            }
            else {
                const part = subPolyline(lines[i], cums[i], 0, left);
                done.push(part);
                head = part[part.length - 1];
                left = 0;
            }
        }
        c.lineCap = 'round';
        c.lineJoin = 'round';
        for (const [color, w] of [['rgba(255,255,255,0.95)', 10], [COLORS.planNext, 6]]) {
            c.strokeStyle = color;
            c.lineWidth = w;
            for (const pts of done) {
                if (pts.length < 2)
                    continue;
                this.path(pts);
                c.stroke();
            }
        }
        if (head) {
            c.beginPath();
            c.arc(this.sx(head.x), this.sy(head.y), 8, 0, Math.PI * 2);
            c.fillStyle = COLORS.planNext;
            c.fill();
            c.lineWidth = 3;
            c.strokeStyle = 'white';
            c.stroke();
        }
    }
    arrow(x, y, ang, alpha, fill = COLORS.plan) {
        const c = this.ctx;
        c.save();
        c.globalAlpha = alpha;
        c.translate(x, y);
        c.rotate(ang);
        // 線の上に乗る「>」の形(白)。紫・青の線の上で向きが分かる
        c.strokeStyle = fill;
        c.lineWidth = 2.2;
        c.lineJoin = 'round';
        c.lineCap = 'round';
        c.beginPath();
        c.moveTo(-3, -4);
        c.lineTo(2, 0);
        c.lineTo(-3, 4);
        c.stroke();
        c.restore();
    }
    pin(x, y, color, label) {
        const c = this.ctx;
        c.save();
        this.upright(x, y);
        c.fillStyle = color;
        c.strokeStyle = 'white';
        c.lineWidth = 2;
        c.beginPath();
        c.moveTo(x, y);
        c.bezierCurveTo(x - 16, y - 14, x - 12, y - 32, x, y - 32);
        c.bezierCurveTo(x + 12, y - 32, x + 16, y - 14, x, y);
        c.fill();
        c.stroke();
        c.fillStyle = 'white';
        c.font = 'bold 11px sans-serif';
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        c.fillText(label.slice(0, 2), x, y - 19);
        c.restore();
    }
    /** 種類の印つきのピン(丸に一文字。熱があれば右上に小さく) */
    markPin(x, y, color, mark, label) {
        const c = this.ctx;
        c.save();
        this.upright(x, y);
        c.shadowColor = 'rgba(0,0,0,0.35)';
        c.shadowBlur = 4;
        c.fillStyle = color;
        c.strokeStyle = 'white';
        c.lineWidth = 2.5;
        c.beginPath();
        c.moveTo(x, y);
        c.lineTo(x - 6, y - 10);
        c.lineTo(x + 6, y - 10);
        c.closePath();
        c.fill();
        c.beginPath();
        c.arc(x, y - 22, 14, 0, Math.PI * 2);
        c.fill();
        c.shadowBlur = 0;
        c.stroke();
        c.fillStyle = 'white';
        c.font = 'bold 15px sans-serif';
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        c.fillText(mark, x, y - 21.5);
        const n = label.replace(/[^0-9]/g, '').slice(0, 1);
        if (n) {
            c.fillStyle = '#202124';
            c.beginPath();
            c.arc(x + 12, y - 33, 7, 0, Math.PI * 2);
            c.fill();
            c.fillStyle = 'white';
            c.font = 'bold 10px sans-serif';
            c.fillText(n, x + 12, y - 32.5);
        }
        c.restore();
    }
    /** 打ったばかりのピン(大きな赤いピンと、足元の輪) */
    draftPin(x, y) {
        const c = this.ctx;
        c.save();
        this.upright(x, y);
        c.strokeStyle = 'rgba(217,48,37,0.9)';
        c.lineWidth = 2;
        c.beginPath();
        c.ellipse(x, y, 11, 5, 0, 0, Math.PI * 2);
        c.stroke();
        c.shadowColor = 'rgba(0,0,0,0.4)';
        c.shadowBlur = 6;
        c.fillStyle = '#d93025';
        c.beginPath();
        c.moveTo(x, y);
        c.bezierCurveTo(x - 20, y - 18, x - 15, y - 42, x, y - 42);
        c.bezierCurveTo(x + 15, y - 42, x + 20, y - 18, x, y);
        c.fill();
        c.shadowBlur = 0;
        c.fillStyle = 'white';
        c.beginPath();
        c.arc(x, y - 27, 6, 0, Math.PI * 2);
        c.fill();
        c.restore();
    }
    /** 画面が回っていても、ピンや文字を画面の上向きに立てる(x, y を軸に戻す) */
    upright(x, y) {
        if (this.rot === 0)
            return;
        const c = this.ctx;
        c.translate(x, y);
        c.rotate(-this.rot);
        c.translate(-x, -y);
    }
    drawMe(me) {
        const c = this.ctx;
        const p = this.meNow() ?? me;
        const x = this.sx(p.x);
        const y = this.sy(p.y);
        const nav = !!this.model?.nav;
        c.save();
        // 位置の誤差の円(誤差が小さいときは出さない。大きいほど薄く)
        if (me.hAcc != null && me.hAcc > 6) {
            const r = me.hAcc * this.scale;
            c.fillStyle = 'rgba(26,115,232,0.10)';
            c.strokeStyle = 'rgba(26,115,232,0.35)';
            c.lineWidth = 1;
            c.beginPath();
            c.arc(x, y, Math.max(10, r), 0, Math.PI * 2);
            c.fill();
            c.stroke();
        }
        c.shadowColor = 'rgba(0,0,0,0.35)';
        c.shadowBlur = 5;
        if (me.course != null && me.course >= 0) {
            // 進む向きの矢印(青に白いふち)。地図と一緒に回るので、地図の上で進む向きを指す
            const r = nav ? 17 : 12;
            c.translate(x, y);
            c.rotate((me.course * Math.PI) / 180);
            c.beginPath();
            c.moveTo(0, -r);
            c.lineTo(r * 0.78, r * 0.85);
            c.lineTo(0, r * 0.38);
            c.lineTo(-r * 0.78, r * 0.85);
            c.closePath();
            c.fillStyle = COLORS.me;
            c.strokeStyle = 'white';
            c.lineWidth = 3;
            c.lineJoin = 'round';
            c.stroke();
            c.shadowBlur = 0;
            c.fill();
        }
        else {
            c.fillStyle = COLORS.me;
            c.strokeStyle = 'white';
            c.lineWidth = 3;
            c.beginPath();
            c.arc(x, y, nav ? 9 : 7, 0, Math.PI * 2);
            c.stroke();
            c.shadowBlur = 0;
            c.fill();
        }
        c.restore();
    }
}
function cumOf(pts) {
    const cum = [0];
    for (let i = 1; i < pts.length; i++)
        cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
    return cum;
}
