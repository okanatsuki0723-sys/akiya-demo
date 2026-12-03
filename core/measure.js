function checkPts(pts) {
    for (const p of pts) {
        if (!Number.isFinite(p.x) || !Number.isFinite(p.y))
            throw new RangeError(`座標が不正です: ${p.x}, ${p.y}`);
    }
}
/** 各区間の長さ(m) */
export function segmentLengths(pts) {
    checkPts(pts);
    const out = [];
    for (let i = 1; i < pts.length; i++)
        out.push(Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
    return out;
}
/** 折れ線の合計の長さ(m)。点が1つ以下なら 0 */
export function pathLength(pts) {
    return segmentLengths(pts).reduce((s, d) => s + d, 0);
}
/** 折れ線の、長さでちょうど半分の位置(近くの案件を探すのに使う) */
export function pathMidpoint(pts) {
    if (pts.length === 0)
        return null;
    const segs = segmentLengths(pts);
    const half = segs.reduce((s, d) => s + d, 0) / 2;
    let acc = 0;
    for (let i = 0; i < segs.length; i++) {
        if (acc + segs[i] >= half && segs[i] > 0) {
            const t = (half - acc) / segs[i];
            return { x: pts[i].x + (pts[i + 1].x - pts[i].x) * t, y: pts[i].y + (pts[i + 1].y - pts[i].y) * t };
        }
        acc += segs[i];
    }
    return { ...pts[0] };
}
/** 長さの表示。10m 未満は 0.1m 単位(間口・道幅向け)、1km 未満は 1m 単位、それ以上は km */
export function fmtLen(m) {
    if (!Number.isFinite(m) || m < 0)
        throw new RangeError(`長さが不正です: ${m}`);
    if (m < 10)
        return `${(Math.round(m * 10) / 10).toFixed(1)}m`;
    if (m < 1000)
        return `${Math.round(m)}m`;
    return `${(m / 1000).toFixed(2)}km`;
}
/** 案件の欄(間口・道幅)に入れる値。0.1m に丸める */
export function toFieldMeters(m) {
    if (!Number.isFinite(m) || m < 0)
        throw new RangeError(`長さが不正です: ${m}`);
    return Math.round(m * 10) / 10;
}
/** 測った線の近くの案件(maxM 以内で一番近いもの)。無ければ null */
export function nearestTo(items, p, maxM) {
    let best = null;
    let bd = maxM;
    for (const it of items) {
        const d = Math.hypot(it.x - p.x, it.y - p.y);
        if (d <= bd) {
            bd = d;
            best = it;
        }
    }
    return best;
}
