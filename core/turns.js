/** 自転車の目安。3.5m/s(時速約13km)からの減速・再加速と、右折の待ち */
export const BICYCLE_TURN = { straightDeg: 30, slightSec: 2, turnSec: 7, sharpSec: 11, uturnSec: 18, rightExtraSec: 8 };
/** 区間を dir の向きに進むときの、出始めの向き(単位ベクトル) */
export function headingOut(e, dir) {
    return unitAlong(e, dir, true);
}
/** 区間を dir の向きに進んだときの、終わりの向き(単位ベクトル) */
export function headingIn(e, dir) {
    return unitAlong(e, dir, false);
}
function unitAlong(e, dir, atStart) {
    const pts = dir === 1 ? e.pts : [...e.pts].reverse();
    // 端の小さな折れ(交差点の角の丸め)に引っぱられないよう、端から最大15m先の点で向きを見る
    const n = pts.length;
    if (n < 2)
        return { x: 1, y: 0 };
    const [p0, step] = atStart ? [0, 1] : [n - 1, -1];
    const a = pts[p0];
    let b = pts[p0 + step];
    let walked = 0;
    for (let i = p0 + step; i >= 0 && i < n; i += step) {
        const q = pts[i];
        walked = Math.hypot(q.x - a.x, q.y - a.y);
        b = q;
        if (walked >= 15)
            break;
    }
    const dx = atStart ? b.x - a.x : a.x - b.x;
    const dy = atStart ? b.y - a.y : a.y - b.y;
    const L = Math.hypot(dx, dy) || 1;
    return { x: dx / L, y: dy / L };
}
/** 入ってきた向きから出ていく向きへの変化(度)。+ は左(反時計回り)、- は右 */
export function turnDeg(hIn, hOut) {
    const cross = hIn.x * hOut.y - hIn.y * hOut.x;
    const dot = hIn.x * hOut.x + hIn.y * hOut.y;
    return (Math.atan2(cross, dot) * 180) / Math.PI;
}
export function classifyTurn(deg, uturn, c) {
    const a = Math.abs(deg);
    if (uturn)
        return { kind: 'uturn', deg, sec: c.uturnSec };
    if (a < c.straightDeg)
        return { kind: 'straight', deg, sec: 0 };
    const right = deg < 0 ? c.rightExtraSec : 0;
    if (a < 60)
        return { kind: 'slight', deg, sec: c.slightSec };
    if (a < 135)
        return { kind: 'turn', deg, sec: c.turnSec + right };
    return { kind: 'sharp', deg, sec: c.sharpSec + right };
}
/** 区間 e1 を d1 の向きに走り終えて、区間 e2 を d2 の向きに走り出すときの曲がり */
export function turnBetween(g, e1, d1, e2, d2, c) {
    const a = g.edges[e1];
    const b = g.edges[e2];
    const uturn = e1 === e2 && d1 !== d2;
    return classifyTurn(turnDeg(headingIn(a, d1), headingOut(b, d2)), uturn, c);
}
/** 経路(つながった区間の並び)の曲がりを数える。歩きの区間・つながっていない所は数えない */
export function summarizeTurns(g, steps, c) {
    const out = { turns: 0, rightTurns: 0, uturns: 0, sec: 0 };
    for (let i = 1; i < steps.length; i++) {
        const p = steps[i - 1];
        const s = steps[i];
        if (p.via !== 'vehicle' || s.via !== 'vehicle')
            continue;
        const pe = g.edges[p.edge];
        const se = g.edges[s.edge];
        const pEnd = p.dir === 1 ? pe.b : pe.a;
        const sStart = s.dir === 1 ? se.a : se.b;
        if (pEnd !== sStart)
            continue;
        const t = turnBetween(g, p.edge, p.dir, s.edge, s.dir, c);
        out.sec += t.sec;
        if (t.kind === 'uturn')
            out.uturns++;
        if (t.kind === 'turn' || t.kind === 'sharp' || t.kind === 'uturn')
            out.turns++;
        if ((t.kind === 'turn' || t.kind === 'sharp') && t.deg < 0)
            out.rightTurns++;
    }
    return out;
}
// ---------- 対象にする道(建物が面していて、再建築できそうな道) ----------
/** 建物が面さない・細すぎて再建築の見込みが薄い道の種類 */
const NOT_FRONTAGE_HW = new Set(['footway', 'path', 'steps', 'cycleway', 'bridleway', 'track', 'corridor', 'platform', 'elevator', 'proposed', 'construction', 'motorway', 'motorway_link', 'bus_guideway', 'raceway']);
const NOT_FRONTAGE_SERVICE = new Set(['parking_aisle', 'driveway', 'drive-through', 'emergency_access', 'alley']);
/**
 * 家が面している道か(巡回の対象にするか)の目安。
 * 外すもの:歩道・小道・階段・自転車道・農道・高速道路、駐車場の通路・敷地内の通路・路地(service=alley)、橋・トンネル。
 * 利用者が描いた補助線は対象にする。
 */
export function isFrontageRoad(e) {
    if (e.aux)
        return true;
    if (NOT_FRONTAGE_HW.has(e.highway))
        return false;
    const t = e.tags;
    if (e.highway === 'service' && NOT_FRONTAGE_SERVICE.has(t['service'] ?? ''))
        return false;
    if (t['bridge'] && t['bridge'] !== 'no')
        return false;
    if (t['tunnel'] && t['tunnel'] !== 'no')
        return false;
    if (t['area'] === 'yes')
        return false;
    // 私道(access=private)は外さない:位置指定道路など、家が面していて再建築できる私道が多いため(通れるかは計画側で別に扱う)
    return true;
}
