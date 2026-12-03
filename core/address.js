// 住所の自動入力(国土地理院の住所検索)。ピンの位置(緯度経度)だけを送り、市区町村コードと町丁目を受け取る。
// 返ってくるのは「町丁目」まで(番地・号は無い)。目安として入れ、確定は登記・現地。
// 市区町村コード → 名前は、大阪市・堺市の区は内蔵の表、ほかは国土地理院の市区町村表(muni.js)を「データとして」読む(実行しない)。
/** 国土地理院の逆ジオコーダ(ピンの位置 → 住所) */
export const GSI_REVERSE_URL = 'https://mreversegeocoder.gsi.go.jp/reverse-geocoder/LonLatToAddress';
/** 国土地理院の市区町村表 */
export const GSI_MUNI_URL = 'https://maps.gsi.go.jp/js/muni.js';
/** 内蔵の表(大阪市・堺市の区)。住所検索の表が取れないときもこの範囲は名前が出る */
export const BUILTIN_MUNI = {
    '27102': '大阪市都島区', '27103': '大阪市福島区', '27104': '大阪市此花区', '27106': '大阪市西区',
    '27107': '大阪市港区', '27108': '大阪市大正区', '27109': '大阪市天王寺区', '27111': '大阪市浪速区',
    '27113': '大阪市西淀川区', '27114': '大阪市東淀川区', '27115': '大阪市東成区', '27116': '大阪市生野区',
    '27117': '大阪市旭区', '27118': '大阪市城東区', '27119': '大阪市阿倍野区', '27120': '大阪市住吉区',
    '27121': '大阪市東住吉区', '27122': '大阪市西成区', '27123': '大阪市淀川区', '27124': '大阪市鶴見区',
    '27125': '大阪市住之江区', '27126': '大阪市平野区', '27127': '大阪市北区', '27128': '大阪市中央区',
    '27141': '堺市堺区', '27142': '堺市中区', '27143': '堺市東区', '27144': '堺市西区',
    '27145': '堺市南区', '27146': '堺市北区', '27147': '堺市美原区'
};
/** 住所検索に送ってよい位置か(日本のおおよその範囲・数として正しい) */
export function inJapan(lat, lon) {
    return typeof lat === 'number' && typeof lon === 'number' && Number.isFinite(lat) && Number.isFinite(lon) && lat >= 20 && lat <= 46 && lon >= 122 && lon <= 154;
}
/** 市区町村コードを5けたにそろえる(北海道などは先頭の0が落ちて4けたで返ってくる) */
export function normMuniCode(code) {
    if (typeof code !== 'string' || !/^\d{4,5}$/.test(code))
        return null;
    return code.padStart(5, '0');
}
/** 住所検索の応答(JSON の文字列)を読む。おかしな応答・海の上などは null */
export function parseReverse(body) {
    let j;
    try {
        j = JSON.parse(body);
    }
    catch {
        return null;
    }
    const r = j?.results;
    if (!r || typeof r !== 'object')
        return null;
    const muniCode = normMuniCode(r.muniCd);
    if (!muniCode)
        return null;
    let locality = typeof r.lv01Nm === 'string' ? r.lv01Nm.trim() : '';
    if (locality.length > 60 || /^[－\-ー―]*$/.test(locality))
        locality = '';
    return { muniCode, locality };
}
/** 市区町村表(muni.js の文字列)を読む。JavaScript として実行はしない */
export function parseMuniTable(text) {
    const m = new Map();
    for (const x of text.matchAll(/MUNI_ARRAY\[['"](\d{4,5})['"]\]\s*=\s*['"]([^'"\r\n]{1,80})['"]/g)) {
        const code = normMuniCode(x[1]);
        const v = (x[2] ?? '').split(',');
        if (!code || v.length !== 4)
            continue;
        const pref = (v[1] ?? '').trim();
        const name = (v[3] ?? '').replace(/[\s　]+/g, '');
        if (pref && name)
            m.set(code, { pref, name });
    }
    return m;
}
/** 市区町村の名前。大阪府は府名を付けない(案件の住所の書き方に合わせる)。分からなければ null */
export function muniName(code, table) {
    const b = BUILTIN_MUNI[code];
    if (b)
        return b;
    const e = table?.get(code);
    if (!e)
        return null;
    return e.pref === '大阪府' ? e.name : `${e.pref}${e.name}`;
}
/** 住所検索の結果と市区町村表から、入れる住所を作る。何も分からなければ null */
export function addressFrom(hit, table) {
    if (!hit)
        return null;
    const muni = muniName(hit.muniCode, table);
    if (muni)
        return { address: `${muni}${hit.locality}`, partial: false };
    if (hit.locality)
        return { address: hit.locality, partial: true };
    return null;
}
export const MUNI_KV = 'gsi.muni.v1';
/** 市区町村表を取り直す間隔(合併などはまれなので長め) */
export const MUNI_MAX_AGE_MS = 90 * 86400000;
/** 保存してある市区町村表を使い、無い・古いときだけ取り直す。取れなければ古い表、それも無ければ null */
export async function loadMuniTable(d, now = Date.now()) {
    let saved = null;
    let at = 0;
    try {
        const raw = await d.kvGet(MUNI_KV);
        if (raw) {
            const j = JSON.parse(raw);
            if (typeof j.at === 'number' && Array.isArray(j.rows)) {
                saved = new Map();
                for (const r of j.rows)
                    if (Array.isArray(r) && r.length === 3 && r.every((x) => typeof x === 'string'))
                        saved.set(r[0], { pref: r[1], name: r[2] });
                at = j.at;
            }
        }
    }
    catch {
        saved = null;
    }
    if (saved && saved.size > 0 && now - at < MUNI_MAX_AGE_MS)
        return saved;
    try {
        const r = await d.gsiGet('muni');
        const t = r.status === 200 ? parseMuniTable(r.body) : new Map();
        if (t.size >= 100) {
            await d.kvSet(MUNI_KV, JSON.stringify({ at: now, rows: [...t].map(([c, e]) => [c, e.pref, e.name]) }));
            return t;
        }
    }
    catch {
        // 取れなければ古い表で
    }
    return saved && saved.size > 0 ? saved : null;
}
/** ピンの位置の住所を調べる。送るのは緯度経度だけ。分からなければ null(通信できないときは例外) */
export async function lookupAddress(d, at) {
    if (!inJapan(at.lat, at.lon))
        return null;
    const r = await d.gsiGet('reverse', { lat: Math.round(at.lat * 1e6) / 1e6, lon: Math.round(at.lon * 1e6) / 1e6 });
    if (r.status !== 200)
        throw new Error(`住所検索の応答が正しくありません(${r.status})`);
    const hit = parseReverse(r.body);
    if (!hit)
        return null;
    const table = BUILTIN_MUNI[hit.muniCode] ? null : await loadMuniTable(d);
    return addressFrom(hit, table);
}
