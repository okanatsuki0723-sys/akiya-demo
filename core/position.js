import { projectToPolyline } from './geo.js';
// 前へ進めて描くのは既定では行わない(点が来ない間に交差点の先へ進めて見せないため)
export const FILTER_DEFAULT = { accelNoise: 1.5, maxAcc: 50, resetGapMs: 15000, maxPredictMs: 0, stillSpeed: 0.5 };
export class PositionFilter {
    ax = null;
    ay = null;
    t = 0;
    o;
    constructor(o = {}) {
        this.o = { ...FILTER_DEFAULT, ...o };
    }
    reset() {
        this.ax = this.ay = null;
    }
    /** 点を1つ入れる。表示を更新したら true(精度が悪すぎる点は false) */
    update(f) {
        const acc = f.hAcc != null && f.hAcc > 0 ? f.hAcc : 15;
        const fresh = !this.ax || f.t - this.t > this.o.resetGapMs || f.t < this.t;
        if (!fresh && acc > this.o.maxAcc)
            return false;
        if (fresh) {
            let vx = 0;
            let vy = 0;
            if (f.speed != null && f.speed > 0.5 && f.course != null && f.course >= 0) {
                const r = (f.course * Math.PI) / 180;
                vx = f.speed * Math.sin(r);
                vy = f.speed * Math.cos(r);
            }
            const r2 = acc * acc;
            this.ax = { p: f.x, v: vx, pp: r2, pv: 0, vv: 4 };
            this.ay = { p: f.y, v: vy, pp: r2, pv: 0, vv: 4 };
            this.t = f.t;
            return true;
        }
        const dt = Math.max(0, (f.t - this.t) / 1000);
        const q = this.o.accelNoise * this.o.accelNoise;
        // 止まっている(端末の速さが遅い)ときは、動きを0にして、点の揺れにはゆっくりしか合わせない
        // (本人 12/3「止まっていても位置がふらふらする」)。本当に動き出せば速さが上がり、すぐ元に戻る
        const still = f.speed != null && f.speed >= 0 && f.speed < this.o.stillSpeed;
        const r2 = still ? (acc * 3) ** 2 : acc * acc;
        if (still) {
            for (const a of [this.ax, this.ay]) {
                a.v = 0;
                a.pv = 0;
                a.vv = Math.min(a.vv, 1);
            }
        }
        for (const [a, z] of [[this.ax, f.x], [this.ay, f.y]]) {
            // 予測
            a.p += a.v * dt;
            const pp = a.pp + dt * (2 * a.pv + dt * a.vv) + (q * dt ** 4) / 4;
            const pv = a.pv + dt * a.vv + (q * dt ** 3) / 2;
            const vv = a.vv + q * dt * dt;
            // 観測(位置だけ)
            const s = pp + r2;
            const kp = pp / s;
            const kv = pv / s;
            const y = z - a.p;
            a.p += kp * y;
            a.v += kv * y;
            a.pp = (1 - kp) * pp;
            a.pv = (1 - kp) * pv;
            a.vv = vv - kv * pv;
        }
        this.t = f.t;
        return true;
    }
    /** 時刻 now の位置(最後の点から前へ進める。進めるのは maxPredictMs まで) */
    at(now) {
        if (!this.ax || !this.ay)
            return null;
        const dt = Math.min(this.o.maxPredictMs, Math.max(0, now - this.t)) / 1000;
        return { x: this.ax.p + this.ax.v * dt, y: this.ay.p + this.ay.v * dt };
    }
    /** なめらか化した速さ(m/s) */
    get speed() {
        return this.ax && this.ay ? Math.hypot(this.ax.v, this.ay.v) : 0;
    }
    get lastT() {
        return this.t;
    }
}
export const HEADING_DEFAULT = { minGpsSpeed: 1.5, maxCourseAcc: 25, maxCompassAcc: 40, compassStaleMs: 3000, tauMs: 400 };
export class HeadingFuser {
    val = null;
    t = 0;
    src = null;
    compass = null;
    spike = null;
    o;
    constructor(o = {}) {
        this.o = { ...HEADING_DEFAULT, ...o };
    }
    get value() {
        return this.val;
    }
    get source() {
        return this.src;
    }
    /** 方位磁針の値(trueHeading、無ければ磁北)。acc は誤差の度(負は不明) */
    onCompass(deg, acc, t) {
        if (!(deg >= 0))
            return;
        this.compass = { deg: deg % 360, acc, t };
        // GPS の向きを使っていない時だけ、方位磁針で動かす
        if (this.src !== 'gps' || t - this.t > 2500)
            this.feed(this.compassUsable(t) ? deg : null, 'compass', t);
    }
    /** GPS の点(速さ・進む向き・向きの誤差) */
    onFix(speed, course, courseAcc, t) {
        // courseAcc が負なら向きは不確か(使わない)。null は分からない(古い端末・試験)ので速さだけで決める
        const gpsOk = speed != null && speed >= this.o.minGpsSpeed && course != null && course >= 0 && (courseAcc == null || (courseAcc >= 0 && courseAcc <= this.o.maxCourseAcc));
        if (gpsOk)
            this.feed(course, 'gps', t);
        else if (this.compassUsable(t))
            this.feed(this.compass.deg, 'compass', t);
        else if (this.src === 'gps')
            this.src = null; // 向きは最後の値のまま
    }
    /** 道の向き(吸い付けたとき)。GPS の向きより優先する */
    onRoad(deg, t) {
        this.feed(deg, 'gps', t);
    }
    compassUsable(t) {
        const c = this.compass;
        if (!c || t - c.t > this.o.compassStaleMs)
            return false;
        // 誤差が負 = 方位磁針が使えない(調整が要る・磁石の近く)
        return c.acc == null ? true : c.acc >= 0 && c.acc <= this.o.maxCompassAcc;
    }
    feed(deg, src, t) {
        if (deg == null)
            return;
        if (this.val == null) {
            this.val = ((deg % 360) + 360) % 360;
            this.t = t;
            this.src = src;
            return;
        }
        const d = angleDiffSigned(this.val, deg);
        const dtMs = Math.max(0, t - this.t);
        // 0.25秒以内に90度より大きく飛んだ値は1回だけ無視する(方位磁針の一瞬の乱れ)
        if (Math.abs(d) > 90 && dtMs < 250 && !(this.spike && t - this.spike.t < 1000)) {
            this.spike = { t };
            return;
        }
        this.spike = null;
        const k = src !== this.src ? 0.5 : 1 - Math.exp(-Math.max(16, dtMs) / this.o.tauMs);
        this.val = (((this.val + d * k) % 360) + 360) % 360;
        this.t = t;
        this.src = src;
    }
}
/** a から b への向きの差(-180〜180、+ は時計回り) */
export function angleDiffSigned(a, b) {
    let d = (b - a) % 360;
    if (d > 180)
        d -= 360;
    if (d < -180)
        d += 360;
    return d;
}
/** 吸い付ける条件。迷う時は吸い付けず、実際の点と精度の円を出す(違う路地にいるのに計画どおりに見せないため) */
export const SNAP_LIMIT = { maxAcc: 15, maxDist: 10, margin: 5 };
/**
 * ナビ中、いま計画の区間にいて、道との距離が近く、ほかの(つながっていない)道より明らかに近ければ、
 * 点 p を道の上へ移した点を返す。そうでなければ null(吸い付けない)。
 * hit は最後の GPS の点で求めた「今いる道」。p は表示する点(なめらか化した点)。
 * 吸い付けるのは表示だけ(記録・道の確認・外れの判断には生の点を使う)。
 */
export function snapToStep(g, step, hit, hAcc, p, bearingOf) {
    if (!step || !hit || hit.edge !== step.edge)
        return null;
    if (hAcc == null || hAcc > SNAP_LIMIT.maxAcc || hit.d > SNAP_LIMIT.maxDist)
        return null;
    if (hit.d2 != null && hit.d2 - hit.d < SNAP_LIMIT.margin)
        return null;
    const e = g.edges[hit.edge];
    const pr = projectToPolyline(p, e.pts, e.cum);
    if (pr.d > SNAP_LIMIT.maxDist + 5)
        return null;
    const frac = e.len > 0 ? pr.s / e.len : 0;
    return { p: { x: pr.x, y: pr.y }, bearing: bearingOf(frac) };
}
