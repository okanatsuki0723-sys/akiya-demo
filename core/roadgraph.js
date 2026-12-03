// 道路グラフ。交差点(分岐点)で区切った「区間(edge)」が調査の基本単位。
import { Projection, cumulative, dist, projectToPolyline, pointAtLength } from './geo.js';
const CELL = 60;
export class RoadGraph {
    proj;
    nodes;
    edges;
    adj;
    edgeIndexById;
    grid = new Map();
    constructor(proj, nodes, edges) {
        this.proj = proj;
        this.nodes = nodes;
        this.edges = edges;
        this.adj = nodes.map(() => []);
        this.edgeIndexById = new Map();
        for (const e of edges) {
            this.adj[e.a].push({ edge: e.idx, to: e.b, dir: 1 });
            if (e.a !== e.b)
                this.adj[e.b].push({ edge: e.idx, to: e.a, dir: -1 });
            else
                this.adj[e.a].push({ edge: e.idx, to: e.a, dir: -1 });
            this.edgeIndexById.set(e.id, e.idx);
            this.indexEdge(e);
        }
    }
    indexEdge(e) {
        for (let i = 0; i < e.pts.length - 1; i++) {
            const a = e.pts[i];
            const b = e.pts[i + 1];
            const x0 = Math.floor(Math.min(a.x, b.x) / CELL);
            const x1 = Math.floor(Math.max(a.x, b.x) / CELL);
            const y0 = Math.floor(Math.min(a.y, b.y) / CELL);
            const y1 = Math.floor(Math.max(a.y, b.y) / CELL);
            for (let cx = x0; cx <= x1; cx++) {
                for (let cy = y0; cy <= y1; cy++) {
                    const k = `${cx},${cy}`;
                    const arr = this.grid.get(k);
                    if (arr) {
                        if (arr[arr.length - 1] !== e.idx && !arr.includes(e.idx))
                            arr.push(e.idx);
                    }
                    else
                        this.grid.set(k, [e.idx]);
                }
            }
        }
    }
    /** 半径 radius(m) 以内の区間を近い順に最大 max 件 */
    nearest(p, radius, max = 8) {
        const x0 = Math.floor((p.x - radius) / CELL);
        const x1 = Math.floor((p.x + radius) / CELL);
        const y0 = Math.floor((p.y - radius) / CELL);
        const y1 = Math.floor((p.y + radius) / CELL);
        const seen = new Set();
        const hits = [];
        for (let cx = x0; cx <= x1; cx++) {
            for (let cy = y0; cy <= y1; cy++) {
                const arr = this.grid.get(`${cx},${cy}`);
                if (!arr)
                    continue;
                for (const ei of arr) {
                    if (seen.has(ei))
                        continue;
                    seen.add(ei);
                    const e = this.edges[ei];
                    const pr = projectToPolyline(p, e.pts, e.cum);
                    if (pr.d <= radius) {
                        hits.push({ edge: ei, s: pr.s, frac: e.len === 0 ? 0 : pr.s / e.len, d: pr.d, x: pr.x, y: pr.y });
                    }
                }
            }
        }
        hits.sort((a, b) => a.d - b.d);
        return hits.slice(0, max);
    }
    other(edge, node) {
        const e = this.edges[edge];
        return e.a === node ? e.b : e.a;
    }
    edgeById(id) {
        const i = this.edgeIndexById.get(id);
        return i == null ? undefined : this.edges[i];
    }
    pointOnEdge(edge, frac) {
        const e = this.edges[edge];
        return pointAtLength(e.pts, e.cum, frac * e.len);
    }
    totalLength(filter) {
        let t = 0;
        for (const e of this.edges)
            if (!filter || filter(e))
                t += e.len;
        return t;
    }
    bounds() {
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        for (const n of this.nodes) {
            minX = Math.min(minX, n.x);
            maxX = Math.max(maxX, n.x);
            minY = Math.min(minY, n.y);
            maxY = Math.max(maxY, n.y);
        }
        return { minX, minY, maxX, maxY };
    }
}
/** 生のway列から区間グラフを作る。同じ入力から必ず同じ edge.id になる(再取込で確認状態が外れない)。 */
export function buildGraph(ways, proj) {
    // 1. ノード使用回数を数え、分岐点(交差・端点・自己接触)を決める
    const use = new Map();
    for (const w of ways) {
        w.nodeIds.forEach((nid, i) => {
            const k = String(nid);
            let c = use.get(k) ?? 0;
            c += 1;
            if (i === 0 || i === w.nodeIds.length - 1)
                c += 1;
            use.set(k, c);
        });
    }
    const nodes = [];
    const nodeIdx = new Map();
    const getNode = (nid, ll) => {
        const k = String(nid);
        let i = nodeIdx.get(k);
        if (i == null) {
            const p = proj.toXY(ll);
            i = nodes.length;
            nodes.push({ idx: i, osmId: k, x: p.x, y: p.y, ll });
            nodeIdx.set(k, i);
        }
        return i;
    };
    const edges = [];
    const usedIds = new Map();
    for (const w of ways) {
        if (w.nodeIds.length < 2)
            continue;
        let startI = 0;
        for (let i = 1; i < w.nodeIds.length; i++) {
            const isBreak = i === w.nodeIds.length - 1 || (use.get(String(w.nodeIds[i])) ?? 0) >= 2;
            if (!isBreak)
                continue;
            const slice = w.coords.slice(startI, i + 1);
            const a = getNode(w.nodeIds[startI], w.coords[startI]);
            const b = getNode(w.nodeIds[i], w.coords[i]);
            const pts = slice.map((ll) => proj.toXY(ll));
            const cum = cumulative(pts);
            const len = cum[cum.length - 1];
            let id = `${w.id}:${w.nodeIds[startI]}>${w.nodeIds[i]}`;
            const dup = usedIds.get(id) ?? 0;
            usedIds.set(id, dup + 1);
            if (dup > 0)
                id += `#${dup}`;
            if (len > 0.01 || a !== b) {
                edges.push({
                    idx: edges.length,
                    id,
                    a,
                    b,
                    pts,
                    cum,
                    len,
                    highway: w.tags['highway'] ?? '',
                    name: w.tags['name'] ?? w.tags['name:ja'] ?? '',
                    tags: w.tags,
                    aux: false
                });
            }
            startI = i;
        }
    }
    return new RoadGraph(proj, nodes, edges);
}
/** 補助線(地図にない路地・入口メモ)を足した新しいグラフを返す。端点が既存ノードの snap(m) 以内ならそこへ接続する。 */
export function withAuxLines(graph, aux, snap = 8) {
    if (aux.length === 0)
        return graph;
    const nodes = graph.nodes.map((n) => ({ ...n }));
    const edges = graph.edges.map((e) => ({ ...e }));
    const findOrAdd = (ll, key) => {
        const p = graph.proj.toXY(ll);
        let best = -1;
        let bd = snap;
        for (const n of nodes) {
            const d = dist(p, n);
            if (d <= bd) {
                bd = d;
                best = n.idx;
            }
        }
        if (best >= 0)
            return best;
        const idx = nodes.length;
        nodes.push({ idx, osmId: key, x: p.x, y: p.y, ll });
        return idx;
    };
    for (const a of aux) {
        if (a.coords.length < 2)
            continue;
        const pts0 = a.coords.map((c) => graph.proj.toXY(c));
        const na = findOrAdd(a.coords[0], `${a.id}:s`);
        const nb = findOrAdd(a.coords[a.coords.length - 1], `${a.id}:e`);
        const pts = [...pts0];
        pts[0] = { x: nodes[na].x, y: nodes[na].y };
        pts[pts.length - 1] = { x: nodes[nb].x, y: nodes[nb].y };
        const cum = cumulative(pts);
        edges.push({
            idx: edges.length,
            id: `aux:${a.id}`,
            a: na,
            b: nb,
            pts,
            cum,
            len: cum[cum.length - 1],
            highway: 'aux',
            name: a.tags?.['name'] ?? '補助線',
            tags: { highway: 'aux', ...(a.tags ?? {}) },
            aux: true
        });
    }
    return new RoadGraph(graph.proj, nodes, edges);
}
