/** 緯度経度 → タイル番号と、その中の画素の位置 */
export function pixelAt(ll, z) {
    if (!Number.isFinite(ll.lat) || !Number.isFinite(ll.lon) || Math.abs(ll.lat) > 85 || Math.abs(ll.lon) > 180) {
        throw new RangeError(`緯度経度が不正です: ${ll.lat}, ${ll.lon}`);
    }
    if (!Number.isInteger(z) || z < 0 || z > 20)
        throw new RangeError(`ズームが不正です: ${z}`);
    const n = 2 ** z;
    const r = (ll.lat * Math.PI) / 180;
    const fx = ((ll.lon + 180) / 360) * n;
    const fy = ((1 - Math.asinh(Math.tan(r)) / Math.PI) / 2) * n;
    const x = Math.min(n - 1, Math.floor(fx));
    const y = Math.min(n - 1, Math.floor(fy));
    return { z, x, y, px: Math.min(255, Math.floor((fx - x) * 256)), py: Math.min(255, Math.floor((fy - y) * 256)) };
}
/** 浸水の深さの凡例(標準の6段階) */
export const DEPTH_LEGEND = [
    { label: '0.5m未満', rgb: [247, 245, 169], level: 1 },
    { label: '0.5〜3m', rgb: [255, 216, 192], level: 2 },
    { label: '3〜5m', rgb: [255, 183, 183], level: 3 },
    { label: '5〜10m', rgb: [255, 145, 145], level: 4 },
    { label: '10〜20m', rgb: [242, 133, 201], level: 5 },
    { label: '20m以上', rgb: [220, 122, 220], level: 6 }
];
function checkRgba(c) {
    if (c.length !== 4 || c.some((v) => !Number.isInteger(v) || v < 0 || v > 255))
        throw new RangeError(`色が不正です: ${c.join(',')}`);
}
/** 浸水(洪水・津波・高潮)の色 → 深さ */
export function classifyDepth(c) {
    checkRgba(c);
    if (c[3] < 16)
        return { kind: 'none', label: '区域外の見込み', level: 0 };
    let best = DEPTH_LEGEND[0];
    let bd = Infinity;
    for (const l of DEPTH_LEGEND) {
        const d = Math.hypot(l.rgb[0] - c[0], l.rgb[1] - c[1], l.rgb[2] - c[2]);
        if (d < bd) {
            bd = d;
            best = l;
        }
    }
    // 境目のにじみなどで、どの色にも近くないときは判定しない
    if (bd > 40)
        return { kind: 'unknown', label: '判定できない色', level: 0 };
    return { kind: 'zone', label: `浸水 ${best.label}`, level: best.level };
}
/** 土砂災害の警戒区域の色 → 警戒区域(黄)・特別警戒区域(赤) */
export function classifyLandslide(c) {
    checkRgba(c);
    if (c[3] < 16)
        return { kind: 'none', label: '区域外の見込み', level: 0 };
    const [r, g, b] = c;
    if (r > 150 && g < 110 && b < 110)
        return { kind: 'zone', label: '特別警戒区域(レッド)', level: 2 };
    if (r > 150 && g > 150 && b < 150)
        return { kind: 'zone', label: '警戒区域(イエロー)', level: 1 };
    return { kind: 'zone', label: '警戒区域', level: 1 };
}
/** 4つの結果から、案件の「ハザード」欄に入れる値。どれか区域内なら some、全部区域外なら none、判定できないものがあれば null */
export function hazardSummary(hits) {
    if (hits.some((h) => h?.kind === 'zone'))
        return 'some';
    if (hits.every((h) => h?.kind === 'none'))
        return 'none';
    return null;
}
