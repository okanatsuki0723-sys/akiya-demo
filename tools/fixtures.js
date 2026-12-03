// 試験用の合成街区(Overpass形式のJSON)。実在の道路ではない。
// 含むもの: 格子状の道 / 袋小路2本 / 12m間隔の並行路 / 立体交差(橋・ノード非共有) / 一方通行 / 私道っぽい支線 / 歩行者専用道
import { Projection } from '../core/geo.js';
export const ORIGIN = { lat: 34.6937, lon: 135.5023 };
export const SPACING = 70;
export const GRID_N = 6;
export function makeNeighborhood() {
    const proj = new Projection(ORIGIN.lat, ORIGIN.lon);
    const ids = new Map();
    let nextId = 1000;
    const nodeId = (x, y) => {
        const k = `${Math.round(x * 10)},${Math.round(y * 10)}`;
        let v = ids.get(k);
        if (v == null) {
            v = nextId++;
            ids.set(k, v);
        }
        return v;
    };
    const elements = [];
    const way = (id, pts, tags, shareNodes = true) => {
        const nodes = pts.map(([x, y]) => (shareNodes ? nodeId(x, y) : nextId++));
        const geometry = pts.map(([x, y]) => {
            const ll = proj.toLL({ x, y });
            return { lat: ll.lat, lon: ll.lon };
        });
        elements.push({ type: 'way', id, nodes, geometry, tags });
    };
    // 格子
    for (let j = 0; j < GRID_N; j++) {
        const pts = [];
        for (let i = 0; i < GRID_N; i++)
            pts.push([i * SPACING, j * SPACING]);
        way(100 + j, pts, { highway: 'residential', name: `横道${j}`, ...(j === 3 ? { oneway: 'yes' } : {}) });
    }
    for (let i = 0; i < GRID_N; i++) {
        const pts = [];
        for (let j = 0; j < GRID_N; j++)
            pts.push([i * SPACING, j * SPACING]);
        way(200 + i, pts, { highway: 'residential', name: `縦道${i}` });
    }
    // 袋小路A(北端、途中で曲がる) / 袋小路B(南側)
    way(300, [[350, 350], [350, 380], [340, 410]], { highway: 'residential', name: '袋小路A' });
    way(301, [[140, 0], [140, -55]], { highway: 'service', name: '袋小路B' });
    // 12m間隔の並行路(別々に入口がある)
    way(310, [[0, 0], [0, -120]], { highway: 'residential', name: '接続路1' });
    way(311, [[0, -120], [300, -120]], { highway: 'residential', name: '並行路1' });
    way(312, [[350, 0], [350, -132]], { highway: 'residential', name: '接続路2' });
    way(313, [[350, -132], [0, -132]], { highway: 'residential', name: '並行路2' });
    // 立体交差: 縦道と同じ座標を通るが、ノードを共有しない(つながっていない)
    way(400, [[-30, 105], [380, 105]], { highway: 'secondary', bridge: 'yes', layer: '1', name: '高架橋' }, false);
    // 私道っぽい支線(通行可否は要確認)
    way(500, [[0, 350], [-60, 350]], { highway: 'service', service: 'driveway', access: 'private', name: '私道' });
    // 歩行者専用の近道(車では入れない。徒歩で入り直す区間の試験用)
    way(600, [[70, 280], [140, 350]], { highway: 'footway', name: '歩行者道' });
    return { elements };
}
/** 格子の交差点(i,j)の平面座標 */
export function gridXY(i, j) {
    return { x: i * SPACING, y: j * SPACING };
}
