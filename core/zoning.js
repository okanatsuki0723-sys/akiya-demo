// 不動産情報ライブラリ(国交省)の API の応答(GeoJSON)から、案件の位置の用途地域・建蔽率・容積率・防火地域と、
// 近くの地価公示・地価調査を取り出す。通信はしない(応答の文字列を受け取って読むだけ)。
// 出典の表示が利用条件:CREDIT を画面に出す。
import { haversine } from './geo.js';
import { tileAt } from './tiles.js';
export const CREDIT = 'このサービスは、国土交通省の不動産情報ライブラリのAPI機能を使用していますが、提供情報の最新性、正確性、完全性等が保証されたものではありません';
export function parseFeatures(body) {
    let j;
    try {
        j = JSON.parse(body);
    }
    catch {
        throw new SyntaxError('応答が JSON ではありません');
    }
    const f = j.features;
    if (!Array.isArray(f))
        throw new SyntaxError('応答に features がありません');
    return f;
}
/** 点が輪(外周)の中にあるか(経度=x、緯度=y の偶奇判定) */
function inRing(lon, lat, ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i];
        const [xj, yj] = ring[j];
        if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi)
            inside = !inside;
    }
    return inside;
}
/** 点が Polygon / MultiPolygon の中にあるか(穴は除く) */
export function inGeometry(ll, g) {
    if (!g || !Array.isArray(g.coordinates))
        return false;
    const polys = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
    for (const rings of polys) {
        if (!rings.length || !inRing(ll.lon, ll.lat, rings[0]))
            continue;
        if (rings.slice(1).some((hole) => inRing(ll.lon, ll.lat, hole)))
            continue;
        return true;
    }
    return false;
}
/** "60%" や "80(%)" → 60 */
export function pct(s) {
    if (typeof s !== 'string')
        return null;
    const m = s.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).match(/(\d+(?:\.\d+)?)/);
    return m ? Number(m[1]) : null;
}
/** 用途地域(XKT002)の応答から、点を含む区域。無ければ null */
export function zoningAt(body, ll) {
    for (const f of parseFeatures(body)) {
        if (!inGeometry(ll, f.geometry))
            continue;
        const p = f.properties ?? {};
        return { useArea: String(p['use_area_ja'] ?? '不明'), bcrPct: pct(p['u_building_coverage_ratio_ja']), farPct: pct(p['u_floor_area_ratio_ja']) };
    }
    return null;
}
/** 防火・準防火地域(XKT014)の応答から、点を含む区域の名前。無ければ null */
export function fireZoneAt(body, ll) {
    for (const f of parseFeatures(body)) {
        if (inGeometry(ll, f.geometry))
            return String(f.properties?.['fire_prevention_ja'] ?? '防火・準防火地域');
    }
    return null;
}
/** "3,100,000(円/㎡)" → 3100000 */
export function yenPerSqm(s) {
    if (typeof s !== 'string')
        return null;
    const m = s.replace(/[,，]/g, '').match(/(\d+)/);
    return m ? Number(m[1]) : null;
}
/** 地価公示・地価調査(XPT002)の応答(複数タイル分)から、近い順に n 地点 */
export function nearestLandPrices(bodies, ll, n = 3) {
    const seen = new Set();
    const out = [];
    for (const b of bodies) {
        for (const f of parseFeatures(b)) {
            const g = f.geometry;
            if (!g || g.type !== 'Point' || !Array.isArray(g.coordinates))
                continue;
            const [lon, lat] = g.coordinates;
            if (!Number.isFinite(lon) || !Number.isFinite(lat))
                continue;
            const p = f.properties ?? {};
            const id = String(p['point_id'] ?? `${lon},${lat}`) + '|' + String(p['land_price_type'] ?? '');
            if (seen.has(id))
                continue;
            seen.add(id);
            const yen = yenPerSqm(p['u_current_years_price_ja']);
            if (yen == null)
                continue;
            const ch = Number(p['year_on_year_change_rate']);
            out.push({
                distM: haversine(ll, { lat, lon }),
                yen,
                location: String(p['location'] ?? p['location_number_ja'] ?? ''),
                use: String(p['use_category_name_ja'] ?? ''),
                year: String(p['target_year_name_ja'] ?? ''),
                change: p['year_on_year_change_rate'] != null && p['year_on_year_change_rate'] !== '' && Number.isFinite(ch) ? ch : null,
                kind: p['land_price_type'] === 1 ? '地価調査' : p['land_price_type'] === 0 ? '地価公示' : '地価'
            });
        }
    }
    return out.sort((a, b) => a.distM - b.distM).slice(0, n);
}
/**
 * 点のまわりの 2×2 タイル(点に近い側の隣のタイルを含む)。
 * タイルの端に近い案件でも、隣のタイルにある近い地点を取りこぼさないため。
 */
export function tilesAround(ll, z) {
    const t = tileAt(ll, z);
    const n = 2 ** z;
    const fx = ((ll.lon + 180) / 360) * n - t.x;
    const r = (ll.lat * Math.PI) / 180;
    const fy = ((1 - Math.asinh(Math.tan(r)) / Math.PI) / 2) * n - t.y;
    const dx = fx < 0.5 ? -1 : 1;
    const dy = fy < 0.5 ? -1 : 1;
    const out = [];
    for (const [ax, ay] of [[0, 0], [dx, 0], [0, dy], [dx, dy]]) {
        const x = t.x + ax;
        const y = t.y + ay;
        if (x >= 0 && x < n && y >= 0 && y < n)
            out.push({ z, x, y });
    }
    return out;
}
/** 金額の表示:12.3万円/㎡(坪単価も) */
export function fmtYen(yen) {
    const tsubo = yen * 3.305785;
    // 100万円未満は 0.1万円単位(28.5万)、それ以上は 1万円単位
    const man = (v) => (v >= 1000000 ? `${Math.round(v / 10000)}万` : `${(Math.round(v / 1000) / 10).toFixed(1)}万`);
    return `${man(yen)}円/㎡(坪 約${man(tsubo)}円)`;
}
