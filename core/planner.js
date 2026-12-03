// 未調査の道を効率よく回る巡回計画(道路の網羅型ルート: Rural Postman 問題の近似解法)。
//  - 既に分かっている物件の訪問順を並べる機能とは別。対象は「未確認の道路区間」。
//  - 最短・最適であることは証明していない。結果は「推奨ルート(ヒューリスティック)」として扱う。
//  - 最近傍へ毎回飛びつくだけでなく、1手先の見通し + 2-opt/or-opt の改善で、後から大きく戻る負担を減らす。
//  - 通行可否が不明('unknown')の道は許可されているものとして扱わず、「要確認」として一覧に残す。
//  - 必要な再通過(往復・折り返し)は認めるが、確認済みの距離は区間ごとに1回だけ数える。
import { applyOverride, evalAccess, PROFILE_SPEED } from './access.js';
import { dist } from './geo.js';
import { MinHeap } from './heap.js';
import { headingIn, headingOut, classifyTurn, summarizeTurns, turnDeg } from './turns.js';
import { streetTour } from './streetplan.js';
const DEFAULTS = { observeSecPerEdge: 20, observeSecPer100m: 10, maxTasks: 250, lookahead: 0.5 };
function accessOf(g, idx, profile, statusOf) {
    const e = g.edges[idx];
    let a;
    if (e.aux) {
        // 補助線(利用者が描いた道)は、設定した使い方だけ許可。未設定なら徒歩のみ
        const use = e.tags['akiya:access'] ?? 'walk';
        const ok = profile === 'walk' ? true : use === 'vehicle' || use === 'both';
        a = { fwd: ok ? 'yes' : 'unknown', bwd: ok ? 'yes' : 'unknown', reasons: ok ? ['利用者が描いた補助線'] : ['補助線は徒歩のみ(車両での通行は未確認)'] };
    }
    else
        a = evalAccess(e.tags, profile);
    const st = statusOf?.(idx);
    if (st === 'blocked' || st === 'no_entry')
        return applyOverride(a, st);
    return a;
}
function buildAdj(g, profile, statusOf) {
    const acc = g.edges.map((e) => accessOf(g, e.idx, profile, statusOf));
    const adj = g.nodes.map(() => []);
    for (const e of g.edges) {
        const a = acc[e.idx];
        if (a.fwd === 'yes')
            adj[e.a].push({ edge: e.idx, to: e.b, dir: 1 });
        if (a.bwd === 'yes' && !(e.a === e.b))
            adj[e.b].push({ edge: e.idx, to: e.a, dir: -1 });
    }
    return { adj, acc };
}
function dijkstra(g, adj, src, stopAt) {
    const n = g.nodes.length;
    const d = new Float64Array(n).fill(Infinity);
    const pn = new Int32Array(n).fill(-1);
    const pe = new Int32Array(n).fill(-1);
    const pd = new Int8Array(n);
    const heap = new MinHeap();
    d[src] = 0;
    heap.push(0, src);
    for (;;) {
        const top = heap.pop();
        if (!top)
            break;
        if (top.key > d[top.val])
            continue;
        if (top.val === stopAt)
            break;
        for (const arc of adj[top.val]) {
            const nd = top.key + g.edges[arc.edge].len;
            if (nd < d[arc.to]) {
                d[arc.to] = nd;
                pn[arc.to] = top.val;
                pe[arc.to] = arc.edge;
                pd[arc.to] = arc.dir;
                heap.push(nd, arc.to);
            }
        }
    }
    return { dist: d, prevNode: pn, prevEdge: pe, prevDir: pd };
}
function pathOf(sp, src, dst) {
    const out = [];
    let cur = dst;
    while (cur !== src) {
        if (sp.prevNode[cur] < 0)
            return [];
        out.push({ edge: sp.prevEdge[cur], dir: sp.prevDir[cur] });
        cur = sp.prevNode[cur];
    }
    return out.reverse();
}
// ---------- 曲がりを数える道探し(状態=「どの区間をどちら向きに走り終えたか」) ----------
// 区間 e を dir で走る「向きつきの区間」を番号 e*2(逆向きは +1)で表す。
const arcId = (edge, dir) => edge * 2 + (dir === 1 ? 0 : 1);
const arcEdge = (a) => a >> 1;
const arcDir = (a) => ((a & 1) === 0 ? 1 : -1);
function buildTurnNet(g, adj, speed, c) {
    const A = g.edges.length * 2;
    const head = new Int32Array(A).fill(-1);
    const sec = new Float64Array(A);
    const usable = new Uint8Array(A);
    const outOf = g.nodes.map(() => []);
    const into = g.nodes.map(() => []);
    const hIn = new Array(A).fill(null);
    const hOut = new Array(A).fill(null);
    adj.forEach((arcs, n) => {
        for (const arc of arcs) {
            const a = arcId(arc.edge, arc.dir);
            const e = g.edges[arc.edge];
            usable[a] = 1;
            head[a] = arc.to;
            sec[a] = e.len / speed;
            outOf[n].push(a);
            into[arc.to].push(a);
            hIn[a] = headingIn(e, arc.dir);
            hOut[a] = headingOut(e, arc.dir);
        }
    });
    const nextArc = new Array(A);
    const nextCost = new Array(A);
    const empty = new Int32Array(0);
    const emptyF = new Float64Array(0);
    for (let a = 0; a < A; a++) {
        if (!usable[a]) {
            nextArc[a] = empty;
            nextCost[a] = emptyF;
            continue;
        }
        const outs = outOf[head[a]];
        const na = new Int32Array(outs.length);
        const nc = new Float64Array(outs.length);
        outs.forEach((b, i) => {
            const uturn = arcEdge(a) === arcEdge(b) && a !== b;
            const t = classifyTurn(turnDeg(hIn[a], hOut[b]), uturn, c);
            na[i] = b;
            nc[i] = t.sec + sec[b];
        });
        nextArc[a] = na;
        nextCost[a] = nc;
    }
    return { head, sec, nextArc, nextCost, outOf, into };
}
/**
 * 行き先の一覧から、打ち切りの目印を作る。src ごとに呼ぶと、その出発で使う目印を返す。
 * ノードの行き先は「そのノードに着く区間のどれかが決まった」時点で最小が決まる(小さい順に決まるため)。
 */
function arcStopper(net, targets) {
    const arcT = new Int32Array(net.head.length);
    const nodeT = new Int32Array(net.outOf.length);
    targets.forEach((t, i) => {
        if (t >= 0)
            arcT[t] = i + 1;
        else
            nodeT[-t - 1] = i + 1;
    });
    const s = { arcT, nodeT, count: targets.length };
    return (src) => {
        const done = new Uint8Array(targets.length);
        let left = targets.length;
        const srcNode = src < 0 ? -src - 1 : net.head[src];
        // 出発したノード自体が行き先なら、そこまでは 0 で決まっている
        const ti = nodeT[srcNode];
        if (ti > 0) {
            done[ti - 1] = 1;
            left--;
        }
        return { s, done, left };
    };
}
/** 出発(ノードで止まっている key<0、または区間を走り終えた key>=0)から、各「向きつきの区間を走り終える」までの最小時間 */
function arcDijkstra(net, src, stop) {
    const A = net.head.length;
    const d = new Float64Array(A).fill(Infinity);
    const prev = new Int32Array(A).fill(-1);
    const heap = new MinHeap();
    const seed = (b, c) => {
        if (c < d[b]) {
            d[b] = c;
            prev[b] = -2;
            heap.push(c, b);
        }
    };
    if (src < 0)
        for (const b of net.outOf[-src - 1])
            seed(b, net.sec[b]);
    else {
        const na = net.nextArc[src];
        const nc = net.nextCost[src];
        for (let i = 0; i < na.length; i++)
            seed(na[i], nc[i]);
    }
    for (;;) {
        const top = heap.pop();
        if (!top)
            break;
        const a = top.val;
        if (top.key > d[a])
            continue;
        if (stop) {
            const ta = stop.s.arcT[a];
            if (ta > 0 && !stop.done[ta - 1]) {
                stop.done[ta - 1] = 1;
                stop.left--;
            }
            const tn = stop.s.nodeT[net.head[a]];
            if (tn > 0 && !stop.done[tn - 1]) {
                stop.done[tn - 1] = 1;
                stop.left--;
            }
            if (stop.left <= 0)
                break;
        }
        const na = net.nextArc[a];
        const nc = net.nextCost[a];
        for (let i = 0; i < na.length; i++) {
            const nd = top.key + nc[i];
            if (nd < d[na[i]]) {
                d[na[i]] = nd;
                prev[na[i]] = a;
                heap.push(nd, na[i]);
            }
        }
    }
    return { dist: d, prev };
}
function observeSecOf(len, o) {
    return o.observeSecPerEdge + (o.observeSecPer100m * len) / 100;
}
/** 与えられた道路網(adj)と速度で、タスク群を回る順序を決めて歩数(step)に展開する */
function routeTour(g, adj, via, speed, tasks, start, end, budgetSec, lookahead, skipImprove, walkSpeed, obsOf, turn = null, 
/** 最初の順番(ほかの方法で作った道順)。あれば 1手先を見る貪欲法の代わりに使い、そこから入れ替えで縮める */
seed = null) {
    // 「いる所」を数で表す: ノード n は -(n+1)、向きつきの区間を走り終えた所は arcId(>=0)。
    // 曲がりを数えないときは、いつもノードで表す(今までどおりの距離だけの計算)。
    const nodeKey = (n) => -(n + 1);
    const net = turn ? buildTurnNet(g, adj, speed, turn) : null;
    const entryKey = (op) => (net && op.steps[0].via === 'vehicle' ? arcId(op.steps[0].edge, op.steps[0].dir) : nodeKey(op.from));
    const exitKey = (op) => {
        const l = op.steps[op.steps.length - 1];
        return net && l.via === 'vehicle' ? arcId(l.edge, l.dir) : nodeKey(op.to);
    };
    const keyNode = (k) => (k < 0 ? -k - 1 : net.head[k]);
    const startKey = nodeKey(start);
    const endKey = end == null ? null : nodeKey(end);
    // 行き先(タスクの入口・終了地点)ごとの列番号
    const tgtIdx = new Map();
    const tgtList = [];
    const regT = (k) => {
        if (!tgtIdx.has(k)) {
            tgtIdx.set(k, tgtList.length);
            tgtList.push(k);
        }
    };
    if (endKey != null)
        regT(endKey);
    for (const t of tasks)
        for (const o of t.opts)
            regT(entryKey(o));
    /** 出発 src から行き先 tgt までの時間(秒)。区間が行き先なら、その区間を走り出す直前まで */
    const costTo = (src, tgt, nodeDist, sp) => {
        if (!net) {
            const sn = keyNode(src);
            const tn = keyNode(tgt);
            return sn === tn ? 0 : nodeDist[tn] / speed;
        }
        const asp = sp;
        if (tgt >= 0)
            return asp.dist[tgt] - net.sec[tgt];
        const tn = -tgt - 1;
        if (keyNode(src) === tn)
            return 0;
        let m = Infinity;
        for (const a of net.into[tn])
            if (asp.dist[a] < m)
                m = asp.dist[a];
        return m;
    };
    // 行き先が全部決まったら道探しを打ち切る(広く取り込んだ地図でも、回る所のまわりだけを調べる)
    const stop = net ? arcStopper(net, tgtList) : null;
    const rows = new Map();
    const rowOf = (src) => {
        let r = rows.get(src);
        if (r)
            return r;
        const sp = net ? arcDijkstra(net, src, stop?.(src)) : null;
        const nd = net ? null : dijkstra(g, adj, keyNode(src)).dist;
        r = new Float64Array(tgtList.length);
        for (let j = 0; j < tgtList.length; j++)
            r[j] = costTo(src, tgtList[j], nd, sp);
        rows.set(src, r);
        return r;
    };
    const link = (src, tgt) => rowOf(src)[tgtIdx.get(tgt)];
    // 選択肢ごとの入口(列番号)・出口・走る時間を先に求めておく(順番の入れ替えで何百万回も使うため)
    const entCol = tasks.map((t) => t.opts.map((o) => tgtIdx.get(entryKey(o))));
    const exKey = tasks.map((t) => t.opts.map((o) => exitKey(o)));
    const endCol = endKey == null ? -1 : tgtIdx.get(endKey);
    // 開始点から到達できない・終了地点へ戻れない選択肢は使えない
    const feasible = tasks.map((t) => t.opts.map((o) => Number.isFinite(link(startKey, entryKey(o))) && (endKey == null || Number.isFinite(link(exitKey(o), endKey)))));
    const dropped = [];
    const active = [];
    tasks.forEach((t, i) => {
        if (feasible[i].some((x) => x))
            active.push(i);
        else
            dropped.push({ task: i, reason: 'unreachable' });
    });
    const flipOf = (it) => {
        const t = tasks[it.t];
        if (t.opts.length === 2)
            return 1 - it.o;
        const op = t.opts[it.o];
        return op.from === op.to ? it.o : -1;
    };
    const L2 = (src, col) => rowOf(src)[col];
    const endLink = (src) => (endKey == null ? 0 : L2(src, endCol));
    const seqCost = (seq) => {
        if (seq.length === 0)
            return endLink(startKey);
        let c = 0;
        let cur = startKey;
        for (const it of seq) {
            c += L2(cur, entCol[it.t][it.o]) + tasks[it.t].opts[it.o].sec;
            cur = exKey[it.t][it.o];
        }
        return c + endLink(cur);
    };
    /** 道順の途中までの費用(pre[k] = 最初の k 個を回り終えるまで)と、各つなぎの費用。入れ替えの費用を1回で求めるため */
    const prefixOf = (s) => {
        const n = s.length;
        const pre = new Float64Array(n + 1);
        const conn = new Float64Array(n);
        let cur = startKey;
        for (let k = 0; k < n; k++) {
            const it = s[k];
            conn[k] = L2(cur, entCol[it.t][it.o]);
            pre[k + 1] = pre[k] + conn[k] + tasks[it.t].opts[it.o].sec;
            cur = exKey[it.t][it.o];
        }
        return { pre, conn, total: pre[n] + endLink(cur) };
    };
    // ---- 初期解: 1手先を見通す貪欲法(lookahead=0 で最近傍法) ----
    const remaining = new Set(active);
    let seq = [];
    let cur = startKey;
    if (seed) {
        for (const it of seed) {
            if (!remaining.has(it.t) || !feasible[it.t][it.o])
                continue;
            seq.push(it);
            remaining.delete(it.t);
            cur = exitKey(tasks[it.t].opts[it.o]);
        }
    }
    while (remaining.size > 0) {
        let best = null;
        for (const ti of remaining) {
            const t = tasks[ti];
            for (let oi = 0; oi < t.opts.length; oi++) {
                if (!feasible[ti][oi])
                    continue;
                const approach = L2(cur, entCol[ti][oi]);
                if (!Number.isFinite(approach))
                    continue;
                let follow = 0;
                if (lookahead > 0 && remaining.size > 1) {
                    let m = Infinity;
                    const row = rowOf(exKey[ti][oi]);
                    for (const tj of remaining) {
                        if (tj === ti)
                            continue;
                        const cols = entCol[tj];
                        for (let o2 = 0; o2 < cols.length; o2++) {
                            const v = row[cols[o2]];
                            if (v < m)
                                m = v;
                        }
                    }
                    follow = Number.isFinite(m) ? m : 0;
                }
                const score = approach + lookahead * follow;
                if (!best || score < best.score - 1e-9)
                    best = { it: { t: ti, o: oi }, score };
            }
        }
        if (!best) {
            for (const ti of remaining)
                dropped.push({ task: ti, reason: 'unreachable' });
            break;
        }
        seq.push(best.it);
        remaining.delete(best.it.t);
        cur = exKey[best.it.t][best.it.o];
    }
    // ---- 局所改善(2-opt / or-opt) ----
    let work = 0;
    const WORK_LIMIT = 4_000_000;
    // 入れ替えた道順の費用は、途中までの費用(prefixOf)を使って、入れ替えた所の前後だけを足し引きして求める
    // (道順を作り直して頭から足すのと同じ値。区間が数百あっても速い)
    const secOf = (it) => tasks[it.t].opts[it.o].sec;
    const entOf = (it) => entCol[it.t][it.o];
    const exOf = (it) => exKey[it.t][it.o];
    /** つながらない所(費用が無限)を含む道順のときだけ使う、頭から足し直す今までのやり方 */
    const improveSlow = () => {
        let again = true;
        let pass = 0;
        while (again && pass < 8 && work < WORK_LIMIT) {
            again = false;
            pass++;
            let base = seqCost(seq);
            for (let i = 0; i < seq.length - 1 && work < WORK_LIMIT; i++) {
                for (let j = i + 1; j < seq.length; j++) {
                    const flipped = [];
                    let ok = true;
                    for (let k = j; k >= i; k--) {
                        const f = flipOf(seq[k]);
                        if (f < 0) {
                            ok = false;
                            break;
                        }
                        flipped.push({ t: seq[k].t, o: f });
                    }
                    if (!ok)
                        continue;
                    const cand = seq.slice(0, i).concat(flipped, seq.slice(j + 1));
                    work += cand.length;
                    const c = seqCost(cand);
                    if (c < base - 1e-6) {
                        seq = cand;
                        base = c;
                        again = true;
                    }
                }
            }
            for (let L = 1; L <= 3 && work < WORK_LIMIT; L++) {
                for (let i = 0; i + L <= seq.length; i++) {
                    const seg = seq.slice(i, i + L);
                    const rest = seq.slice(0, i).concat(seq.slice(i + L));
                    let bestC = base;
                    let bestSeq = null;
                    const rev = [];
                    let okRev = true;
                    for (const it of [...seg].reverse()) {
                        const f = flipOf(it);
                        if (f < 0)
                            okRev = false;
                        rev.push({ t: it.t, o: f < 0 ? it.o : f });
                    }
                    for (let k = 0; k <= rest.length; k++) {
                        if (k === i)
                            continue;
                        for (const variant of okRev ? [seg, rev] : [seg]) {
                            const cand = rest.slice(0, k).concat(variant, rest.slice(k));
                            work += cand.length;
                            const c = seqCost(cand);
                            if (c < bestC - 1e-6) {
                                bestC = c;
                                bestSeq = cand;
                            }
                        }
                    }
                    if (bestSeq) {
                        seq = bestSeq;
                        base = bestC;
                        again = true;
                    }
                }
            }
        }
    };
    const improve = () => {
        if (!Number.isFinite(seqCost(seq)))
            return improveSlow();
        let again = true;
        let pass = 0;
        while (again && pass < 8 && work < WORK_LIMIT) {
            again = false;
            pass++;
            let P = prefixOf(seq);
            let base = P.total;
            // 2-opt: 区間を反転(向きも反転)
            for (let i = 0; i < seq.length - 1 && work < WORK_LIMIT; i++) {
                const fi = flipOf(seq[i]);
                if (fi < 0)
                    continue;
                // 反転した i..j の中の費用(走る時間+中のつなぎ)。j を1つ伸ばすたびに足していく
                let fl = { t: seq[i].t, o: fi };
                let inner = secOf(fl);
                const lastFl = fl; // 反転後の最後(元の i)
                for (let j = i + 1; j < seq.length; j++) {
                    const f = flipOf(seq[j]);
                    if (f < 0)
                        break; // これより長い反転も、この j を含むので作れない
                    const fj = { t: seq[j].t, o: f };
                    inner += secOf(fj) + L2(exOf(fj), entOf(fl));
                    fl = fj;
                    const n = seq.length;
                    work += n;
                    const before = i === 0 ? startKey : exOf(seq[i - 1]);
                    let c = P.pre[i] + L2(before, entOf(fj)) + inner;
                    if (j + 1 < n)
                        c += L2(exOf(lastFl), entOf(seq[j + 1])) + (P.pre[n] - P.pre[j + 1] - P.conn[j + 1]) + (P.total - P.pre[n]);
                    else
                        c += endLink(exOf(lastFl));
                    if (c < base - 1e-6) {
                        const flipped = [];
                        for (let k = j; k >= i; k--)
                            flipped.push({ t: seq[k].t, o: flipOf(seq[k]) });
                        seq = seq.slice(0, i).concat(flipped, seq.slice(j + 1));
                        P = prefixOf(seq);
                        base = P.total;
                        again = true;
                        // 道順が変わったので、i から j までの反転の費用を今の道順で数え直す(続きの j をくらべるため)
                        fl = { t: seq[i].t, o: flipOf(seq[i]) };
                        inner = secOf(fl);
                        for (let k = i + 1; k <= j; k++) {
                            const fk = { t: seq[k].t, o: flipOf(seq[k]) };
                            inner += secOf(fk) + L2(exOf(fk), entOf(fl));
                            fl = fk;
                        }
                        lastFl.t = seq[i].t;
                        lastFl.o = flipOf(seq[i]);
                    }
                }
            }
            // or-opt: 1〜3個の連なりを別の位置へ移す
            for (let L = 1; L <= 3 && work < WORK_LIMIT; L++) {
                for (let i = 0; i + L <= seq.length; i++) {
                    const seg = seq.slice(i, i + L);
                    const rest = seq.slice(0, i).concat(seq.slice(i + L));
                    let bestC = base;
                    let bestSeq = null;
                    const rev = [];
                    let okRev = true;
                    for (const it of [...seg].reverse()) {
                        const f = flipOf(it);
                        if (f < 0)
                            okRev = false;
                        rev.push({ t: it.t, o: f < 0 ? it.o : f });
                    }
                    const R = prefixOf(rest);
                    const m = rest.length;
                    const variants = okRev ? [seg, rev] : [seg];
                    const vin = variants.map((v) => {
                        let c = 0;
                        for (let q = 0; q < v.length; q++)
                            c += secOf(v[q]) + (q > 0 ? L2(exOf(v[q - 1]), entOf(v[q])) : 0);
                        return c;
                    });
                    for (let k = 0; k <= m; k++) {
                        if (k === i)
                            continue;
                        const before = k === 0 ? startKey : exOf(rest[k - 1]);
                        const row = rowOf(before);
                        for (let vi = 0; vi < variants.length; vi++) {
                            const v = variants[vi];
                            work += m + L;
                            let c = R.pre[k] + row[entOf(v[0])] + vin[vi];
                            const vx = exOf(v[v.length - 1]);
                            if (k < m)
                                c += L2(vx, entOf(rest[k])) + (R.pre[m] - R.pre[k] - R.conn[k]) + (R.total - R.pre[m]);
                            else
                                c += endLink(vx);
                            if (c < bestC - 1e-6) {
                                bestC = c;
                                bestSeq = rest.slice(0, k).concat(v, rest.slice(k));
                            }
                        }
                    }
                    if (bestSeq) {
                        seq = bestSeq;
                        P = prefixOf(seq);
                        base = P.total;
                        again = true;
                    }
                }
            }
        }
    };
    if (!skipImprove)
        improve();
    // ---- 経路への展開。調査対象の道を移動中に(必要な向きで)通る場合は、その場で調査として数える ----
    const taskByEdge = new Map();
    tasks.forEach((t, ti) => {
        if (t.kind === 'edge')
            taskByEdge.set(t.edges[0], [...(taskByEdge.get(t.edges[0]) ?? []), ti]);
    });
    const dstore = new Map();
    const spFrom = (n) => {
        let r = dstore.get(n);
        if (!r) {
            r = dijkstra(g, adj, n);
            dstore.set(n, r);
        }
        return r;
    };
    const arcStore = new Map();
    const arcSpFrom = (k) => {
        let r = arcStore.get(k);
        if (!r) {
            r = arcDijkstra(net, k, stop?.(k));
            arcStore.set(k, r);
        }
        return r;
    };
    /** 曲がりを数える道探しでの、src から行き先 tgt の手前(区間なら走り出す前、ノードなら着くまで)の道 */
    const arcPath = (src, tgt) => {
        const n = net;
        const sp = arcSpFrom(src);
        let last;
        if (tgt >= 0) {
            if (!Number.isFinite(sp.dist[tgt]))
                return [];
            last = sp.prev[tgt];
        }
        else {
            const tn = -tgt - 1;
            if (keyNode(src) === tn)
                return [];
            last = -1;
            let m = Infinity;
            for (const a of n.into[tn]) {
                if (sp.dist[a] < m) {
                    m = sp.dist[a];
                    last = a;
                }
            }
            if (last < 0)
                return [];
        }
        const out = [];
        let guard = 0;
        while (last >= 0 && guard++ < n.head.length + 2) {
            out.push({ edge: arcEdge(last), dir: arcDir(last) });
            last = sp.prev[last];
        }
        return out.reverse();
    };
    const expand = (order) => {
        const doneT = new Set();
        const steps = [];
        let at = startKey;
        const goTo = (target) => {
            if (!net && at === target)
                return;
            const path = net ? arcPath(at, target) : keyNode(at) === keyNode(target) ? [] : pathOf(spFrom(keyNode(at)), keyNode(at), keyNode(target));
            for (const a of path) {
                const e = g.edges[a.edge];
                let hit = -1;
                for (const ti of taskByEdge.get(a.edge) ?? []) {
                    if (!doneT.has(ti) && tasks[ti].opts.some((op) => op.steps[0].dir === a.dir)) {
                        hit = ti;
                        break;
                    }
                }
                if (hit >= 0) {
                    doneT.add(hit);
                    steps.push({ edge: a.edge, dir: a.dir, len: e.len, kind: 'service', via });
                }
                else
                    steps.push({ edge: a.edge, dir: a.dir, len: e.len, kind: 'connect', via });
            }
            if (!net)
                at = target;
            else if (path.length > 0) {
                // いる所 = 最後に走り終えた区間(次の曲がりの向きが分かる)。行き先の区間はまだ走っていない
                const l = path[path.length - 1];
                at = arcId(l.edge, l.dir);
            }
        };
        for (const it of order) {
            if (doneT.has(it.t))
                continue;
            const op = tasks[it.t].opts[it.o];
            goTo(entryKey(op));
            if (doneT.has(it.t)) {
                // 移動中に通って調査済みになった。区間が行き先だったときは、いる所はまだその区間の手前のまま
                continue;
            }
            for (const st of op.steps)
                steps.push(st);
            doneT.add(it.t);
            at = exitKey(op);
        }
        if (endKey != null)
            goTo(endKey);
        let sec = 0;
        for (const st of steps)
            sec += st.len / (st.via === 'walk' ? walkSpeed : speed);
        if (turn)
            sec += summarizeTurns(g, steps, turn).sec;
        let obs = 0;
        for (const ti of doneT)
            obs += tasks[ti].observeSec;
        return { steps, doneT, travelSec: sec, obsSec: obs, total: sec + obs };
    };
    // ---- 使える時間に収める: 1区間あたりの負担(移動+観察)が大きいものから外す ----
    if (budgetSec != null) {
        const approx = (s) => seqCost(s) + s.reduce((t, it) => t + tasks[it.t].observeSec, 0);
        const removeWorst = (cost) => {
            const base = cost(seq);
            let bestI = -1;
            let bestRatio = -Infinity;
            for (let i = 0; i < seq.length; i++) {
                const without = seq.slice(0, i).concat(seq.slice(i + 1));
                const saved = base - cost(without);
                const lenM = tasks[seq[i].t].opts[seq[i].o].steps.reduce((a, st) => a + st.len, 0);
                const ratio = saved / Math.max(1, lenM);
                if (ratio > bestRatio) {
                    bestRatio = ratio;
                    bestI = i;
                }
            }
            // どれを外しても計算できない(つながらない)ときは最後のものを外す
            if (bestI < 0)
                bestI = seq.length - 1;
            dropped.push({ task: seq[bestI].t, reason: 'time' });
            seq.splice(bestI, 1);
        };
        /** removeWorst(approx) と同じ選び方を、外したときの差だけで求める(区間が多いときに速い) */
        const removeWorstApprox = () => {
            const P = prefixOf(seq);
            if (!Number.isFinite(P.total))
                return removeWorst(approx);
            const n = seq.length;
            let bestI = -1;
            let bestRatio = -Infinity;
            for (let i = 0; i < n; i++) {
                const it = seq[i];
                const before = i === 0 ? startKey : exOf(seq[i - 1]);
                let saved = tasks[it.t].observeSec + P.conn[i] + secOf(it);
                if (i + 1 < n)
                    saved += P.conn[i + 1] - L2(before, entOf(seq[i + 1]));
                else
                    saved += P.total - P.pre[n] - endLink(before);
                const lenM = tasks[it.t].opts[it.o].steps.reduce((a, st) => a + st.len, 0);
                const ratio = saved / Math.max(1, lenM);
                // 同じ値(計算の誤差だけの差)なら前のものを選ぶ
                if (ratio > bestRatio + 1e-9) {
                    bestRatio = ratio;
                    bestI = i;
                }
            }
            if (bestI < 0)
                bestI = n - 1;
            dropped.push({ task: seq[bestI].t, reason: 'time' });
            seq.splice(bestI, 1);
        };
        let guard = 0;
        while (seq.length > 0 && approx(seq) > budgetSec && guard++ < 2000)
            removeWorstApprox();
        if (!skipImprove && dropped.some((d) => d.reason === 'time'))
            improve();
        // 実際の経路(通過で調査できた分の観察時間を含む)で時間内か確かめ、超えていればさらに外す
        let guard2 = 0;
        while (seq.length > 0 && expand(seq).total > budgetSec && guard2++ < 500)
            removeWorst((s) => expand(s).total);
    }
    const res = expand(seq);
    // 実際に通過で調査できたタスクは dropped から外す
    const keepDropped = dropped.filter((d) => !res.doneT.has(d.task));
    return { steps: res.steps, dropped: keepDropped, travelSec: res.travelSec, observeSec: res.obsSec };
}
/**
 * 「通りごとに一本道」の道順を、今の計画と同じ形(TourResult)にする。
 *  - 歩いて入り直すまとまり(停車点から歩いて戻る)は、道順が停車点を通るところに差し込む(通らなければ寄り道する)。
 *  - 使える時間を超えるときは、時間内に収まる所までで切り(終わりの地点があれば、そこへ戻る道を足す)、残りは「時間」で外す。
 * tasks の並びは planRoute と同じ(車で回る区間 → 歩きのまとまり)。
 */
function streetCandidate(g, adj, tasks, start, end, budgetSec, speed, walkSpeed, turn, obsOf) {
    const vIdx = [];
    const wIdx = [];
    tasks.forEach((t, i) => (t.kind === 'edge' ? vIdx : wIdx).push(i));
    // 両向きに通れる道で一本道の道順を作り、一方通行の道はあとで近い所に差し込む
    const twoWay = vIdx.filter((i) => tasks[i].opts.length === 2);
    const reqEdges = twoWay.map((i) => tasks[i].edges[0]);
    const st = streetTour(g, adj, reqEdges, start, end, turn);
    if (!st)
        return null;
    const seq = st.seq;
    // 一方通行の道と、両向きの道だけではつながらなかった道は、寄り道として差し込む
    const skippedSet = new Set(st.skipped);
    const oneWay = vIdx.filter((i) => tasks[i].opts.length === 1 || skippedSet.has(tasks[i].edges[0]));
    const reqSet = new Set(vIdx.map((i) => tasks[i].edges[0]));
    const endOf = (st) => (st.dir === 1 ? g.edges[st.edge].b : g.edges[st.edge].a);
    const toSteps = (list, served) => list.map((a) => {
        const isSvc = served != null && reqSet.has(a.edge) && !served.has(a.edge);
        if (isSvc)
            served.add(a.edge);
        return { edge: a.edge, dir: a.dir, len: g.edges[a.edge].len, kind: isSvc ? 'service' : 'connect', via: 'vehicle' };
    });
    let blocks = toSteps(seq, new Set()).map((st) => ({ steps: [st], walkTask: -1 }));
    const unreachable = new Set();
    // 逆向きの道(どこからその地点へ行けるかを測る)
    const radj = g.nodes.map(() => []);
    for (const arcs of adj)
        for (const a of arcs) {
            const e = g.edges[a.edge];
            radj[a.to].push({ edge: a.edge, to: a.dir === 1 ? e.a : e.b, dir: a.dir === 1 ? -1 : 1 });
        }
    const lastNode = () => (blocks.length > 0 ? endOf(blocks[blocks.length - 1].steps[blocks[blocks.length - 1].steps.length - 1]) : start);
    // 一方通行の道: 寄り道(そこまで行って、通って、戻る)がいちばん短い所に差し込む。終わりが自由なら、最後に足す(戻らない)のもくらべる
    for (const oi of oneWay) {
        let bestI = -1;
        let bestN = -1;
        let bestNoBack = false;
        let bc = Infinity;
        let op = tasks[oi].opts[0];
        let fromV = dijkstra(g, adj, op.to);
        for (const cand of tasks[oi].opts) {
            const toU = dijkstra(g, radj, cand.from).dist;
            const fv = cand === op ? fromV : dijkstra(g, adj, cand.to);
            const tryAt = (i, n, noBack) => {
                const c = toU[n] + (noBack ? 0 : fv.dist[n]);
                if (c < bc - 1e-6) {
                    bc = c;
                    bestI = i;
                    bestN = n;
                    bestNoBack = noBack;
                    op = cand;
                    fromV = fv;
                }
            };
            tryAt(0, start, false);
            blocks.forEach((bl, i) => tryAt(i + 1, endOf(bl.steps[bl.steps.length - 1]), false));
            if (end == null)
                tryAt(blocks.length, lastNode(), true);
        }
        if (bestI < 0 || !Number.isFinite(bc)) {
            unreachable.add(oi);
            continue;
        }
        const there = bestN === op.from ? [] : pathOf(dijkstra(g, adj, bestN, op.from), bestN, op.from);
        const back = bestNoBack || bestN === op.to ? [] : pathOf(fromV, op.to, bestN);
        blocks.splice(bestI, 0, { steps: [...toSteps(there, null), ...op.steps, ...toSteps(back, null)], walkTask: -1 });
    }
    // 歩きのまとまりを差し込む(停車点へ行って戻る距離の合計がいちばん短い所。道順が停車点を通れば寄り道なし)
    for (const wi of wIdx) {
        const park = tasks[wi].opts[0].from;
        const walkSteps = tasks[wi].opts[0].steps;
        const fromPark = dijkstra(g, adj, park);
        const toPark = dijkstra(g, radj, park).dist;
        let bestI = -1;
        let bestN = start;
        let bd = Infinity;
        const tryAt = (i, n) => {
            const c = n === park ? 0 : toPark[n] + fromPark.dist[n];
            if (c < bd - 1e-6) {
                bd = c;
                bestI = i;
                bestN = n;
            }
        };
        tryAt(0, start);
        blocks.forEach((bl, i) => {
            if (bl.walkTask < 0)
                tryAt(i + 1, endOf(bl.steps[bl.steps.length - 1]));
        });
        if (bestI < 0 || !Number.isFinite(bd)) {
            unreachable.add(wi);
            continue;
        }
        const there = bestN === park ? [] : pathOf(dijkstra(g, adj, bestN, park), bestN, park);
        const back = bestN === park ? [] : pathOf(fromPark, park, bestN);
        blocks.splice(bestI, 0, { steps: [...toSteps(there, null), ...walkSteps, ...toSteps(back, null)], walkTask: wi });
    }
    /** 自転車で最初に通る所を調査として数える(差し込んだ寄り道の途中で通った道も同じ規則) */
    const relabel = (bs) => {
        const served = new Set();
        return bs.map((bl) => ({
            ...bl,
            steps: bl.steps.map((x) => {
                if (x.via !== 'vehicle')
                    return x;
                const isSvc = reqSet.has(x.edge) && !served.has(x.edge);
                if (isSvc)
                    served.add(x.edge);
                return { ...x, kind: isSvc ? 'service' : 'connect' };
            })
        }));
    };
    blocks = relabel(blocks);
    const flat = (bs) => bs.flatMap((bl) => bl.steps);
    const timeOf = (bs) => {
        const steps = flat(bs);
        let sec = 0;
        let obs = 0;
        for (const st of steps) {
            sec += st.len / (st.via === 'walk' ? walkSpeed : speed);
            if (st.kind === 'service' && st.via === 'vehicle')
                obs += obsOf(st.edge);
        }
        for (const bl of bs)
            if (bl.walkTask >= 0)
                obs += tasks[bl.walkTask].observeSec;
        return { sec: sec + summarizeTurns(g, steps, turn).sec, obs };
    };
    let t = timeOf(blocks);
    if (budgetSec != null && t.sec + t.obs > budgetSec) {
        const full = blocks;
        // 切る位置 k で道順を作る(終わりの地点へ戻る道を足し、調査として数える所を付け直す)
        const build = (k) => {
            const bs = full.slice(0, k).map((bl) => ({ ...bl }));
            if (end != null) {
                const at = k > 0 ? endOf(bs[k - 1].steps[bs[k - 1].steps.length - 1]) : start;
                if (at !== end)
                    bs.push({ steps: toSteps(pathOf(dijkstra(g, adj, at, end), at, end), null), walkTask: -1 });
            }
            return relabel(bs);
        };
        const fits = (bs) => {
            const x = timeOf(bs);
            return x.sec + x.obs <= budgetSec;
        };
        // 速い見積もり(戻りは直線の道のりの2割増し)で目安の位置を出し、実際の時間で前後にずらして決める
        const back = end != null ? dijkstra(g, radj, end).dist : null;
        let acc = 0;
        let cut = 0;
        let prev = null;
        for (let i = 0; i < full.length; i++) {
            const bl = full[i];
            let add = bl.walkTask >= 0 ? tasks[bl.walkTask].observeSec : 0;
            for (const st of bl.steps) {
                add += st.len / (st.via === 'walk' ? walkSpeed : speed);
                if (st.kind === 'service' && st.via === 'vehicle')
                    add += obsOf(st.edge);
                if (prev && prev.via === 'vehicle' && st.via === 'vehicle')
                    add += turnBetweenSteps(g, prev, st, turn);
                prev = st;
            }
            const at = endOf(bl.steps[bl.steps.length - 1]);
            const ret = back ? (back[at] / speed) * 1.2 : 0;
            if (acc + add + ret > budgetSec)
                break;
            acc += add;
            cut = i + 1;
        }
        let cur = build(cut);
        if (fits(cur)) {
            for (let tries = 0; tries < 300 && cut < full.length; tries++) {
                const nx = build(cut + 1);
                if (!fits(nx))
                    break;
                cut++;
                cur = nx;
            }
        }
        else {
            while (cut > 0 && !fits(cur)) {
                cut--;
                cur = build(cut);
            }
            if (!fits(cur))
                return null;
        }
        blocks = cur;
        t = timeOf(blocks);
    }
    const steps = flat(blocks);
    const servedEdges = new Set(steps.filter((st) => st.kind === 'service' && st.via === 'vehicle').map((st) => st.edge));
    const walkDone = new Set(blocks.filter((bl) => bl.walkTask >= 0).map((bl) => bl.walkTask));
    const dropped = [];
    for (const i of vIdx)
        if (!servedEdges.has(tasks[i].edges[0]))
            dropped.push({ task: i, reason: unreachable.has(i) ? 'unreachable' : 'time' });
    for (const i of wIdx)
        if (!walkDone.has(i))
            dropped.push({ task: i, reason: unreachable.has(i) ? 'unreachable' : 'time' });
    return { steps, dropped, travelSec: t.sec, observeSec: t.obs };
}
function turnBetweenSteps(g, p, q, c) {
    const pe = g.edges[p.edge];
    const qe = g.edges[q.edge];
    return classifyTurn(turnDeg(headingIn(pe, p.dir), headingOut(qe, q.dir)), p.edge === q.edge, c).sec;
}
export function nearestNode(g, p) {
    let best = 0;
    let bd = Infinity;
    for (const n of g.nodes) {
        const d = dist(n, p);
        if (d < bd) {
            bd = d;
            best = n.idx;
        }
    }
    return best;
}
export function planRoute(g, required, opt) {
    const o = { ...DEFAULTS, ...opt };
    const vSpeed = opt.vehicleSpeed ?? PROFILE_SPEED[opt.profile];
    const wSpeed = opt.walkSpeed ?? PROFILE_SPEED.walk;
    const veh = buildAdj(g, opt.profile, opt.statusOf);
    const wk = buildAdj(g, 'walk', opt.statusOf);
    const needsConfirm = [];
    const leftover = [];
    const obsOf = (edge) => observeSecOf(g.edges[edge].len, o);
    const vTasks = [];
    const walkEdges = [];
    let reqs = [...new Set(required)];
    if (reqs.length > o.maxTasks) {
        const sp = dijkstra(g, wk.adj, opt.startNode);
        reqs.sort((a, b) => Math.min(sp.dist[g.edges[a].a], sp.dist[g.edges[a].b]) - Math.min(sp.dist[g.edges[b].a], sp.dist[g.edges[b].b]));
        for (const e of reqs.slice(o.maxTasks))
            leftover.push({ edge: e, reason: 'capped' });
        reqs = reqs.slice(0, o.maxTasks);
    }
    for (const ei of reqs) {
        const e = g.edges[ei];
        const st = opt.statusOf?.(ei);
        if (st === 'out_of_scope')
            continue;
        const va = veh.acc[ei];
        const wa = wk.acc[ei];
        const sec = e.len / vSpeed;
        const nd = opt.needDirs?.(ei) ?? null;
        const mk = (dir) => ({
            from: dir === 1 ? e.a : e.b,
            to: dir === 1 ? e.b : e.a,
            sec,
            steps: [{ edge: ei, dir, len: e.len, kind: 'service', via: 'vehicle' }]
        });
        const canDir = (dir) => (dir === 1 ? va.fwd === 'yes' : va.bwd === 'yes' && e.a !== e.b);
        if (nd && nd.length > 0) {
            // 必要な向きごとに別の通過として扱う(例: 左側だけ見る設定で両側が未確認なら、行きと帰りの2回)
            let any = false;
            for (const dir of nd) {
                if (canDir(dir)) {
                    vTasks.push({ kind: 'edge', edges: [ei], opts: [mk(dir)], observeSec: observeSecOf(e.len, o) });
                    any = true;
                }
                else
                    leftover.push({ edge: ei, reason: 'no_access' });
            }
            if (any || va.fwd === 'no' || va.bwd === 'no')
                continue;
        }
        const opts = [];
        if (!nd) {
            if (canDir(1))
                opts.push(mk(1));
            if (canDir(-1))
                opts.push(mk(-1));
        }
        if (opts.length > 0) {
            vTasks.push({ kind: 'edge', edges: [ei], opts, observeSec: observeSecOf(e.len, o) });
            continue;
        }
        const vehUnknown = va.fwd === 'unknown' || va.bwd === 'unknown';
        const walkOk = wa.fwd === 'yes' || wa.bwd === 'yes';
        if (st === 'blocked' || st === 'no_entry') {
            leftover.push({ edge: ei, reason: 'no_access' });
        }
        else if (walkOk && opt.allowWalkIn)
            walkEdges.push(ei);
        else if (vehUnknown || wa.fwd === 'unknown' || wa.bwd === 'unknown')
            needsConfirm.push({ edge: ei, reasons: [...new Set([...va.reasons, ...wa.reasons])] });
        else
            leftover.push({ edge: ei, reason: 'no_access' });
    }
    // 徒歩で入り直す区間: つながったまとまりごとに「停車点から歩いて戻る」ひとまとまりのタスクにする
    const walkTasks = [];
    const vehicleReach = dijkstra(g, veh.adj, opt.startNode);
    if (walkEdges.length > 0) {
        const nodeToEdges = new Map();
        for (const ei of walkEdges)
            for (const n of [g.edges[ei].a, g.edges[ei].b])
                nodeToEdges.set(n, [...(nodeToEdges.get(n) ?? []), ei]);
        const seen = new Set();
        for (const ei of walkEdges) {
            if (seen.has(ei))
                continue;
            const comp = [];
            const stack = [ei];
            seen.add(ei);
            while (stack.length) {
                const x = stack.pop();
                comp.push(x);
                for (const n of [g.edges[x].a, g.edges[x].b])
                    for (const y of nodeToEdges.get(n) ?? [])
                        if (!seen.has(y)) {
                            seen.add(y);
                            stack.push(y);
                        }
            }
            // 停車点: 車で行ける最寄りのノード(徒歩距離が最短)
            const compNodes = new Set();
            for (const x of comp) {
                compNodes.add(g.edges[x].a);
                compNodes.add(g.edges[x].b);
            }
            let park = -1;
            let bestW = Infinity;
            for (const cn of compNodes) {
                const sp = dijkstra(g, wk.adj, cn);
                for (const n of g.nodes) {
                    if (!Number.isFinite(vehicleReach.dist[n.idx]))
                        continue;
                    if (sp.dist[n.idx] < bestW) {
                        bestW = sp.dist[n.idx];
                        park = n.idx;
                    }
                }
            }
            if (park < 0 || !Number.isFinite(bestW)) {
                for (const x of comp)
                    leftover.push({ edge: x, reason: 'unreachable' });
                continue;
            }
            const inner = comp.map((x) => {
                const e = g.edges[x];
                const secs = e.len / wSpeed;
                const opts = [];
                if (wk.acc[x].fwd === 'yes')
                    opts.push({ from: e.a, to: e.b, sec: secs, steps: [{ edge: x, dir: 1, len: e.len, kind: 'service', via: 'walk' }] });
                if (wk.acc[x].bwd === 'yes' && e.a !== e.b)
                    opts.push({ from: e.b, to: e.a, sec: secs, steps: [{ edge: x, dir: -1, len: e.len, kind: 'service', via: 'walk' }] });
                return { kind: 'edge', edges: [x], opts, observeSec: observeSecOf(e.len, o) };
            });
            const tour = routeTour(g, wk.adj, 'walk', wSpeed, inner, park, park, null, o.lookahead, !!opt.skipImprove, wSpeed, obsOf);
            if (tour.steps.length === 0)
                continue;
            const servedEdges = new Set(tour.steps.filter((s) => s.kind === 'service').map((s) => s.edge));
            for (const x of comp)
                if (!servedEdges.has(x))
                    leftover.push({ edge: x, reason: 'unreachable' });
            const walkLen = tour.steps.reduce((a, s) => a + s.len, 0);
            walkTasks.push({
                kind: 'walk',
                edges: [...servedEdges],
                opts: [{ from: park, to: park, steps: tour.steps, sec: walkLen / wSpeed }],
                observeSec: [...servedEdges].reduce((a, x) => a + observeSecOf(g.edges[x].len, o), 0)
            });
        }
    }
    const tasks = [...vTasks, ...walkTasks];
    const turn = opt.turnCost ?? null;
    let tour = routeTour(g, veh.adj, 'vehicle', vSpeed, tasks, opt.startNode, opt.endNode, opt.budgetSec, o.lookahead, !!opt.skipImprove, wSpeed, obsOf, turn);
    let method = 'heuristic';
    // 自転車の直進ベースでは「通りごとに一本道」の道順も作り、時間が短い(または多く回れる)ほうを使う
    // (「左だけ見る」などで同じ道を2回通る必要があるときは、今までの計画だけを使う)
    const perEdge = new Set(vTasks.map((t) => t.edges[0]));
    if (turn && !opt.skipImprove && perEdge.size === vTasks.length && vTasks.some((t) => t.opts.length === 2)) {
        const alt = streetCandidate(g, veh.adj, tasks, opt.startNode, opt.endNode, opt.budgetSec, vSpeed, wSpeed, turn, obsOf);
        if (alt) {
            const score = (r) => {
                const served = new Set(r.steps.filter((st) => st.kind === 'service').map((st) => st.edge));
                let len = 0;
                for (const e of served)
                    len += g.edges[e].len;
                return { len, total: r.travelSec + r.observeSec };
            };
            const better = (b, a) => {
                const sa = score(a);
                const sb = score(b);
                if (opt.budgetSec != null && sb.total > opt.budgetSec + 1)
                    return false;
                if (sb.len > sa.len + 1)
                    return true;
                if (sb.len < sa.len - 1)
                    return false;
                if (sb.total < sa.total - 1)
                    return true;
                if (sb.total > sa.total + 1)
                    return false;
                // ほぼ同じなら、Uターン・曲がる回数が少ないほう(一本道で走れるほう)
                const ta = summarizeTurns(g, a.steps, turn);
                const tb = summarizeTurns(g, b.steps, turn);
                return tb.uturns < ta.uturns || (tb.uturns === ta.uturns && tb.turns < ta.turns);
            };
            // 一方通行・歩きの道が多いときなど: 一本道の道順を出発点にして、区間の入れ替えで縮めたものもくらべる
            const taskOfEdge = new Map();
            tasks.forEach((t, i) => {
                for (const e of t.edges)
                    taskOfEdge.set(e, i);
            });
            const seed = [];
            const seen = new Set();
            for (const st of alt.steps) {
                if (st.kind !== 'service')
                    continue;
                const ti = taskOfEdge.get(st.edge);
                if (ti == null || seen.has(ti))
                    continue;
                seen.add(ti);
                const t = tasks[ti];
                const oi = t.kind === 'walk' ? 0 : Math.max(0, t.opts.findIndex((op) => op.steps[0].dir === st.dir));
                seed.push({ t: ti, o: oi });
            }
            const seeded = tasks.length <= 400 ? routeTour(g, veh.adj, 'vehicle', vSpeed, tasks, opt.startNode, opt.endNode, opt.budgetSec, o.lookahead, false, wSpeed, obsOf, turn, seed) : null;
            for (const cand of seeded ? [alt, seeded] : [alt]) {
                if (better(cand, tour)) {
                    tour = cand;
                    method = 'streets';
                }
            }
        }
    }
    for (const d of tour.dropped)
        for (const x of tasks[d.task].edges)
            leftover.push({ edge: x, reason: d.reason });
    // 集計
    const svcKeys = new Set();
    const svcEdges = new Set();
    let serviceLen = 0;
    let connectLen = 0;
    let walkLen = 0;
    let travelSec = 0;
    for (const s of tour.steps) {
        const sp = s.via === 'walk' ? wSpeed : vSpeed;
        travelSec += s.len / sp;
        if (s.via === 'walk')
            walkLen += s.len;
        if (s.kind === 'service') {
            serviceLen += s.len;
            svcKeys.add(`${s.edge}:${s.dir}`);
            svcEdges.add(s.edge);
        }
        else
            connectLen += s.len;
    }
    const turns = turn ? summarizeTurns(g, tour.steps, turn) : null;
    if (turns)
        travelSec += turns.sec;
    const observeSec = tour.observeSec;
    const stillLeft = leftover.filter((l) => !svcEdges.has(l.edge));
    return {
        steps: tour.steps,
        serviceLenM: serviceLen,
        connectLenM: connectLen,
        walkLenM: walkLen,
        estTravelSec: travelSec,
        turns,
        estObserveSec: observeSec,
        estTotalSec: travelSec + observeSec,
        scheduled: [...svcEdges],
        leftover: stillLeft,
        needsConfirm,
        method,
        note: `推奨ルート(ヒューリスティック計算)。最短・最適であることは証明していません。所要時間は移動${turn ? '(曲がり・右折の時間を含む)' : ''}と観察の目安で、撮影・登録の時間は実績で調整してください。`
    };
}
export function clusterRequired(g, required, linkM = 40) {
    const reqSet = new Set(required);
    const parent = new Map();
    const find = (x) => {
        let r = x;
        while (parent.get(r) !== r)
            r = parent.get(r);
        let c = x;
        while (parent.get(c) !== r) {
            const nx = parent.get(c);
            parent.set(c, r);
            c = nx;
        }
        return r;
    };
    const union = (a, b) => {
        const ra = find(a);
        const rb = find(b);
        if (ra !== rb)
            parent.set(ra, rb);
    };
    for (const e of reqSet)
        parent.set(e, e);
    const byNode = new Map();
    for (const e of reqSet)
        for (const n of [g.edges[e].a, g.edges[e].b])
            byNode.set(n, [...(byNode.get(n) ?? []), e]);
    for (const list of byNode.values())
        for (let i = 1; i < list.length; i++)
            union(list[0], list[i]);
    // 近い端点同士もまとめる(間に1本だけ既に確認済みの道がある場合など)
    const ends = [...byNode.keys()];
    for (let i = 0; i < ends.length; i++) {
        for (let j = i + 1; j < ends.length; j++) {
            const a = g.nodes[ends[i]];
            const b = g.nodes[ends[j]];
            if (Math.abs(a.x - b.x) <= linkM && Math.abs(a.y - b.y) <= linkM && dist(a, b) <= linkM)
                union(byNode.get(ends[i])[0], byNode.get(ends[j])[0]);
        }
    }
    const groups = new Map();
    for (const e of reqSet)
        groups.set(find(e), [...(groups.get(find(e)) ?? []), e]);
    return [...groups.values()];
}
export function suggestClusters(g, required, opt) {
    const { adj } = buildAdj(g, opt.profile, opt.statusOf);
    const sp = dijkstra(g, adj, opt.startNode);
    const speed = opt.vehicleSpeed ?? PROFILE_SPEED[opt.profile];
    const out = [];
    for (const edges of clusterRequired(g, required)) {
        let len = 0;
        let cx = 0;
        let cy = 0;
        let near = Infinity;
        for (const ei of edges) {
            const e = g.edges[ei];
            len += e.len;
            cx += (g.nodes[e.a].x + g.nodes[e.b].x) / 2;
            cy += (g.nodes[e.a].y + g.nodes[e.b].y) / 2;
            near = Math.min(near, sp.dist[e.a], sp.dist[e.b]);
        }
        const obs = edges.reduce((a, ei) => a + observeSecOf(g.edges[ei].len, { ...DEFAULTS }), 0);
        out.push({
            edges,
            lenM: len,
            center: { x: cx / edges.length, y: cy / edges.length },
            approachSec: near / speed,
            estSec: near / speed + (len * 1.15) / speed + obs
        });
    }
    // 近くて、まとまった長さがあるものを上に(長さ÷所要時間が大きい順)
    out.sort((a, b) => b.lenM / Math.max(1, b.estSec) - a.lenM / Math.max(1, a.estSec));
    return out;
}
