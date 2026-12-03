const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
/** 凸包(Andrewの単調鎖) */
export function convexHull(points) {
    const p = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
    if (p.length <= 2)
        return p;
    const lower = [];
    for (const q of p) {
        while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0)
            lower.pop();
        lower.push(q);
    }
    const upper = [];
    for (let i = p.length - 1; i >= 0; i--) {
        const q = p[i];
        while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0)
            upper.pop();
        upper.push(q);
    }
    lower.pop();
    upper.pop();
    return lower.concat(upper);
}
/** 点の集まりを半径 r(m)だけ外へふくらませた範囲(各点の周りの円の凸包) */
export function bufferHull(points, r, n = 8) {
    const ring = [];
    for (const p of points)
        for (let i = 0; i < n; i++)
            ring.push({ x: p.x + r * Math.cos((2 * Math.PI * i) / n), y: p.y + r * Math.sin((2 * Math.PI * i) / n) });
    return convexHull(ring);
}
export function pointInPolygon(p, poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const a = poly[i];
        const b = poly[j];
        if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x)
            inside = !inside;
    }
    return inside;
}
/** 距離 eps(m)以内でつながるピンを1つのまとまりにし、minPts 件以上のものだけ返す */
export function clusterPins(pts, eps, minPts) {
    const parent = pts.map((_, i) => i);
    const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
    for (let i = 0; i < pts.length; i++) {
        for (let j = i + 1; j < pts.length; j++) {
            if (Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y) <= eps)
                parent[find(i)] = find(j);
        }
    }
    const groups = new Map();
    pts.forEach((_, i) => groups.set(find(i), [...(groups.get(find(i)) ?? []), i]));
    return [...groups.values()].filter((g) => g.length >= minPts);
}
export function suggestAreas(pts, opt = {}) {
    const eps = opt.eps ?? 150;
    const minPts = opt.minPts ?? 3;
    const buf = opt.buffer ?? 60;
    return clusterPins(pts, eps, minPts).map((g) => ({ pins: g, polygon: bufferHull(g.map((i) => pts[i]), buf) }));
}
/** 範囲の中にある道路区間(区間の中点が範囲内) */
export function edgesInPolygon(g, poly) {
    const out = [];
    for (const e of g.edges) {
        const m = g.pointOnEdge(e.idx, 0.5);
        if (pointInPolygon(m, poly))
            out.push(e.idx);
    }
    return out;
}
/**
 * 範囲の登録イベント。根拠は「おおよその範囲」で、精度(m)と登録の単位(batch)を残す。
 * 1件ずつ取り消せ、batch ごとにまとめて取り消すこともできる。
 */
export function areaEvents(g, edgeIdx, opt, base) {
    return edgeIdx.map((i) => ({
        id: base.newId(),
        ts: base.ts,
        dev: base.dev,
        type: 'inspect_manual',
        data: { edge: g.edges[i].id, side: opt.sides, s: 0, e: 1, basis: 'approx_area', accuracyM: opt.accuracyM, note: opt.note, batch: opt.batch }
    }));
}
export function sidesChoice(d) {
    return d === 'both' ? 'both' : d === 'fwd-left' ? 'L' : 'R';
}
