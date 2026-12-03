// 現在地の揺れに強い「次の道」案内。
//  - LiveMatcher: 現在地から今いる道路を推定(急に別の道へ切り替えない)
//  - GuidanceTracker: 計画上の進み具合は前にしか進まない(位置が揺れても案内が反転しない)
import { PROFILE_SPEED } from './access.js';
import { angleDiffDeg, bearingDeg, projectToPolyline } from './geo.js';
import { BICYCLE_TURN, turnBetween } from './turns.js';
export class LiveMatcher {
    g;
    last = null;
    pending = null;
    constructor(g) {
        this.g = g;
    }
    update(p, hAcc) {
        const radius = Math.max(30, 1.5 * (hAcc ?? 10));
        const hits = this.g.nearest(p, radius, 6);
        if (hits.length === 0) {
            this.last = null;
            this.pending = null;
            return null;
        }
        const out = (h) => ({ edge: h.edge, frac: h.frac, d: h.d, d2: this.secondDist(hits, h.edge) });
        const cur = hits.find((h) => h.edge === this.last);
        const best = hits[0];
        if (this.last == null || !cur) {
            this.last = best.edge;
            this.pending = null;
            return out(best);
        }
        if (best.edge !== cur.edge && best.d + 5 < cur.d) {
            // 切り替えは2回連続で別の道の方が明確に近い時だけ
            if (this.pending && this.pending.edge === best.edge)
                this.pending.n++;
            else
                this.pending = { edge: best.edge, n: 1 };
            if (this.pending.n >= 2) {
                this.last = best.edge;
                this.pending = null;
                return out(best);
            }
        }
        else
            this.pending = null;
        return out(cur);
    }
    /** 選んだ道と端を共有しない(交差点でつながっていない)道のうち、いちばん近いものの距離 */
    secondDist(hits, edge) {
        const e = this.g.edges[edge];
        let d2 = null;
        for (const h of hits) {
            if (h.edge === edge)
                continue;
            const o = this.g.edges[h.edge];
            if (o.a === e.a || o.a === e.b || o.b === e.a || o.b === e.b)
                continue;
            if (d2 == null || h.d < d2)
                d2 = h.d;
        }
        return d2;
    }
}
/** 計画外と判断するまでの、続けて計画の道に乗っていない点の数(1秒に1点なので約4秒) */
export const OFF_ROUTE_MISSES = 4;
/** 計画の先の区間・前の区間へ乗り直すのに要る、続けて同じ所にいる点の数 */
const RECAPTURE_HITS = 3;
/** 8区間より遠くへ乗り直すのに要る、続けて同じ所にいる点の数 */
const RECAPTURE_FAR_HITS = 6;
/** 遠くへ乗り直す証拠にする点の、道からの距離の上限(m) */
const FAR_HIT_MAX_D = 10;
/** ふつうの進み方で飛び越してよい、間の段の道のりの合計(m)。1秒ごとの点の間に短い段をいくつか過ぎることがあるため */
const SKIP_MAX_M = 60;
/** これより道のりが離れた段へ乗り直すのは「遠く」と同じ厳しさにする(m) */
const FAR_GAP_M = 150;
/** 曲がった直後の判定(turnedIntoNext)を使う、曲がり角の点からの距離の上限(m) */
const TURN_CORNER_MAX_M = 30;
/** 計画の道の近くでも、別の道のすぐ上にはっきりいる点がこれだけ続いたら、外れたと数え始める(すぐ横の並行路) */
const ASIDE_HITS = 6;
/** 「はっきり別の道の上」とみなす、計画の道までの距離と今の道までの距離の差(m) */
const ASIDE_MARGIN_M = 6;
export class GuidanceTracker {
    idx = 0;
    miss = 0;
    recap = null;
    flip = null;
    /** 曲がり角の近くで、進む向きが次の段の向きに続けて合った回数と、数えた時の段(turnedIntoNext 用) */
    turnSeen = 0;
    turnSeenIdx = -1;
    /** 計画の道の近く(精度の範囲内)だが、はっきり別の道の上にいる点が続いた数 */
    aside = 0;
    plan;
    vSpeed;
    g;
    constructor(plan, profile, vehicleSpeed, g) {
        this.plan = plan;
        this.vSpeed = vehicleSpeed ?? PROFILE_SPEED[profile];
        this.g = g ?? null;
    }
    /** その区間を、進んでいる向き travel(方位)で走っていると見てよいか。向きが分からなければ true */
    dirOk(q, hit, travel) {
        if (travel == null || !this.g)
            return true;
        return angleDiffDeg(stepBearing(this.g, this.plan.steps[q], hit.frac), travel) < 100;
    }
    /**
     * いまの道 hit と、進んでいる向き travel(GPS の進む向き。止まっている時は null)から、計画のどこにいるかを進める。
     * 普段は前にしか進まない(位置が揺れても案内が戻らない)。ただし、先の区間・前の区間に3回続けていると分かったら乗り直す
     * (同じ道を行き帰りする所・引き返した時に、計画の位置が先へ飛んだまま戻れなくならないように)。
     */
    update(hit, travel, p, hAcc) {
        const steps = this.plan.steps;
        const startIdx = this.idx;
        if (hit) {
            // 8区間先までで同じ道の段を探す。向きの合う段を優先し、向きが合う段が無ければ向きは問わない
            // (向きは行き帰りの見分けにだけ使う。向きの揺れで「外れた」にしない)
            let found = -1;
            let anyDir = -1;
            for (let q = this.idx; q < Math.min(steps.length, this.idx + 8); q++) {
                if (steps[q].edge !== hit.edge)
                    continue;
                // 間の道のりが長い(60m 超)先の段へは、ふつうの進み方では飛ばない(すぐ横の並行路を後で走る計画のとき、GPS がそちらに寄っても飛ばない)
                if (q > this.idx + 1 && this.gapTo(q) > SKIP_MAX_M)
                    continue;
                // 曲がった先の段へは、進む向きもそちらに変わってから進む(曲がる手前で横の道に寄って見えても先へ進めない)
                if (q > this.idx && !this.turnDirOk(q, hit, travel))
                    continue;
                if (anyDir < 0)
                    anyDir = q;
                if (this.dirOk(q, hit, travel)) {
                    found = q;
                    break;
                }
            }
            if (found < 0)
                found = anyDir;
            // 同じ道の行き→帰り(向きが逆の段)へ移るのは、向きの揺れ1回では移らず、2回続いたときだけ
            if (found > this.idx && steps[found].edge === steps[this.idx].edge && steps[found].dir !== steps[this.idx].dir) {
                this.flip = this.flip && this.flip.q === found ? { q: found, n: this.flip.n + 1 } : { q: found, n: 1 };
                if (this.flip.n < 2)
                    found = this.idx;
                else
                    this.flip = null;
            }
            else
                this.flip = null;
            if (found >= 0) {
                this.idx = found;
                this.miss = 0;
                this.recap = null;
                this.aside = 0;
            }
            else if (p && this.nearPlanEdge(p, hAcc)) {
                // GPS が揺れて横の道に乗ったように見えるだけ(いまの道・次の道のすぐそばにいる)。外れたとも、乗り直すとも数えない。
                // ただし、別の道のすぐ上(6m 以内)で計画の道よりはっきり近い点が続く(すぐ横の並行路を走っている)ときは、
                // 外れた数を戻さず、続けて ASIDE_HITS 回になったら外れたと数え始める(ゆっくり外れたと判断する)
                this.recap = null;
                if (hit.d <= 6 && this.planDist(p) >= hit.d + ASIDE_MARGIN_M) {
                    this.aside++;
                    if (this.aside >= ASIDE_HITS)
                        this.miss++;
                }
                else {
                    this.aside = 0;
                    this.miss = 0;
                }
            }
            else if (this.nearPlanJunction(hit)) {
                // 交差点のすぐそばで、横の道に乗ったように見えるだけ。外れたとは数えない(続けて外れた数も戻す)
                this.miss = 0;
                this.recap = null;
                this.aside = 0;
            }
            else {
                this.miss++;
                this.aside++;
                // 計画全体から乗り直す先を探す(いまの位置に近い順)
                let best = -1;
                for (let q = 0; q < steps.length; q++) {
                    if (steps[q].edge !== hit.edge || !this.dirOk(q, hit, travel))
                        continue;
                    if (best < 0 || Math.abs(q - this.idx) < Math.abs(best - this.idx))
                        best = q;
                }
                // 遠く(8区間より先・前、または道のりで 150m より先・前)へ乗り直す証拠にするのは、その道のすぐ上(10m 以内)にいる点だけ
                // 止まっている(向きが分からない)ときも同じ。止まっている間の位置の揺れで別の段へ移らない
                const far = best >= 0 && this.isFar(best);
                if (best >= 0 && (far || travel == null) && hit.d > FAR_HIT_MAX_D)
                    best = -1;
                if (best >= 0) {
                    this.recap = this.recap && this.recap.q === best ? { q: best, n: this.recap.n + 1 } : { q: best, n: 1 };
                    // 計画の遠く(8区間より先・前)へ移るのは、間違えると案内が大きく狂うので、続けて6回いるときだけ
                    if (this.recap.n >= (far ? RECAPTURE_FAR_HITS : RECAPTURE_HITS)) {
                        this.idx = best;
                        this.miss = 0;
                        this.recap = null;
                    }
                }
                else
                    this.recap = null;
            }
            // 曲がり角を曲がった直後:道の推定がまだ前の道や交差点の横の道に吸い付いていても、進む向きと位置が次の道なら、すぐ次へ進める
            // (この点ですでに段が進んだときは、同じ点で2段進まない)
            if (p && this.idx === startIdx && this.turnedIntoNext(travel, p, hAcc)) {
                this.idx++;
                this.miss = 0;
                this.recap = null;
                this.aside = 0;
            }
        }
        else if (p && this.nearPlanEdge(p, hAcc)) {
            // 近くに道が見つからない(GPS が大きく揺れた)が、計画の道からは精度の範囲内。外れたとは数えない(数は戻さない)
            this.recap = null;
            this.turnSeen = 0;
        }
        else {
            // 点が無い・道が無い:乗り直しの「続けて」は途切れる
            this.miss++;
            this.recap = null;
            this.turnSeen = 0;
        }
        const g = this.peek();
        // 終わりは、最後の段にいて、その段の終わりまで(進む向きに)15m 以内のときだけ
        const last = steps[steps.length - 1];
        if (last && this.idx >= steps.length - 1 && hit != null && last.edge === hit.edge) {
            const rest = (last.dir === 1 ? 1 - hit.frac : hit.frac) * last.len;
            g.done = rest <= 15;
        }
        return g;
    }
    /**
     * 段 q がいまの段から曲がった先なら、進む向きが段 q の向きに近い(45度以内)か。曲がらないなら true。
     * 向きが分からない(止まっている・ゆっくり)ときは、段 q の道のすぐ上(8m 以内)で、曲がり角から 25m 以上入っていれば true
     */
    turnDirOk(q, hit, travel) {
        if (!this.g)
            return true;
        const cur = this.plan.steps[this.idx];
        const st = this.plan.steps[q];
        if (!cur || cur.edge === st.edge)
            return true;
        const curB = stepBearing(this.g, cur, cur.dir === 1 ? 1 : 0);
        const qB = stepBearing(this.g, st, hit.frac);
        if (angleDiffDeg(curB, qB) < 50)
            return true;
        if (travel == null)
            return hit.d <= 8 && (st.dir === 1 ? hit.frac : 1 - hit.frac) * st.len >= 25;
        return angleDiffDeg(travel, qB) <= 45;
    }
    /** 段 q が、いまの段から遠い(8区間より先・前、または間の道のりが 150m 超)か */
    isFar(q) {
        if (Math.abs(q - this.idx) > 8)
            return true;
        let d = 0;
        const [a, b] = q > this.idx ? [this.idx + 1, q] : [q + 1, this.idx];
        for (let i = a; i < b; i++)
            d += this.plan.steps[i].len;
        return d > FAR_GAP_M;
    }
    /** いまの段の次から段 q の手前までの道のり(いまの段の残りは含めない) */
    gapTo(q) {
        let d = 0;
        for (let i = this.idx + 1; i < q; i++)
            d += this.plan.steps[i].len;
        return d;
    }
    /** 点 p から、いまの段・次の段の道までの近い方の距離 */
    planDist(p) {
        let d = Infinity;
        for (const q of [this.idx, this.idx + 1]) {
            const st = this.plan.steps[q];
            if (st)
                d = Math.min(d, this.distTo(p, st.edge));
        }
        return d;
    }
    /** 点 p から区間までの距離 */
    distTo(p, edge) {
        const e = this.g.edges[edge];
        return projectToPolyline(p, e.pts, e.cum).d;
    }
    /**
     * p が、いまの段・次の段の道から GPS の精度の2.5倍ほど(12〜40m)の所にいるか。精度の値は約7割の点が入る半径で、
     * 揺れは数秒続けて同じ側へ寄るため、2倍だと精度の悪い時に「外れた」と誤って言う
     */
    nearPlanEdge(p, hAcc) {
        if (!this.g)
            return false;
        const tol = Math.min(40, Math.max(12, 2.5 * (hAcc ?? 6)));
        for (const q of [this.idx, this.idx + 1]) {
            const st = this.plan.steps[q];
            if (st && this.distTo(p, st.edge) <= tol)
                return true;
        }
        return false;
    }
    /**
     * いまの段の終わり(曲がり角)の近くで、進む向きが次の段の向きに変わり、位置も次の段の道の方が近いか。
     * 道の推定(LiveMatcher)は計画を知らず、曲がった直後は前の道や交差点の横の道に吸い付いたままのことがあるので、
     * 点 p をいまの段・次の段の道に直接当てはめて見る。まっすぐ続く所では使わない(向きで見分けられないため)。
     * GPS の位置は揺れが数秒同じ側に残り、曲がった後も前の道の上に見え続けることがある。一方、進む向き(ドップラー)はすぐ変わる。
     * そこで、向きが2回続けて次の段に合い、位置も次の段の道から精度の範囲内なら、前の道の方が近く見えていても進める。
     */
    turnedIntoNext(travel, p, hAcc) {
        // 前の段で数えた回数は持ち越さない
        const seen = this.turnSeenIdx === this.idx ? this.turnSeen : 0;
        this.turnSeen = 0;
        this.turnSeenIdx = this.idx;
        if (travel == null || !this.g)
            return false;
        const cur = this.plan.steps[this.idx];
        const nx = this.plan.steps[this.idx + 1];
        if (!cur || !nx)
            return false;
        const ce = this.g.edges[cur.edge];
        const pc = projectToPolyline(p, ce.pts, ce.cum);
        const rest = cur.dir === 1 ? ce.len - pc.s : pc.s;
        if (rest > 25)
            return false;
        // 曲がり角の点から遠い(30m 超)なら使わない(曲がり角を過ぎた先の別の道で曲がったときに進めない)
        const corner = ce.pts[cur.dir === 1 ? ce.pts.length - 1 : 0];
        if (Math.hypot(p.x - corner.x, p.y - corner.y) > TURN_CORNER_MAX_M)
            return false;
        const curB = stepBearing(this.g, cur, cur.dir === 1 ? 1 : 0);
        const nxB = stepBearing(this.g, nx, nx.dir === 1 ? 0 : 1);
        // 次の道から離れていてよい幅は 12〜18m(手前の別の道で曲がったときに進めない)
        const tol = Math.min(18, Math.max(12, 1.5 * (hAcc ?? 6)));
        if (nx.edge === cur.edge) {
            // 同じ道を引き返す(行き止まりなど):向きが2回続けて逆になり、その道から精度の範囲内なら進める
            // (道の推定が横の道に吸い付いていると、同じ道での向きの見分けが使えないため)
            if (nx.dir === cur.dir || angleDiffDeg(travel, nxB) > 35)
                return false;
            this.turnSeen = seen + 1;
            return this.turnSeen >= 2 && pc.d <= tol;
        }
        const ne = this.g.edges[nx.edge];
        const pn = projectToPolyline(p, ne.pts, ne.cum);
        const turn = angleDiffDeg(curB, nxB);
        if (turn < 30)
            return false;
        if (turn < 50) {
            // ゆるい曲がり(30〜50度):向きの差が小さく揺れと見分けにくいので、曲がり角を過ぎ(前の道の端より先に見え)、
            // 次の道の方がはっきり近く、向きも次の道に近いときだけ
            return rest <= 5 && pn.d + 3 <= pc.d && angleDiffDeg(travel, nxB) <= 20 && angleDiffDeg(travel, curB) >= 25;
        }
        if (angleDiffDeg(travel, nxB) > 35 || angleDiffDeg(travel, curB) < 50)
            return false;
        this.turnSeen = seen + 1;
        if (rest <= 20 && pn.d <= 8 && pn.d <= pc.d + 2)
            return true;
        return this.turnSeen >= 2 && pn.d <= tol;
    }
    /** hit が、いまの段・次の段の端の交差点から 15m 以内か(交差点では横の道が近く見えるため) */
    nearPlanJunction(hit) {
        if (!this.g)
            return false;
        const e = this.g.edges[hit.edge];
        const s = hit.frac * e.len;
        const ends = [];
        if (s <= 15)
            ends.push(e.a);
        if (e.len - s <= 15)
            ends.push(e.b);
        if (ends.length === 0)
            return false;
        for (const q of [this.idx, this.idx + 1]) {
            const st = this.plan.steps[q];
            if (!st)
                continue;
            const pe = this.g.edges[st.edge];
            if (ends.includes(pe.a) || ends.includes(pe.b))
                return true;
        }
        return false;
    }
    /** いまの状態(位置を入れずに読む) */
    peek() {
        const steps = this.plan.steps;
        let rem = 0;
        for (let q = this.idx; q < steps.length; q++)
            rem += steps[q].len / (steps[q].via === 'walk' ? PROFILE_SPEED.walk : this.vSpeed);
        return {
            index: this.idx,
            current: steps[this.idx] ?? null,
            upcoming: steps.slice(this.idx + 1, this.idx + 4),
            remainingSec: rem,
            offRoute: this.miss >= OFF_ROUTE_MISSES,
            done: false
        };
    }
    get position() {
        return this.idx;
    }
}
/** 再計算した計画に乗り換えるか。ほぼ同じ内容で案内が行ったり来たりしないよう、明確に良い時だけ切り替える。 */
export function shouldAdopt(oldRemainingSec, newPlan, offRoute, margin = 0.08) {
    if (offRoute)
        return true;
    return newPlan.estTotalSec < oldRemainingSec * (1 - margin);
}
/**
 * 計画の位置 idx の段の上での、いまの位置(曲がり角までの距離に使う)。今いる道 hit がその段の道ならそのまま、
 * 違う道に見えている(GPS の揺れで横の道に寄った)ときは、点 p をその段の道に当てはめる。p が遠すぎる(40m 超)・無いなら null
 */
export function hitOnStep(g, plan, idx, hit, p) {
    const st = plan.steps[idx];
    if (!st)
        return null;
    if (hit && hit.edge === st.edge)
        return hit;
    if (!p)
        return null;
    const e = g.edges[st.edge];
    const pr = projectToPolyline(p, e.pts, e.cum);
    if (pr.d > 40)
        return null;
    return { edge: st.edge, frac: e.len > 0 ? pr.s / e.len : 0, d: pr.d };
}
/** 計画の位置 idx(と今いる道の上の位置)から、次に曲がる所。まっすぐ進むところは飛ばす。計画が終わっていれば null */
export function nextManeuver(g, plan, idx, hit, c = BICYCLE_TURN) {
    const steps = plan.steps;
    if (idx < 0 || idx >= steps.length)
        return null;
    const cur = steps[idx];
    let dist = cur.len;
    if (hit && hit.edge === cur.edge)
        dist = (cur.dir === 1 ? 1 - hit.frac : hit.frac) * cur.len;
    for (let i = idx; i < steps.length; i++) {
        if (i > idx)
            dist += steps[i].len;
        const nx = steps[i + 1];
        if (!nx)
            return { kind: 'arrive', deg: 0, distM: dist, stepIndex: i };
        if (nx.via !== steps[i].via)
            return { kind: nx.via === 'walk' ? 'walk' : 'ride', deg: 0, distM: dist, stepIndex: i + 1 };
        const t = turnBetween(g, steps[i].edge, steps[i].dir, nx.edge, nx.dir, c);
        if (t.kind !== 'straight')
            return { kind: t.kind, deg: t.deg, distM: dist, stepIndex: i + 1 };
    }
    return null;
}
/** 曲がり角の言い方(やさしい言葉) */
export function maneuverText(m, bicycle = true) {
    const side = m.deg >= 0 ? '左' : '右';
    // 自転車の右折は二段階(交差点を渡ってから向きを変える)
    const two = bicycle && side === '右' ? '(二段階)' : '';
    switch (m.kind) {
        case 'arrive':
            return '計画の終わり';
        case 'walk':
            return '自転車を止めて歩く';
        case 'ride':
            return '自転車に戻る';
        case 'uturn':
            return '引き返す(Uターン)';
        case 'slight':
            return `ゆるく${side}へ`;
        case 'sharp':
            return `${side}へ大きく曲がる${two}`;
        case 'turn':
            return `${side}折${two}`;
        default:
            return 'まっすぐ';
    }
}
/** 矢印の向き(画面の上=進む向きからの角度、時計回り+)。Uターンは 180 */
export function maneuverArrowDeg(m) {
    if (m.kind === 'uturn')
        return 180;
    if (m.kind === 'arrive' || m.kind === 'walk' || m.kind === 'ride')
        return 0;
    return -m.deg;
}
/** 計画の区間の上の位置での、進む向き(方位、北=0・東=90) */
export function stepBearing(g, step, frac) {
    const e = g.edges[step.edge];
    const f = Math.min(1, Math.max(0, frac));
    const ahead = Math.min(1, Math.max(0, f + (step.dir * 8) / Math.max(1, e.len)));
    let a = g.pointOnEdge(step.edge, f);
    let b = g.pointOnEdge(step.edge, ahead);
    if (Math.hypot(b.x - a.x, b.y - a.y) < 0.5) {
        a = g.pointOnEdge(step.edge, step.dir === 1 ? 0 : 1);
        b = g.pointOnEdge(step.edge, step.dir === 1 ? 1 : 0);
    }
    return bearingDeg(a, b);
}
/** 方位(北=0・東=90)を8方位のやさしい言葉に */
export function compass8(bearing) {
    const names = ['北', '北東', '東', '南東', '南', '南西', '西', '北西'];
    const b = ((bearing % 360) + 360) % 360;
    return names[Math.round(b / 45) % 8];
}
/** 曲がったあとに進む方角と道の名前(例「北へ・松崎通り」)。曲がり角でなければ空 */
export function maneuverHeading(g, plan, m) {
    if (m.kind === 'arrive')
        return '';
    const st = plan.steps[m.stepIndex];
    if (!st)
        return '';
    const dir = `${compass8(stepBearing(g, st, st.dir === 1 ? 0 : 1))}へ`;
    const name = g.edges[st.edge].name;
    // 曲がったあと、まっすぐ続く長さ
    let run = 0;
    for (let i = m.stepIndex; i < plan.steps.length; i++) {
        run += plan.steps[i].len;
        const nx = plan.steps[i + 1];
        if (!nx || nx.via !== plan.steps[i].via)
            break;
        if (turnBetween(g, plan.steps[i].edge, plan.steps[i].dir, nx.edge, nx.dir, BICYCLE_TURN).kind !== 'straight')
            break;
    }
    const runTxt = run >= 1000 ? `${(run / 1000).toFixed(1)}km` : `${Math.round(run / 10) * 10}m`;
    return `${dir}${name ? `・${name}` : ''}(そのまま ${runTxt})`;
}
export const VOICE_DEFAULT = { farSec: 12, farMinM: 40, farMaxM: 60, nearSec: 4, nearMinM: 12, nearMaxM: 20, chainM: 30 };
/** 読み上げ用の言い方(かっこを外す) */
export function maneuverSpeech(m, bicycle = true) {
    return maneuverText(m, bicycle).replace('(二段階)', '、二段階で').replace('(Uターン)', '');
}
/**
 * 曲がり角ごとに、手前(far)と直前(near)で1回ずつ言う言葉を返す。言うことがなければ null。
 * 同じ曲がり角(計画の位置 stepIndex)では同じことを2回言わない。
 */
export class Announcer {
    said = new Map();
    o;
    constructor(o = {}) {
        this.o = { ...VOICE_DEFAULT, ...o };
    }
    reset() {
        this.said.clear();
    }
    /** then は、m で曲がったあとの次の曲がり角(距離は m の曲がり角から)。近ければ一緒に言う */
    update(m, speedMs, bicycle = true, then = null, hAcc = null) {
        if (!m)
            return null;
        const v = Math.max(1, speedMs);
        // GPS の精度が悪い(8m より大きい)ときは、距離の誤差で言いそびれないよう、その分だけ早めに言う(最大 +12m)。
        // 位置の揺れは数秒同じ向きに残り、進む向きの後ろへずれると曲がり角までの距離が長く見え続けるので、精度の悪い分をそのまま足す
        const slack = Math.min(12, Math.max(0, (hAcc ?? 0) - 8));
        const far = Math.min(this.o.farMaxM, Math.max(this.o.farMinM, v * this.o.farSec)) + slack;
        const near = Math.min(this.o.nearMaxM, Math.max(this.o.nearMinM, v * this.o.nearSec)) + slack;
        const s = this.mark(m.stepIndex);
        const chain = !!then && then.kind !== 'arrive' && m.kind !== 'arrive' && then.distM <= this.o.chainM;
        let what = maneuverSpeech(m, bicycle);
        if (chain)
            what += `、その先すぐ${maneuverSpeech(then, bicycle)}`;
        let out = null;
        if (m.distM <= near) {
            if (s.has('near'))
                return null;
            s.add('near').add('far');
            out = m.kind === 'arrive' ? 'まもなく、計画の終わりです' : `まもなく、${what}`;
        }
        else if (m.distM <= far && !s.has('far')) {
            s.add('far');
            const d = Math.round(m.distM / 10) * 10;
            out = m.kind === 'arrive' ? `${d}メートル先で、計画の終わりです` : `${d}メートル先、${what}`;
        }
        // 一息で言った次の曲がり角は、手前の案内を言わない(直前の「まもなく」だけ言う)
        if (out && chain)
            this.mark(then.stepIndex).add('far');
        return out;
    }
    mark(i) {
        const s = this.said.get(i) ?? new Set();
        this.said.set(i, s);
        return s;
    }
}
// ---------- 速さと曲がり角までの距離で、地図の拡大を決める ----------
/**
 * 画面の縦(CSS px)・速さ・次の曲がり角までの距離から、1m が何 px になる縮尺を返す。
 * まっすぐ長い所では先まで見え、曲がり角が近いと寄る。
 */
export function autoZoomScale(viewH, speedMs, distToTurnM) {
    let ahead = Math.min(240, Math.max(80, Math.max(0, speedMs) * 30));
    if (distToTurnM != null && distToTurnM < 90)
        ahead = Math.min(ahead, Math.max(45, distToTurnM * 1.5 + 30));
    return Math.min(12, Math.max(1.2, (viewH * 0.5) / ahead));
}
