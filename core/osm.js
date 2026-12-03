// OpenStreetMap(Overpass API)の道路データ取込。
// OSMデータは ODbL。画面には「© OpenStreetMap contributors」を表示すること(docs参照)。
// 公開Overpassサーバーは利用制限があるため、1回の範囲指定取込を保存して再利用する(毎回取得しない)。
import { Projection } from './geo.js';
import { buildGraph } from './roadgraph.js';
const HIGHWAYS = 'trunk|trunk_link|primary|primary_link|secondary|secondary_link|tertiary|tertiary_link|unclassified|residential|living_street|service|road|track|path|footway|pedestrian|cycleway|steps|bridleway';
export function buildOverpassQuery(b) {
    return `[out:json][timeout:60];\n(way["highway"~"^(${HIGHWAYS})$"](${b.south},${b.west},${b.north},${b.east}););\nout geom;`;
}
export function waysFromOverpass(json) {
    const ways = [];
    for (const el of json.elements ?? []) {
        if (el.type !== 'way' || !el.nodes || !el.geometry || el.nodes.length !== el.geometry.length)
            continue;
        const hw = el.tags?.['highway'];
        if (!hw || hw === 'construction' || hw === 'proposed' || hw === 'motorway' || hw === 'motorway_link')
            continue;
        ways.push({ id: el.id, nodeIds: el.nodes, coords: el.geometry.map((g) => ({ lat: g.lat, lon: g.lon })), tags: el.tags ?? {} });
    }
    return ways;
}
export function graphFromOverpass(json, origin) {
    const ways = waysFromOverpass(json);
    let lat0 = origin?.lat;
    let lon0 = origin?.lon;
    if (lat0 == null || lon0 == null) {
        let sLat = 0;
        let sLon = 0;
        let n = 0;
        for (const w of ways)
            for (const c of w.coords) {
                sLat += c.lat;
                sLon += c.lon;
                n++;
            }
        lat0 = n ? sLat / n : 34.69;
        lon0 = n ? sLon / n : 135.5;
    }
    return buildGraph(ways, new Projection(lat0, lon0));
}
export const OSM_ATTRIBUTION = '© OpenStreetMap contributors (ODbL)';
