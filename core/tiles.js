const GSI = 'https://cyberjapandata.gsi.go.jp';
const DISAPORTAL = 'https://disaportaldata.gsi.go.jp';
const gsi = (name, ext) => (t) => `${GSI}/xyz/${name}/${t.z}/${t.x}/${t.y}.${ext}`;
const hz = (name) => (t) => `${DISAPORTAL}/raster/${name}/${t.z}/${t.x}/${t.y}.png`;
/** 背景(1つだけ選ぶ)。最初の画面は衛星(最新の航空写真)。2つ目は地図。 */
export const BASE_LAYERS = [
    { id: 'aerial', short: '衛星', label: '衛星(最新の航空写真)', url: gsi('seamlessphoto', 'jpg'), host: GSI, credit: '航空写真：国土地理院', minZoom: 2, maxZoom: 18 },
    { id: 'std', short: '地図', label: '地図(建物・地名入り)', url: gsi('std', 'png'), host: GSI, credit: '地図：国土地理院', minZoom: 5, maxZoom: 18 }
];
const nendo = (y) => ({
    id: `photo${y}`, short: String(y), label: `${y}年度の写真`, url: gsi(`nendophoto${y}`, 'png'), host: GSI, credit: `空中写真(${y}年度)：国土地理院`, minZoom: 14, maxZoom: 18
});
/** 年度別の写真がある最後の年度(国土地理院の年度別空中写真。年ごとに写っている地域が違う) */
export const NENDO_LAST = 2024;
/**
 * 昔の写真(築年の見比べ用)。古い順。棒の上の丸を左右に動かして年代を変える(右端は最新の衛星)。
 * 写っていない地域・年もある(1928年は大阪市内だけ、1936年は大阪市とその周辺・東京23区)。
 * 1988〜90年の写真(gazo4)は大阪・堺に無いため入れていない(2026-11-29 に確認)。
 */
export const OLD_PHOTOS = [
    { id: 'photo1928', short: '1928', label: '1928年ごろの写真(大阪市内)', url: gsi('ort_1928', 'png'), host: GSI, credit: '空中写真(1928年頃)：国土地理院', minZoom: 13, maxZoom: 18 },
    { id: 'photo1936', short: '1936', label: '1936〜42年ごろの写真', url: gsi('ort_riku10', 'png'), host: GSI, credit: '空中写真(1936〜42年頃)：国土地理院', minZoom: 13, maxZoom: 18 },
    { id: 'photo1945', short: '1945', label: '1945〜50年の写真', url: gsi('ort_USA10', 'png'), host: GSI, credit: '空中写真(1945〜50年・米軍撮影)：国土地理院', minZoom: 15, maxZoom: 17 },
    { id: 'photo1961', short: '1961', label: '1961〜69年の写真', url: gsi('ort_old10', 'png'), host: GSI, credit: '空中写真(1961〜69年)：国土地理院', minZoom: 15, maxZoom: 17 },
    { id: 'photo1974', short: '1974', label: '1974〜78年の写真', url: gsi('gazo1', 'jpg'), host: GSI, credit: '空中写真(1974〜78年)：国土地理院', minZoom: 10, maxZoom: 17 },
    { id: 'photo1979', short: '1979', label: '1979〜83年の写真', url: gsi('gazo2', 'jpg'), host: GSI, credit: '空中写真(1979〜83年)：国土地理院', minZoom: 15, maxZoom: 17 },
    { id: 'photo1984', short: '1984', label: '1984〜86年の写真', url: gsi('gazo3', 'jpg'), host: GSI, credit: '空中写真(1984〜86年)：国土地理院', minZoom: 15, maxZoom: 17 },
    ...Array.from({ length: NENDO_LAST - 2007 + 1 }, (_, i) => nendo(2007 + i))
];
const HZ_CREDIT = 'ハザードマップポータルサイト';
/** 案件の「この場所のハザードを調べる」で、ピンの位置の色を読む画像(地図には重ねない) */
export const OVERLAY_LAYERS = [
    { id: 'flood', short: '洪水', label: '洪水(想定最大)', url: hz('01_flood_l2_shinsuishin_data'), host: DISAPORTAL, credit: `洪水浸水想定：${HZ_CREDIT}`, minZoom: 2, maxZoom: 17 },
    { id: 'tsunami', short: '津波', label: '津波', url: hz('04_tsunami_newlegend_data'), host: DISAPORTAL, credit: `津波浸水想定：${HZ_CREDIT}`, minZoom: 2, maxZoom: 17 },
    { id: 'hightide', short: '高潮', label: '高潮', url: hz('03_hightide_l2_shinsuishin_data'), host: DISAPORTAL, credit: `高潮浸水想定：${HZ_CREDIT}`, minZoom: 2, maxZoom: 17 },
    { id: 'dosha', short: '土砂', label: '土砂災害(急傾斜地)', url: hz('05_kyukeishakeikaikuiki'), host: DISAPORTAL, credit: `土砂災害警戒区域：${HZ_CREDIT}`, minZoom: 2, maxZoom: 17 }
];
/** 背景にできるもの全部(衛星・地図・昔の写真) */
export const ALL_BASES = [...BASE_LAYERS, ...OLD_PHOTOS];
export function findLayer(id) {
    if (!id)
        return null;
    return [...ALL_BASES, ...OVERLAY_LAYERS].find((l) => l.id === id) ?? null;
}
/**
 * 昔の写真の棒の止まる所(古い順。最後は最新の衛星)。
 * avail は、いま見ている場所に写真がある年代の id(調べる前は null で全部)。写真の無い年に止まって白くならないようにする。
 */
export function sliderStops(avail) {
    return [...OLD_PHOTOS.filter((l) => !avail || avail.has(l.id)), BASE_LAYERS[0]];
}
/** その背景が棒のどこか(無ければ、年が一番近い所) */
export function sliderIndexOf(stops, baseId) {
    const i = stops.findIndex((l) => l.id === baseId);
    if (i >= 0)
        return i;
    const y = Number(findLayer(baseId)?.short);
    if (!Number.isFinite(y))
        return stops.length - 1;
    let best = stops.length - 1;
    let bd = Infinity;
    stops.forEach((l, k) => {
        const d = Math.abs((Number(l.short) || 9999) - y);
        if (d < bd) {
            bd = d;
            best = k;
        }
    });
    return best;
}
/**
 * まだ読めていないタイルの代わりに、読み込み済みの粗いタイル(親)の一部を引き伸ばして描くための計算。
 * 拡大・縮小の直後に白く抜けるのを防ぐ。dz 段上の親と、その中での位置(0..1 の割合)を返す。
 */
export function ancestorOf(t, dz) {
    if (!Number.isInteger(dz) || dz < 1 || dz > t.z)
        throw new RangeError(`段の差が不正です: ${dz}`);
    const f = 2 ** dz;
    const parent = { z: t.z - dz, x: Math.floor(t.x / f), y: Math.floor(t.y / f) };
    return { parent, sx: (t.x - parent.x * f) / f, sy: (t.y - parent.y * f) / f, size: 1 / f };
}
/** 画面が画像を読みに行く宛先の一覧(iPhone 側の許可と一致させる) */
export const TILE_HOSTS = [GSI, DISAPORTAL];
/** 最新の航空写真(以前の版との互換のため残す) */
export const AERIAL = BASE_LAYERS[0];
/** 1画面で読む枚数の上限(通信量を抑える) */
export const MAX_TILES = 64;
const D2R = Math.PI / 180;
/** ズーム0で、赤道上の1ピクセルが何メートルか(256px タイル) */
const M_PER_PX_Z0 = 156543.03392804097;
const MAX_LAT = 85.0511287798;
function check(ll) {
    if (!Number.isFinite(ll.lat) || !Number.isFinite(ll.lon) || Math.abs(ll.lat) > 90 || Math.abs(ll.lon) > 180) {
        throw new RangeError(`緯度経度が不正です: ${ll.lat}, ${ll.lon}`);
    }
}
/** 緯度経度 → その点を含むタイルの番号 */
export function tileAt(ll, z) {
    check(ll);
    const n = 2 ** z;
    const lat = Math.max(-MAX_LAT, Math.min(MAX_LAT, ll.lat)) * D2R;
    const fx = ((ll.lon + 180) / 360) * n;
    const fy = ((1 - Math.log(Math.tan(lat) + 1 / Math.cos(lat)) / Math.PI) / 2) * n;
    return { z, x: Math.min(n - 1, Math.max(0, Math.floor(fx))), y: Math.min(n - 1, Math.max(0, Math.floor(fy))) };
}
/** タイルの左上(北西)の角の緯度経度。右下は (x+1, y+1) の左上 */
export function tileCorner(z, x, y) {
    const n = 2 ** z;
    return { lat: Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) / D2R, lon: (x / n) * 360 - 180 };
}
/**
 * 画面の細かさ(1メートルを何ピクセルで描くか)に合うズームを選ぶ。
 * 写真の1ピクセルが画面の1ピクセルくらいになる段を選び、その種類の画像がある範囲に収める。
 */
export function zoomFor(pxPerMeter, lat, layer = AERIAL) {
    if (!Number.isFinite(pxPerMeter) || pxPerMeter <= 0)
        throw new RangeError(`倍率が不正です: ${pxPerMeter}`);
    const z = Math.ceil(Math.log2(M_PER_PX_Z0 * Math.cos(lat * D2R) * pxPerMeter) - 0.3);
    return Math.max(layer.minZoom, Math.min(layer.maxZoom, z));
}
/**
 * 表示範囲(南西・北東の角)を覆うタイルの一覧。枚数が上限を超えるときは、ズームを1段ずつ下げて枚数を減らす。
 * 一番粗い段(minZoom)でも上限を超えるとき(縮小しすぎ)は空にする。
 * 画面の中心に近いものから並べる(先に読み込まれるように)。
 */
export function tilesForView(sw, ne, z, max = MAX_TILES, minZoom = AERIAL.minZoom) {
    check(sw);
    check(ne);
    for (let zz = z; zz >= minZoom; zz--) {
        const a = tileAt({ lat: ne.lat, lon: sw.lon }, zz);
        const b = tileAt({ lat: sw.lat, lon: ne.lon }, zz);
        const x0 = Math.min(a.x, b.x);
        const x1 = Math.max(a.x, b.x);
        const y0 = Math.min(a.y, b.y);
        const y1 = Math.max(a.y, b.y);
        if ((x1 - x0 + 1) * (y1 - y0 + 1) > max)
            continue;
        const cx = (x0 + x1) / 2;
        const cy = (y0 + y1) / 2;
        const out = [];
        for (let x = x0; x <= x1; x++)
            for (let y = y0; y <= y1; y++)
                out.push({ z: zz, x, y });
        out.sort((p, q) => Math.hypot(p.x - cx, p.y - cy) - Math.hypot(q.x - cx, q.y - cy));
        return out;
    }
    return [];
}
