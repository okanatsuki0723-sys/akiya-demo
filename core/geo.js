// 幾何ユーティリティ。道路グラフは「基準点まわりの平面メートル座標(x=東, y=北)」で扱う。
// 数キロ四方の調査範囲では、等距円筒図法で誤差は十分小さい(数十cm以下)。
const R_EARTH = 6371008.8;
const D2R = Math.PI / 180;
export class Projection {
    lat0;
    lon0;
    kx;
    ky;
    constructor(lat0, lon0) {
        this.lat0 = lat0;
        this.lon0 = lon0;
        this.ky = R_EARTH * D2R;
        this.kx = R_EARTH * D2R * Math.cos(lat0 * D2R);
    }
    toXY(ll) {
        return { x: (ll.lon - this.lon0) * this.kx, y: (ll.lat - this.lat0) * this.ky };
    }
    toLL(p) {
        return { lat: this.lat0 + p.y / this.ky, lon: this.lon0 + p.x / this.kx };
    }
}
export function haversine(a, b) {
    const dLat = (b.lat - a.lat) * D2R;
    const dLon = (b.lon - a.lon) * D2R;
    const s = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * D2R) * Math.cos(b.lat * D2R) * Math.sin(dLon / 2) ** 2;
    return 2 * R_EARTH * Math.asin(Math.min(1, Math.sqrt(s)));
}
export function dist(a, b) {
    return Math.hypot(a.x - b.x, a.y - b.y);
}
export function projectToSegment(p, a, b) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const l2 = dx * dx + dy * dy;
    let t = l2 === 0 ? 0 : ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2;
    t = Math.max(0, Math.min(1, t));
    const x = a.x + t * dx;
    const y = a.y + t * dy;
    return { t, x, y, d: Math.hypot(p.x - x, p.y - y) };
}
export function cumulative(pts) {
    const cum = [0];
    for (let i = 1; i < pts.length; i++)
        cum.push(cum[i - 1] + dist(pts[i - 1], pts[i]));
    return cum;
}
export function projectToPolyline(p, pts, cum) {
    let best = { s: 0, x: pts[0].x, y: pts[0].y, d: Infinity, seg: 0 };
    for (let i = 0; i < pts.length - 1; i++) {
        const r = projectToSegment(p, pts[i], pts[i + 1]);
        if (r.d < best.d) {
            best = { s: cum[i] + r.t * (cum[i + 1] - cum[i]), x: r.x, y: r.y, d: r.d, seg: i };
        }
    }
    return best;
}
export function pointAtLength(pts, cum, s) {
    const total = cum[cum.length - 1];
    if (s <= 0)
        return pts[0];
    if (s >= total)
        return pts[pts.length - 1];
    let lo = 0;
    let hi = cum.length - 1;
    while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (cum[mid] <= s)
            lo = mid;
        else
            hi = mid;
    }
    const seg = cum[hi] - cum[lo];
    const t = seg === 0 ? 0 : (s - cum[lo]) / seg;
    return { x: pts[lo].x + (pts[hi].x - pts[lo].x) * t, y: pts[lo].y + (pts[hi].y - pts[lo].y) * t };
}
/** 区間 [s0,s1](道なり距離)の部分折れ線 */
export function subPolyline(pts, cum, s0, s1) {
    const out = [pointAtLength(pts, cum, s0)];
    for (let i = 1; i < pts.length - 1; i++) {
        if (cum[i] > s0 && cum[i] < s1)
            out.push(pts[i]);
    }
    out.push(pointAtLength(pts, cum, s1));
    return out;
}
/** 方位(北=0, 東=90) */
export function bearingDeg(a, b) {
    const deg = Math.atan2(b.x - a.x, b.y - a.y) / D2R;
    return (deg + 360) % 360;
}
export function angleDiffDeg(a, b) {
    let d = Math.abs(a - b) % 360;
    if (d > 180)
        d = 360 - d;
    return d;
}
/** 道のどちら側か: 進行方向(a→b)に対して点が左なら 'L', 右なら 'R' */
export function sideOfSegment(p, a, b) {
    const cross = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
    return cross >= 0 ? 'L' : 'R';
}
