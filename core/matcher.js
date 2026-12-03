// 道路への位置合わせ(マップマッチング)。結果は「推定」であり、GPS生データとは別に扱う。
// - 欠測(時間の空き・飛び・低精度の連続)では必ず連鎖を切る。直線で補完せず、その間の道路を通過扱いにしない。
// - 停止中の揺れは1点にまとめる。
// - 隣り合う道路と区別できない区間は confidence が下がる(=曖昧。確認済みにしない)。
// - 方式: 隠れマルコフモデル(放射=GPS誤差、遷移=道なり距離と直線距離の差)を前向き後ろ向きで解く。
import { dist, Projection } from './geo.js';
import { MinHeap } from './heap.js';
export const DEFAULT_MATCH = {
    searchRadius: 35,
    maxCandidates: 6,
    maxAccuracy: 35,
    maxGapSec: 20,
    maxSpeed: 15,
    beta: 12,
    minConfidence: 0.75,
    stationaryRadius: 3,
    maxRouteDist: 260
};
export class Router {
    g;
    limit;
    cache = new Map();
    constructor(g, limit) {
        this.g = g;
        this.limit = limit;
    }
    from(n) {
        const hit = this.cache.get(n);
        if (hit)
            return hit;
        const dmap = new Map();
        const prev = new Map();
        const heap = new MinHeap();
        dmap.set(n, 0);
        heap.push(0, n);
        for (;;) {
            const top = heap.pop();
            if (!top)
                break;
            if (top.key > (dmap.get(top.val) ?? Infinity))
                continue;
            for (const arc of this.g.adj[top.val]) {
                const nd = top.key + this.g.edges[arc.edge].len;
                if (nd <= this.limit && nd < (dmap.get(arc.to) ?? Infinity)) {
                    dmap.set(arc.to, nd);
                    prev.set(arc.to, { from: top.val, arc });
                    heap.push(nd, arc.to);
                }
            }
        }
        const r = { dist: dmap, prev };
        this.cache.set(n, r);
        return r;
    }
    arcs(src, dst) {
        if (src === dst)
            return [];
        const s = this.from(src);
        const out = [];
        let cur = dst;
        while (cur !== src) {
            const p = s.prev.get(cur);
            if (!p)
                return [];
            out.push(p.arc);
            cur = p.from;
        }
        return out.reverse();
    }
}
function link(router, g, c1, c2) {
    if (c1.edge === c2.edge)
        return { cost: Math.abs(c2.s - c1.s), x: -1, y: -1 };
    const e1 = g.edges[c1.edge];
    const e2 = g.edges[c2.edge];
    const exits = [
        { n: e1.a, c: c1.s },
        { n: e1.b, c: e1.len - c1.s }
    ];
    const entries = [
        { n: e2.a, c: c2.s },
        { n: e2.b, c: e2.len - c2.s }
    ];
    let best = null;
    for (const ex of exits) {
        const ns = router.from(ex.n);
        for (const en of entries) {
            const dd = ex.n === en.n ? 0 : ns.dist.get(en.n);
            if (dd == null)
                continue;
            const cost = ex.c + dd + en.c;
            if (!best || cost < best.cost)
                best = { cost, x: ex.n, y: en.n };
        }
    }
    return best;
}
function lse(vals) {
    let m = -Infinity;
    for (const v of vals)
        if (v > m)
            m = v;
    if (m === -Infinity)
        return -Infinity;
    let s = 0;
    for (const v of vals)
        s += Math.exp(v - m);
    return m + Math.log(s);
}
function sigmaOf(f) {
    const a = f.hAcc ?? 10;
    return Math.max(5, Math.min(40, a));
}
export function matchTrack(g, fixesIn, nativeGaps = [], optsIn = {}) {
    const o = { ...DEFAULT_MATCH, ...optsIn };
    const proj = g.proj;
    const router = new Router(g, o.maxRouteDist);
    const fixes = [...fixesIn].sort((a, b) => a.t - b.t || a.seq - b.seq);
    const result = { chains: [], gaps: [], excluded: [], offNetwork: [], stationarySkipped: 0 };
    if (fixes.length === 0)
        return result;
    const sessionId = fixes[0].sessionId;
    const addGap = (t0, t1, reason) => {
        result.gaps.push({ id: `gap:${sessionId}:${t0}:${reason}`, sessionId, t0, t1, reason });
    };
    let chain = [];
    let trans = [];
    const flush = () => {
        if (chain.length > 0) {
            const r = decode(g, router, chain, trans, o);
            if (r.steps.length > 0)
                result.chains.push(r);
        }
        chain = [];
        trans = [];
    };
    let lastGoodT = null; // 最後に使えた(除外されていない)fixの時刻
    let anchor = null; // 停止判定の基準点
    let lastUsable = null;
    let lastT = -Infinity;
    for (const f of fixes) {
        if (f.t === lastT) {
            result.excluded.push({ fixId: f.id, reason: 'duplicate' });
            continue;
        }
        lastT = f.t;
        if (f.hAcc != null && (f.hAcc > o.maxAccuracy || f.hAcc < 0)) {
            result.excluded.push({ fixId: f.id, reason: 'low_accuracy' });
            continue;
        }
        const p = proj.toXY(f);
        // 時間の空き → 連鎖を切る(補完しない)
        if (lastGoodT != null && (f.t - lastGoodT) / 1000 > o.maxGapSec) {
            flush();
            addGap(lastGoodT, f.t, 'no_fix');
            anchor = null;
            lastUsable = null;
        }
        // 端末が記録した欠測と重なる場合も切る
        if (lastGoodT != null && chain.length > 0) {
            const ng = nativeGaps.find((x) => x.t1 >= lastGoodT - 1000 && x.t0 <= f.t + 1000 && x.t1 > x.t0);
            if (ng) {
                flush();
                addGap(ng.t0, ng.t1, ng.reason);
                anchor = null;
                lastUsable = null;
            }
        }
        lastGoodT = f.t;
        // 停止中の揺れ: 基準点の近くで速度が小さい間は1点にまとめる
        const slow = f.speed != null && f.speed >= 0 && f.speed < 0.8;
        const stationaryR = slow ? Math.max(o.stationaryRadius, 1.3 * (f.hAcc ?? 6)) : Math.max(o.stationaryRadius, 0.4 * (f.hAcc ?? 0));
        if (anchor && dist(anchor, p) < stationaryR && (f.speed == null || f.speed < 0.8)) {
            result.stationarySkipped++;
            continue;
        }
        anchor = p;
        // 飛び(速度が非現実的)
        if (lastUsable) {
            const lp = proj.toXY(lastUsable);
            const dt = Math.max(0.5, (f.t - lastUsable.t) / 1000);
            if (dist(lp, p) / dt > o.maxSpeed * 1.6 + 5) {
                flush();
                addGap(lastUsable.t, f.t, 'jump');
            }
        }
        const hits = g.nearest(p, Math.max(o.searchRadius, 1.5 * sigmaOf(f)), o.maxCandidates);
        if (hits.length === 0) {
            flush();
            result.offNetwork.push(f.id);
            lastUsable = f;
            continue;
        }
        const sg = sigmaOf(f);
        const pt = {
            fix: f,
            p,
            cands: hits.map((h) => ({ edge: h.edge, s: h.s, d: h.d })),
            emis: hits.map((h) => -(h.d * h.d) / (2 * sg * sg))
        };
        if (chain.length > 0) {
            const prev = chain[chain.length - 1];
            const gc = dist(prev.p, p);
            const dt = Math.max(0.5, (f.t - prev.fix.t) / 1000);
            const lim = o.maxSpeed * dt * 1.3 + 30;
            const m = prev.cands.map((c1) => pt.cands.map((c2) => {
                const lk = link(router, g, c1, c2);
                if (!lk || lk.cost > lim)
                    return -40;
                return -Math.abs(lk.cost - gc) / o.beta;
            }));
            let mx = -Infinity;
            for (const row of m)
                for (const v of row)
                    if (v > mx)
                        mx = v;
            if (mx < -30) {
                // どの候補同士も道路でつながらない: 不連続。連鎖を切る
                flush();
                addGap(prev.fix.t, f.t, 'discontinuity');
            }
            else {
                trans.push(m);
            }
        }
        chain.push(pt);
        lastUsable = f;
    }
    flush();
    return result;
}
const NEAR_NODE_M = 12;
/** 同じ道の続き(交差点の手前と奥など、交差点の近くで接する区間)は「同じ場所」とみなす。曖昧さの判定は別々の道の区別に使う。 */
function sameLocation(g, a, b) {
    if (a.edge === b.edge)
        return true;
    const ea = g.edges[a.edge];
    const eb = g.edges[b.edge];
    for (const x of [ea.a, ea.b]) {
        if (x === eb.a || x === eb.b) {
            const da = x === ea.a ? a.s : ea.len - a.s;
            const db = x === eb.a ? b.s : eb.len - b.s;
            if (da < NEAR_NODE_M && db < NEAR_NODE_M)
                return true;
        }
    }
    return false;
}
function decode(g, router, chain, trans, o) {
    const n = chain.length;
    // 前向き(α)・Viterbi(δ)
    const alpha = [];
    const delta = [];
    const back = [];
    alpha.push([...chain[0].emis]);
    delta.push([...chain[0].emis]);
    back.push(chain[0].cands.map(() => -1));
    for (let k = 1; k < n; k++) {
        const K = chain[k].cands.length;
        const a = [];
        const d = [];
        const b = [];
        for (let j = 0; j < K; j++) {
            const terms = [];
            let bestV = -Infinity;
            let bestI = 0;
            for (let i = 0; i < chain[k - 1].cands.length; i++) {
                terms.push(alpha[k - 1][i] + trans[k - 1][i][j]);
                const v = delta[k - 1][i] + trans[k - 1][i][j];
                if (v > bestV) {
                    bestV = v;
                    bestI = i;
                }
            }
            a.push(chain[k].emis[j] + lse(terms));
            d.push(chain[k].emis[j] + bestV);
            b.push(bestI);
        }
        alpha.push(a);
        delta.push(d);
        back.push(b);
    }
    // 後ろ向き(β)
    const beta = new Array(n);
    beta[n - 1] = chain[n - 1].cands.map(() => 0);
    for (let k = n - 2; k >= 0; k--) {
        beta[k] = chain[k].cands.map((_, i) => {
            const terms = chain[k + 1].cands.map((_c, j) => trans[k][i][j] + chain[k + 1].emis[j] + beta[k + 1][j]);
            return lse(terms);
        });
    }
    // Viterbi経路
    const path = new Array(n);
    let bi = 0;
    let bv = -Infinity;
    delta[n - 1].forEach((v, i) => {
        if (v > bv) {
            bv = v;
            bi = i;
        }
    });
    path[n - 1] = bi;
    for (let k = n - 1; k > 0; k--)
        path[k - 1] = back[k][path[k]];
    // 各fixでの「選んだ道路」の事後確率(=確からしさ)
    const conf = new Array(n);
    for (let k = 0; k < n; k++) {
        const lg = chain[k].cands.map((_, i) => alpha[k][i] + beta[k][i]);
        const z = lse(lg);
        const chosen = chain[k].cands[path[k]];
        let pr = 0;
        chain[k].cands.forEach((c, i) => {
            if (sameLocation(g, chosen, c))
                pr += Math.exp(lg[i] - z);
        });
        conf[k] = Math.max(0, Math.min(1, pr));
    }
    // 経路からstepを組み立てる
    const steps = [];
    // この長さ未満の逆走(位置の揺れ)は進行方向の反転とみなさず、同じ移動にまとめる。GPS精度が悪いほど大きくする。
    const meanSigma = chain.reduce((t, p) => t + sigmaOf(p.fix), 0) / n;
    const JITTER_M = Math.max(6, 1.5 * meanSigma);
    const push = (s0) => {
        let s = s0;
        for (;;) {
            const last = steps[steps.length - 1];
            if (!last || last.edge !== s.edge || last.inferred !== s.inferred || last.dir !== s.dir)
                break;
            const elen = g.edges[s.edge].len;
            const overlap = Math.min(last.s0, last.s1) <= Math.max(s.s0, s.s1) + 1e-6 && Math.max(last.s0, last.s1) >= Math.min(s.s0, s.s1) - 1e-6;
            if (!overlap)
                break;
            const lenLast = Math.abs(last.s1 - last.s0) * elen;
            const lenS = Math.abs(s.s1 - s.s0) * elen;
            const lo = Math.min(last.s0, last.s1, s.s0, s.s1);
            const hi = Math.max(last.s0, last.s1, s.s0, s.s1);
            steps.pop();
            s = {
                ...last,
                s0: s.dir === 1 ? lo : hi,
                s1: s.dir === 1 ? hi : lo,
                t1: s.t1,
                conf: lenLast + lenS > 0.5 ? (last.conf * lenLast + s.conf * lenS) / (lenLast + lenS) : Math.min(last.conf, s.conf),
                confMin: Math.min(last.confMin, s.confMin),
                mode: last.mode === 'transit' || s.mode === 'transit' ? 'transit' : 'survey'
            };
        }
        steps.push(s);
    };
    const modeOf = (a, b) => (a.mode === 'survey' && b.mode === 'survey' ? 'survey' : 'transit');
    for (let k = 0; k < n - 1; k++) {
        const A = chain[k];
        const B = chain[k + 1];
        const c1 = A.cands[path[k]];
        const c2 = B.cands[path[k + 1]];
        const e1 = g.edges[c1.edge];
        const e2 = g.edges[c2.edge];
        const mode = modeOf(A.fix, B.fix);
        const cf = Math.min(conf[k], conf[k + 1]);
        if (c1.edge === c2.edge) {
            if (Math.abs(c2.s - c1.s) < 0.05)
                continue;
            push({
                edge: c1.edge,
                dir: c2.s >= c1.s ? 1 : -1,
                s0: c1.s / e1.len,
                s1: c2.s / e1.len,
                t0: A.fix.t,
                t1: B.fix.t,
                conf: cf,
                confMin: cf,
                inferred: false,
                mode
            });
            continue;
        }
        const lk = link(router, g, c1, c2);
        if (!lk)
            continue;
        const total = Math.max(1e-6, lk.cost);
        const tAt = (d) => A.fix.t + ((B.fix.t - A.fix.t) * d) / total;
        // 1区間目: c1 から出口ノードまで
        const dir1 = lk.x === e1.b ? 1 : -1;
        const d1 = dir1 === 1 ? e1.len - c1.s : c1.s;
        push({
            edge: c1.edge,
            dir: dir1,
            s0: c1.s / e1.len,
            s1: dir1 === 1 ? 1 : 0,
            t0: A.fix.t,
            t1: tAt(d1),
            conf: conf[k],
            confMin: conf[k],
            inferred: false,
            mode
        });
        // 途中の道路(観測点のない区間)
        let acc = d1;
        for (const arc of router.arcs(lk.x, lk.y)) {
            const e = g.edges[arc.edge];
            push({
                edge: arc.edge,
                dir: arc.dir,
                s0: arc.dir === 1 ? 0 : 1,
                s1: arc.dir === 1 ? 1 : 0,
                t0: tAt(acc),
                t1: tAt(acc + e.len),
                conf: cf,
                confMin: cf,
                inferred: true,
                mode
            });
            acc += e.len;
        }
        // 最後: 入口ノードから c2 まで
        const dir3 = lk.y === e2.a ? 1 : -1;
        push({
            edge: c2.edge,
            dir: dir3,
            s0: dir3 === 1 ? 0 : 1,
            s1: c2.s / e2.len,
            t0: tAt(acc),
            t1: B.fix.t,
            conf: conf[k + 1],
            confMin: conf[k + 1],
            inferred: false,
            mode
        });
    }
    const smoothed = [];
    for (let i = 0; i < steps.length;) {
        let j = i;
        while (j + 1 < steps.length && steps[j + 1].edge === steps[i].edge && steps[j + 1].inferred === steps[i].inferred)
            j++;
        const grp = steps.slice(i, j + 1);
        if (grp.length === 1 || grp[0].inferred)
            smoothed.push(...grp);
        else
            smoothed.push(...zigzagSteps(grp, g.edges[grp[0].edge].len, JITTER_M));
        i = j + 1;
    }
    return { t0: chain[0].fix.t, t1: chain[n - 1].fix.t, steps: smoothed, fixCount: n };
}
/**
 * 同じ区間上の連続した通過から、位置の揺れ(JITTER_M未満の行き来)を取り除く。
 * 実際の折り返し(袋小路での往復など、揺れより大きな反転)は別の通過として残す。
 */
function zigzagSteps(grp, len, thr) {
    const vals = [];
    const owner = [];
    const times = [];
    grp.forEach((st, k) => {
        vals.push(st.s0 * len, st.s1 * len);
        owner.push(k, k);
        times.push(st.t0, st.t1);
    });
    // ピボット(折り返し点)のインデックスを求める
    const piv = [0];
    let dir = 0;
    let ext = 0; // extreme の index
    for (let i = 1; i < vals.length; i++) {
        const v = vals[i];
        if (dir === 0) {
            if (Math.abs(v - vals[0]) >= thr) {
                dir = v > vals[0] ? 1 : -1;
                ext = i;
            }
        }
        else if (dir === 1) {
            if (v > vals[ext])
                ext = i;
            else if (vals[ext] - v >= thr) {
                piv.push(ext);
                dir = -1;
                ext = i;
            }
        }
        else {
            if (v < vals[ext])
                ext = i;
            else if (v - vals[ext] >= thr) {
                piv.push(ext);
                dir = 1;
                ext = i;
            }
        }
    }
    if (dir === 0) {
        // 閾値以上動いていない: 全体を1つの範囲にまとめる
        let lo = 0;
        let hi = 0;
        vals.forEach((v, i) => {
            if (v < vals[lo])
                lo = i;
            if (v > vals[hi])
                hi = i;
        });
        const fwd = vals[vals.length - 1] >= vals[0];
        const first = grp[0];
        const last = grp[grp.length - 1];
        return [{ ...first, dir: fwd ? 1 : -1, s0: (fwd ? vals[lo] : vals[hi]) / len, s1: (fwd ? vals[hi] : vals[lo]) / len, t1: last.t1, conf: avgConf(grp, 0, grp.length - 1), confMin: Math.min(...grp.map((x) => x.confMin)), mode: grp.some((x) => x.mode === 'transit') ? 'transit' : first.mode }];
    }
    piv.push(ext);
    if (piv[piv.length - 1] !== vals.length - 1 && Math.abs(vals[vals.length - 1] - vals[ext]) >= 0.01) {
        // 最後の小さな戻りは揺れとして切り捨てる
    }
    const out = [];
    for (let k = 0; k + 1 < piv.length; k++) {
        const a = piv[k];
        const b = piv[k + 1];
        const fromK = owner[a];
        const toK = owner[b];
        const sub = grp.slice(fromK, toK + 1);
        out.push({
            ...grp[fromK],
            dir: vals[b] >= vals[a] ? 1 : -1,
            s0: vals[a] / len,
            s1: vals[b] / len,
            t0: times[a],
            t1: times[b],
            conf: avgConf(grp, fromK, toK),
            confMin: Math.min(...sub.map((x) => x.confMin)),
            mode: sub.some((x) => x.mode === 'transit') ? 'transit' : grp[fromK].mode
        });
    }
    return out;
}
function avgConf(grp, from, to) {
    let w = 0;
    let c = 0;
    for (let k = from; k <= to; k++) {
        const l = Math.max(0.5, Math.abs(grp[k].s1 - grp[k].s0));
        w += l;
        c += l * grp[k].conf;
    }
    return w > 0 ? c / w : 1;
}
