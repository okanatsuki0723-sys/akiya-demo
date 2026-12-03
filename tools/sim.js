// 疑似GPS。実機のGPSの代わりに、ノイズ・欠測・停止・精度悪化を人工的に作って検証する。
// ※これは「シミュレーター試験」であり、実機の電池・OS挙動の検証ではない。
import { Projection, cumulative, pointAtLength } from '../core/geo.js';
export function rng(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}
function gauss(r) {
    const u = Math.max(1e-12, r());
    const v = r();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}
export function polyline(pts) {
    return pts.map(([x, y]) => ({ x, y }));
}
export function simulate(proj, poly, o = {}) {
    const speed = o.speed ?? 4;
    const hz = o.hz ?? 1;
    const sigma = o.sigma ?? 4;
    const r = rng(o.seed ?? 1);
    const t0 = o.t0 ?? Date.UTC(2026, 10, 22, 1, 0, 0);
    const sessionId = o.sessionId ?? 'S1';
    const cum = cumulative(poly);
    const total = cum[cum.length - 1];
    const stops = [...(o.stops ?? [])].sort((a, b) => a.atS - b.atS);
    const fixes = [];
    let s = 0;
    let sec = 0;
    let seq = o.seqStart ?? 0;
    let nx = 0;
    let ny = 0;
    const rho = 0.85;
    let stopIdx = 0;
    let stopLeft = 0;
    for (let guard = 0; guard < 200000; guard++) {
        if (stopLeft <= 0 && stopIdx < stops.length && s >= stops[stopIdx].atS) {
            stopLeft = stops[stopIdx].dur;
            stopIdx++;
        }
        const stopped = stopLeft > 0;
        if (stopped)
            stopLeft -= 1 / hz;
        const bad = (o.badAcc ?? []).find((b) => sec >= b.from && sec <= b.to);
        const sg = bad ? bad.sigma : sigma;
        nx = rho * nx + Math.sqrt(1 - rho * rho) * sg * gauss(r);
        ny = rho * ny + Math.sqrt(1 - rho * rho) * sg * gauss(r);
        const p = pointAtLength(poly, cum, s);
        const dropped = (o.drops ?? []).some(([a, b]) => sec >= a && sec <= b);
        if (!dropped) {
            const ll = proj.toLL({ x: p.x + nx, y: p.y + ny });
            fixes.push({
                id: `${sessionId}:${seq}`,
                sessionId,
                seq,
                t: t0 + Math.round((sec * 1000) / 1),
                lat: ll.lat,
                lon: ll.lon,
                hAcc: bad ? bad.hAcc : (o.hAcc ?? Math.max(5, sigma * 1.5)),
                speed: stopped ? 0 : speed,
                course: null,
                mode: o.mode ?? 'survey'
            });
            seq++;
        }
        sec += 1 / hz;
        if (!stopped)
            s += speed / hz;
        if (s >= total && !stopped)
            break;
    }
    return fixes;
}
/** 経路の一部だけ別モードにしたい時用 */
export function withMode(fixes, from, to, mode) {
    return fixes.map((f) => (f.t >= from && f.t <= to ? { ...f, mode } : f));
}
