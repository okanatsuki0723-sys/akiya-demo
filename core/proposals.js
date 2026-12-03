// 範囲の提案(第3弾):「この辺」を指すと、使える時間(1.5〜4時間、基本2時間)で回りきれる範囲を3案出す。
//  - 適当な大きさで切らない。道のつながりと回る順番(core/planner.ts の計画・曲がりの時間を含む)で、
//    時間内に回れる区間をそのまま「範囲」にする。
//  - 今まで行った所(確認済み・通った道)は、呼び出し側が渡す「まだ見ていない区間」から外れている。
//  - 1案目は指した場所のいちばん近くから。2案目・3案目は、それまでの案に入らなかった区間のうち、
//    指した場所に近い所から同じように作る(重ならない3案になる)。
//  - 範囲は、その範囲の入口から回って入口に戻る時間で測る(いまの場所から入口までの移動は別に出す)。
import { PROFILE_SPEED } from './access.js';
import { dist } from './geo.js';
import { planRoute } from './planner.js';
/** 提案に使える時間(分)。本人の要望:1.5〜4時間、基本2時間 */
export const PROPOSAL_BUDGET_MIN = [90, 120, 150, 180, 240];
export const PROPOSAL_DEFAULT_MIN = 120;
const DIRS = ['東', '北東', '北', '北西', '西', '南西', '南', '南東'];
/** 平面座標(x:東、y:北)での方角 */
export function directionLabel(from, to, nearM = 150) {
    const d = dist(from, to);
    if (d < nearM)
        return 'この辺';
    const deg = (Math.atan2(to.y - from.y, to.x - from.x) * 180) / Math.PI;
    return DIRS[((Math.round(deg / 45) % 8) + 8) % 8];
}
const mid = (g, ei) => {
    const e = g.edges[ei];
    const a = g.nodes[e.a];
    const b = g.nodes[e.b];
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
};
/**
 * 「この辺」(at)の近くで、使える時間で回りきれる範囲を最大 count 案。
 * required は「まだ見ていない・家が面した道」など、計画と同じ条件で選んだ区間。
 */
export function proposeAreas(g, required, at, opt) {
    return [...proposeAreasEach(g, required, at, opt)];
}
/** 1案ずつ返す(画面で「案1を計算中…」と出しながら、固まらずに計算するため) */
export function* proposeAreasEach(g, required, at, opt) {
    const count = opt.count ?? 3;
    const speed = opt.vehicleSpeed ?? PROFILE_SPEED[opt.profile];
    // 候補にする量:区間ごとの時間を見積もり(移動は回り道込みで1.5倍・観察・曲がり)、使える時間の1.3倍まで。
    // 回りきれない量を最初から渡さないことで、計算を軽くする。時間が余って候補を使い切ったら、候補を広げてやり直す。
    const estEdgeSec = (len) => (len * 1.5) / speed + 20 + len / 10 + 6;
    let left = [...new Set(required)].filter((ei) => opt.statusOf?.(ei) !== 'out_of_scope');
    const out = [];
    let misses = 0;
    while (out.length < count && left.length > 0 && misses < 20) {
        // 指した場所にいちばん近い区間を入口にする
        let seed = left[0];
        let sd = Infinity;
        for (const ei of left) {
            const d = dist(mid(g, ei), at);
            if (d < sd) {
                sd = d;
                seed = ei;
            }
        }
        const se = g.edges[seed];
        const entryNode = dist(g.nodes[se.a], at) <= dist(g.nodes[se.b], at) ? se.a : se.b;
        const entry = { x: g.nodes[entryNode].x, y: g.nodes[entryNode].y };
        // 入口に近い順
        const byEntry = left.map((ei) => ({ ei, d: dist(mid(g, ei), entry) })).sort((p, q) => p.d - q.d);
        let plan = null;
        for (const factor of [1.3, 2.2]) {
            const pool = [];
            let t = 0;
            for (const { ei } of byEntry) {
                if (t > opt.budgetSec * factor)
                    break;
                pool.push(ei);
                t += estEdgeSec(g.edges[ei].len);
            }
            plan = planRoute(g, pool, { ...opt, startNode: entryNode, endNode: entryNode, budgetSec: opt.budgetSec });
            const usedAll = plan.scheduled.length >= pool.length;
            if (!usedAll || pool.length >= byEntry.length || plan.estTotalSec >= opt.budgetSec * 0.85)
                break;
        }
        const edges = plan?.scheduled ?? [];
        if (!plan || edges.length === 0) {
            // 入口の区間が回れない(行けない道など)。その区間を外して次へ
            left = left.filter((ei) => ei !== seed);
            misses++;
            continue;
        }
        const lenM = edges.reduce((t, ei) => t + g.edges[ei].len, 0);
        const c = edges.reduce((t, ei) => {
            const m = mid(g, ei);
            return { x: t.x + m.x / edges.length, y: t.y + m.y / edges.length };
        }, { x: 0, y: 0 });
        // 候補にしただけで範囲に入らなかった区間は、この範囲の「入らなかった区間」ではないので外す
        const inArea = new Set(edges);
        plan.leftover = plan.leftover.filter((l) => inArea.has(l.edge));
        plan.needsConfirm = plan.needsConfirm.filter((n) => inArea.has(n.edge));
        const p = { edges, plan, lenM, estSec: plan.estTotalSec, entryNode, entry, center: c, dir: directionLabel(at, c), fromAtM: dist(at, c) };
        out.push(p);
        yield p;
        const used = new Set(edges);
        // 入口の区間は、回れなかった場合も含めて必ず外す(同じ入口から何度も試さない)
        left = left.filter((ei) => !used.has(ei) && ei !== seed);
    }
}
/** いまの場所から入口までの移動のおおよその時間(秒)。道の回り道を見込んで、まっすぐの距離の1.3倍 */
export function approachSec(from, p, speedMps) {
    return (dist(from, p.entry) * 1.3) / speedMps;
}
