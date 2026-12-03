// 「通りごとに一本道で回る」計画(自転車の直進ベース)。
//  - 回る道をすべて1回ずつ通り、足りないつなぎ(どうしても二度通る所)はなるべく短くする(郵便配達の道順の考え方:
//    奇数本の道が集まる交差点どうしを短い道で結ぶ)。
//  - 交差点ごとに「入ってきた道 → 出ていく道」の組をまっすぐ同士で先に決めるので、縦の道・横の道はそれぞれ端から端まで
//    一本道で走る形になる。輪がいくつかに分かれたら、曲がりの時間がいちばん増えない交差点でつなぐ。
//  - 計算できないとき(一方通行・歩きの区間・つながらない・数が多すぎる)は null を返し、今までの計画を使う。
import { MinHeap } from './heap.js';
import { classifyTurn, headingIn, headingOut, turnDeg } from './turns.js';
const MAX_ODD = 600;
/** 両向きに通れる道だけの、向きのない道のつながり */
function undirected(g, adj) {
    const fwd = new Uint8Array(g.edges.length);
    const bwd = new Uint8Array(g.edges.length);
    for (const arcs of adj)
        for (const a of arcs)
            (a.dir === 1 ? fwd : bwd)[a.edge] = 1;
    const both = new Uint8Array(g.edges.length);
    const uadj = g.nodes.map(() => []);
    for (const e of g.edges) {
        // 輪になった道(始まりと終わりが同じ交差点)も、逆向きに通れるときだけ
        if (!fwd[e.idx] || !bwd[e.idx])
            continue;
        both[e.idx] = 1;
        uadj[e.a].push({ edge: e.idx, to: e.b });
        if (e.a !== e.b)
            uadj[e.b].push({ edge: e.idx, to: e.a });
    }
    return { uadj, both };
}
/** srcs(複数可)からの最短距離と、来た道 */
function spFrom(g, uadj, srcs) {
    const n = g.nodes.length;
    const d = new Float64Array(n).fill(Infinity);
    const pe = new Int32Array(n).fill(-1);
    const pn = new Int32Array(n).fill(-1);
    const h = new MinHeap();
    for (const s of srcs) {
        d[s] = 0;
        h.push(0, s);
    }
    for (;;) {
        const t = h.pop();
        if (!t)
            break;
        if (t.key > d[t.val])
            continue;
        for (const a of uadj[t.val]) {
            const nd = t.key + g.edges[a.edge].len;
            if (nd < d[a.to]) {
                d[a.to] = nd;
                pe[a.to] = a.edge;
                pn[a.to] = t.val;
                h.push(nd, a.to);
            }
        }
    }
    return { d, pe, pn };
}
function pathEdges(sp, dst) {
    const out = [];
    let c = dst;
    let guard = 0;
    while (sp.pe[c] >= 0 && guard++ < 1e6) {
        out.push(sp.pe[c]);
        c = sp.pn[c];
    }
    return out;
}
/**
 * 回る道 required を、start から(end があれば end まで)1本の道順にする。できなければ null。
 * required はどれも両向きに通れること(そうでなければ null)。
 * 両向きの道だけでは出発点とつながらないまとまりは外し、skipped で返す(呼ぶ側で寄り道として足す)。
 */
export function streetTour(g, adj, required, start, end, turn) {
    const req = [...new Set(required)];
    if (req.length === 0)
        return null;
    const { uadj, both } = undirected(g, adj);
    if (req.some((e) => !both[e]))
        return null;
    // 道のコピー(重ねて通る分も1本ずつ)。edge=-1 はつじつま合わせの仮の道(end→start)
    const copyEdge = [];
    const copyA = [];
    const copyB = [];
    const copyReq = [];
    const addCopy = (edge, isReq) => {
        copyEdge.push(edge);
        copyA.push(g.edges[edge].a);
        copyB.push(g.edges[edge].b);
        copyReq.push(isReq);
    };
    for (const e of req)
        addCopy(e, true);
    // ---- 1) 離れたまとまりを、短いつなぎでひとつにする(出発点・終わりの地点も含める) ----
    const inTree = new Uint8Array(g.nodes.length);
    const compOf = new Int32Array(g.nodes.length).fill(-1);
    {
        const parent = new Map();
        const find = (x) => {
            while (parent.get(x) !== x) {
                const p = parent.get(x);
                parent.set(x, parent.get(p));
                x = p;
            }
            return x;
        };
        const touch = (x) => {
            if (!parent.has(x))
                parent.set(x, x);
        };
        for (const e of req) {
            const ed = g.edges[e];
            touch(ed.a);
            touch(ed.b);
            const ra = find(ed.a);
            const rb = find(ed.b);
            if (ra !== rb)
                parent.set(ra, rb);
        }
        touch(start);
        if (end != null)
            touch(end);
        for (const x of parent.keys())
            compOf[x] = find(x);
    }
    const compNodes = new Map();
    compOf.forEach((c, x) => {
        if (c < 0)
            return;
        const l = compNodes.get(c);
        if (l)
            l.push(x);
        else
            compNodes.set(c, [x]);
    });
    const treeComps = new Set([compOf[start]]);
    for (const x of compNodes.get(compOf[start]))
        inTree[x] = 1;
    while (treeComps.size < compNodes.size) {
        const srcs = [];
        inTree.forEach((v, x) => {
            if (v)
                srcs.push(x);
        });
        const sp = spFrom(g, uadj, srcs);
        let best = -1;
        let bd = Infinity;
        for (const [c, xs] of compNodes) {
            if (treeComps.has(c))
                continue;
            for (const x of xs)
                if (sp.d[x] < bd) {
                    bd = sp.d[x];
                    best = x;
                }
        }
        if (best < 0 || !Number.isFinite(bd))
            break;
        const before = copyEdge.length;
        for (const e of pathEdges(sp, best))
            addCopy(e, false);
        const c = compOf[best];
        treeComps.add(c);
        for (const x of compNodes.get(c))
            inTree[x] = 1;
        // つないだ道の途中の交差点も木に入れる
        for (let i = before; i < copyEdge.length; i++) {
            inTree[copyA[i]] = 1;
            inTree[copyB[i]] = 1;
        }
    }
    // つながらなかったまとまりの道は外す(終わりの地点がつながらなければ計算しない)
    if (end != null && !treeComps.has(compOf[end]))
        return null;
    const skipped = [];
    {
        const keep = (i) => i >= req.length || treeComps.has(compOf[copyA[i]]);
        const idx = copyEdge.map((_, i) => i).filter((i) => {
            if (keep(i))
                return true;
            skipped.push(copyEdge[i]);
            return false;
        });
        if (idx.length === req.length - skipped.length && idx.length === 0)
            return null;
        const ce = idx.map((i) => copyEdge[i]);
        const ca = idx.map((i) => copyA[i]);
        const cb = idx.map((i) => copyB[i]);
        const cr = idx.map((i) => copyReq[i]);
        copyEdge.length = copyA.length = copyB.length = copyReq.length = 0;
        copyEdge.push(...ce);
        copyA.push(...ca);
        copyB.push(...cb);
        copyReq.push(...cr);
    }
    if (!copyReq.some((x) => x))
        return null;
    // ---- 2) 奇数本の道が集まる交差点どうしを、短い道でつなぐ(どうしても二度通る所) ----
    const deg = new Int32Array(g.nodes.length);
    for (let i = 0; i < copyEdge.length; i++) {
        deg[copyA[i]]++;
        deg[copyB[i]]++;
    }
    const oddSet = new Set();
    deg.forEach((d, x) => {
        if (d % 2 === 1)
            oddSet.add(x);
    });
    const toggle = (x) => (oddSet.has(x) ? oddSet.delete(x) : oddSet.add(x));
    let endNode = end;
    if (end != null && end !== start) {
        toggle(start);
        toggle(end);
    }
    else if (end == null)
        toggle(start);
    const odd = [...oddSet];
    if (odd.length > MAX_ODD)
        return null;
    // 奇数の交差点どうしの距離だけを覚える(全部の道の距離表は持たない: 大きな地図でメモリを使いすぎないように)
    const oddPos = new Map();
    odd.forEach((x, i) => oddPos.set(x, i));
    const K = odd.length;
    const dist = new Float64Array(K * K);
    for (let i = 0; i < K; i++) {
        const d = spFrom(g, uadj, [odd[i]]).d;
        for (let j = 0; j < K; j++)
            dist[i * K + j] = d[odd[j]];
    }
    const D = (a, b) => dist[oddPos.get(a) * K + oddPos.get(b)];
    // 近い組から順に結ぶ
    const pairsAll = [];
    for (let i = 0; i < odd.length; i++)
        for (let j = i + 1; j < odd.length; j++)
            pairsAll.push([D(odd[i], odd[j]), odd[i], odd[j]]);
    pairsAll.sort((p, q) => p[0] - q[0]);
    const used = new Set();
    let match = [];
    for (const [d, a, b] of pairsAll) {
        if (used.has(a) || used.has(b) || !Number.isFinite(d))
            continue;
        used.add(a);
        used.add(b);
        match.push([a, b]);
    }
    const unmatched = odd.filter((x) => !used.has(x));
    if (end == null) {
        // 終わりの地点は自由: 残った1つが終わり
        if (unmatched.length !== 1)
            return null;
        endNode = unmatched[0];
    }
    else if (unmatched.length > 0)
        return null;
    // 組の入れ替えで短くなるなら入れ替える
    for (let pass = 0; pass < 6; pass++) {
        let improved = false;
        for (let i = 0; i < match.length; i++) {
            for (let j = i + 1; j < match.length; j++) {
                const [a, b] = match[i];
                const [c, d] = match[j];
                const cur = D(a, b) + D(c, d);
                const o1 = D(a, c) + D(b, d);
                const o2 = D(a, d) + D(b, c);
                if (o1 < cur - 1e-6 && o1 <= o2) {
                    match[i] = [a, c];
                    match[j] = [b, d];
                    improved = true;
                }
                else if (o2 < cur - 1e-6) {
                    match[i] = [a, d];
                    match[j] = [b, c];
                    improved = true;
                }
            }
        }
        // 終わりが自由なら、余った1つ(終わりの地点)と組の片方を入れ替えて短くなるか見る
        if (end == null && endNode != null) {
            for (let i = 0; i < match.length; i++) {
                const [a, b] = match[i];
                const t = endNode;
                const cur = D(a, b);
                if (D(t, b) < cur - 1e-6 && D(t, b) <= D(a, t)) {
                    match[i] = [t, b];
                    endNode = a;
                    improved = true;
                }
                else if (D(a, t) < cur - 1e-6) {
                    match[i] = [a, t];
                    endNode = b;
                    improved = true;
                }
            }
        }
        if (!improved)
            break;
    }
    match = match.filter(([a, b]) => a !== b);
    // 選んだ組だけ道を復元する
    for (const [a, b] of match)
        for (const e of pathEdges(spFrom(g, uadj, [a]), b))
            addCopy(e, false);
    const C = copyEdge.length;
    // 仮の道 end→start(終わりと出発が違うとき)
    let virt = -1;
    if (endNode != null && endNode !== start) {
        virt = C;
        copyEdge.push(-1);
        copyA.push(endNode);
        copyB.push(start);
        copyReq.push(false);
    }
    const NC = copyEdge.length;
    // ---- 3) 交差点ごとに「入る道 → 出る道」の組を、まっすぐ同士から決める ----
    // 端の番号: コピー c の a 側 = 2c、b 側 = 2c+1
    const endNodeOf = (x) => ((x & 1) === 0 ? copyA[x >> 1] : copyB[x >> 1]);
    const leaveH = new Array(NC * 2).fill(null);
    const arriveH = new Array(NC * 2).fill(null);
    for (let c = 0; c < NC; c++) {
        const e = copyEdge[c];
        if (e < 0)
            continue;
        const ed = g.edges[e];
        leaveH[2 * c] = headingOut(ed, 1);
        arriveH[2 * c] = headingIn(ed, -1);
        leaveH[2 * c + 1] = headingOut(ed, -1);
        arriveH[2 * c + 1] = headingIn(ed, 1);
    }
    /** 端 i から着いて、端 j から出るときの曲がりの時間 */
    const tc = (i, j) => {
        const ei = copyEdge[i >> 1];
        const ej = copyEdge[j >> 1];
        if (ei < 0 || ej < 0)
            return 0;
        return classifyTurn(turnDeg(arriveH[i], leaveH[j]), ei === ej, turn).sec;
    };
    const pc = (i, j) => (tc(i, j) + tc(j, i)) / 2;
    const endsAt = new Map();
    for (let x = 0; x < NC * 2; x++) {
        const n = endNodeOf(x);
        const l = endsAt.get(n);
        if (l)
            l.push(x);
        else
            endsAt.set(n, [x]);
    }
    const partner = new Int32Array(NC * 2).fill(-1);
    for (const [, xs] of endsAt) {
        if (xs.length % 2 !== 0)
            return null;
        const cand = [];
        for (let i = 0; i < xs.length; i++)
            for (let j = i + 1; j < xs.length; j++)
                cand.push([pc(xs[i], xs[j]), xs[i], xs[j]]);
        cand.sort((p, q) => p[0] - q[0]);
        for (const [, a, b] of cand) {
            if (partner[a] >= 0 || partner[b] >= 0)
                continue;
            partner[a] = b;
            partner[b] = a;
        }
    }
    // ---- 4) 輪に分け、曲がりの時間が増えにくい交差点でつなぐ ----
    const trailOf = new Int32Array(NC).fill(-1);
    let nTrail = 0;
    for (let c = 0; c < NC; c++) {
        if (trailOf[c] >= 0)
            continue;
        let x = 2 * c;
        let guard = 0;
        while (trailOf[x >> 1] < 0 && guard++ < NC * 2 + 2) {
            trailOf[x >> 1] = nTrail;
            x = partner[x ^ 1];
        }
        nTrail++;
    }
    const up = Array.from({ length: nTrail }, (_, i) => i);
    const fnd = (x) => {
        while (up[x] !== x) {
            up[x] = up[up[x]];
            x = up[x];
        }
        return x;
    };
    let groups = nTrail;
    for (let round = 0; round < 50 && groups > 1; round++) {
        // [増える時間, もとの組 x1-y1, x2-y2, 新しい組 a1-b1, a2-b2]
        const cands = [];
        for (const [, xs] of endsAt) {
            const pairs = [];
            for (const x of xs)
                if (x < partner[x])
                    pairs.push([x, partner[x]]);
            for (let i = 0; i < pairs.length; i++) {
                for (let j = i + 1; j < pairs.length; j++) {
                    const [x1, y1] = pairs[i];
                    const [x2, y2] = pairs[j];
                    if (fnd(trailOf[x1 >> 1]) === fnd(trailOf[x2 >> 1]))
                        continue;
                    const base = pc(x1, y1) + pc(x2, y2);
                    const o1 = pc(x1, x2) + pc(y1, y2);
                    const o2 = pc(x1, y2) + pc(y1, x2);
                    if (o1 <= o2)
                        cands.push([o1 - base, x1, y1, x2, y2, x1, x2, y1, y2]);
                    else
                        cands.push([o2 - base, x1, y1, x2, y2, x1, y2, y1, x2]);
                }
            }
        }
        if (cands.length === 0)
            break;
        cands.sort((p, q) => p[0] - q[0]);
        let merged = 0;
        for (const [, x1, y1, x2, y2, a1, b1, a2, b2] of cands) {
            // もとの組がまだ残っていて、別々の輪のときだけつなぐ
            if (partner[x1] !== y1 || partner[x2] !== y2)
                continue;
            const ta = fnd(trailOf[x1 >> 1]);
            const tb = fnd(trailOf[x2 >> 1]);
            if (ta === tb)
                continue;
            partner[a1] = b1;
            partner[b1] = a1;
            partner[a2] = b2;
            partner[b2] = a2;
            up[ta] = tb;
            groups--;
            merged++;
        }
        if (merged === 0)
            break;
    }
    if (groups > 1)
        return null;
    // ---- 5) 道順にする ----
    const walk = (firstLeave, stopLeave) => {
        const out = [];
        let x = firstLeave;
        let guard = 0;
        do {
            const c = x >> 1;
            if (copyEdge[c] >= 0)
                out.push({ edge: copyEdge[c], dir: (x & 1) === 0 ? 1 : -1 });
            x = partner[x ^ 1];
            if (guard++ > NC + 2)
                return [];
        } while (x !== (stopLeave ?? firstLeave));
        return out;
    };
    const cost = (seq) => {
        let s = 0;
        for (let i = 1; i < seq.length; i++) {
            const p = seq[i - 1];
            const q = seq[i];
            const pe = g.edges[p.edge];
            const qe = g.edges[q.edge];
            s += classifyTurn(turnDeg(headingIn(pe, p.dir), headingOut(qe, q.dir)), p.edge === q.edge, turn).sec;
        }
        return s;
    };
    let seq;
    if (virt >= 0) {
        // 仮の道の start 側の端から出る(その組の相手)→ 仮の道の end 側に着くまで
        seq = walk(partner[2 * virt + 1], 2 * virt);
    }
    else {
        // 出発点で輪を切る。切る所(その曲がりはしなくてよい)と向きを選ぶ
        let best = null;
        let bc = Infinity;
        for (const x of endsAt.get(start) ?? []) {
            const s = walk(x, null);
            const c = cost(s);
            if (c < bc) {
                bc = c;
                best = s;
            }
        }
        if (!best)
            return null;
        seq = best;
    }
    if (seq.length < req.length - skipped.length)
        return null;
    return { seq, skipped };
}
