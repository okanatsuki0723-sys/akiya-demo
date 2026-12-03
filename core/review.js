/** 動いているとみなす速さ(m/s) */
const MOVING = 1.0;
/** これより長く点が来なければ、その間は時間に入れない(秒) */
const MAX_DT = 20;
/** 速さを学ぶのに要る、動いていた時間(秒) */
export const LEARN_MIN_MOVING_SEC = 600;
/** 区間ごとに、記録で確かめられた範囲(0〜1)を足し合わせる(重なりは1回だけ) */
function coveredFrac(chains) {
    const iv = new Map();
    for (const c of chains)
        for (const st of c.steps) {
            if (st.inferred)
                continue;
            const a = Math.max(0, Math.min(st.s0, st.s1));
            const b = Math.min(1, Math.max(st.s0, st.s1));
            if (b <= a)
                continue;
            const l = iv.get(st.edge) ?? [];
            l.push([a, b]);
            iv.set(st.edge, l);
        }
    const out = new Map();
    for (const [e, l] of iv) {
        l.sort((x, y) => x[0] - y[0]);
        let sum = 0;
        let cs = -1;
        let ce = -1;
        for (const [a, b] of l) {
            if (a > ce) {
                if (ce > cs)
                    sum += ce - cs;
                cs = a;
                ce = b;
            }
            else
                ce = Math.max(ce, b);
        }
        if (ce > cs)
            sum += ce - cs;
        out.set(e, Math.min(1, sum));
    }
    return out;
}
export function reviewRun(g, plan, chains, fixes, gaps) {
    const service = new Set(plan.steps.filter((s) => s.kind === 'service').map((s) => s.edge));
    const cov = coveredFrac(chains);
    let planLenM = 0;
    let doneLenM = 0;
    for (const e of service) {
        const len = g.edges[e].len;
        planLenM += len;
        // 8割以上走っていれば、その区間は走ったことにする(端の数mの取りこぼしで減らさない)
        const f = cov.get(e) ?? 0;
        doneLenM += f >= 0.8 ? len : len * f;
    }
    const fs = [...fixes].sort((a, b) => a.t - b.t);
    let movingSec = 0;
    let stoppedSec = 0;
    const speeds = [];
    for (let i = 1; i < fs.length; i++) {
        const dt = (fs[i].t - fs[i - 1].t) / 1000;
        if (dt <= 0 || dt > MAX_DT)
            continue;
        const p = g.proj.toXY(fs[i - 1]);
        const q = g.proj.toXY(fs[i]);
        const v = fs[i].speed != null && fs[i].speed >= 0 ? fs[i].speed : Math.hypot(q.x - p.x, q.y - p.y) / dt;
        if (v >= MOVING) {
            movingSec += dt;
            speeds.push(v);
        }
        else
            stoppedSec += dt;
    }
    const t0 = fs[0]?.t ?? 0;
    const t1 = fs[fs.length - 1]?.t ?? 0;
    let gapSec = 0;
    for (const gp of gaps) {
        const a = Math.max(gp.t0, t0);
        const b = Math.min(gp.t1, t1);
        if (b > a)
            gapSec += (b - a) / 1000;
    }
    speeds.sort((a, b) => a - b);
    const medianSpeed = speeds.length ? speeds[Math.floor(speeds.length / 2)] : null;
    return {
        planLenM,
        doneLenM,
        doneRatio: planLenM > 0 ? doneLenM / planLenM : 0,
        elapsedSec: fs.length > 1 ? (t1 - t0) / 1000 : 0,
        movingSec,
        stoppedSec,
        gapSec,
        estSec: plan.estTotalSec,
        turnSec: plan.turns?.sec ?? 0,
        medianSpeed,
        usableForSpeed: medianSpeed != null && movingSec >= LEARN_MIN_MOVING_SEC && speeds.length >= 120
    };
}
/** 学んだ速さ(m/s)を、今回の結果で少しだけ動かす。足りない回は使わない。2〜6 m/s の範囲に収める */
export function learnSpeed(old, r, weight = 0.3) {
    if (!r.usableForSpeed || r.medianSpeed == null)
        return old;
    const v = Math.min(6, Math.max(2, r.medianSpeed));
    const next = old == null ? v : old * (1 - weight) + v * weight;
    return Math.round(next * 100) / 100;
}
