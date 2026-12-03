// 案件の「厚さ」(仕入れ候補としての良さ)の目安。
//  - ストリートビューは、人が Google マップで昔の写真を見て、年ごとの様子を記録したものだけを使う
//    (Google の写真をアプリに保存したり、自動で解析したりはしない。規約で禁止されているため)。
//  - 築年は「家が写っていない最後の年」と「写っている最初の年」(昔の航空写真など)から幅で出す。
//  - 点数は理由つきの目安。重みは仮のもので、実際の案件と見比べて直していく(WEIGHTS)。
import { Projection } from './geo.js';
export const SV_STATES = [
    { id: 'lived', label: '住んでいる感じ' },
    { id: 'vacant', label: '空き家っぽい' },
    { id: 'unclear', label: 'わからない' },
    { id: 'nobuilding', label: '家がない・更地' }
];
export const REBUILD_LABELS = {
    ok: '建て替えできる見込み',
    setback: '下がれば建てられる(2項道路)',
    permit: '許可しだい(43条)',
    ng: '難しい'
};
/** 現地で見た「空き家らしさ」の印(押すだけで記録する) */
export const SITE_SIGNS = [
    { id: 'nameplate', label: '表札がない', kind: 'vacant' },
    { id: 'mail', label: '郵便受けにチラシ・郵便物が溜まっている', kind: 'vacant' },
    { id: 'meter', label: '電気メーターが止まっている・外されている', kind: 'vacant' },
    { id: 'weeds', label: '草木が伸び放題', kind: 'vacant' },
    { id: 'shutter', label: '雨戸・カーテンが閉め切り', kind: 'vacant' },
    { id: 'damage', label: '窓・外壁・屋根が傷んでいる', kind: 'vacant' },
    { id: 'nolife', label: '洗濯物・自転車・車など生活の気配がない', kind: 'vacant' },
    { id: 'lived', label: '人の出入り・明かり・洗濯物がある', kind: 'lived' },
    { id: 'forsale', label: '売物件・管理会社の看板がある', kind: 'market' }
];
// ---------- ストリートビューを家の正面に向けて開く ----------
/** 道路上の点から家への向き(北=0°、時計回り、0〜360) */
export function headingTo(from, to) {
    const pr = new Projection(from.lat, from.lon);
    const p = pr.toXY(to);
    if (p.x === 0 && p.y === 0)
        throw new RangeError('道路上の点と家が同じ位置です');
    const deg = (Math.atan2(p.x, p.y) * 180) / Math.PI;
    return Math.round(((deg % 360) + 360) % 360);
}
/**
 * ストリートビューを開く URL(Google マップの公式の URL の形式)。
 * 道路上の点が分かれば、そこに立って家の方を向いた状態で開く。分からなければ家の位置で開く。
 */
export function streetViewUrl(house, road) {
    const f = (n) => n.toFixed(6);
    if (!road)
        return `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${f(house.lat)},${f(house.lon)}`;
    let h;
    try {
        h = headingTo(road, house);
    }
    catch {
        return streetViewUrl(house, null);
    }
    return `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${f(road.lat)},${f(road.lon)}&heading=${h}&pitch=5&fov=70`;
}
export function validateObs(o, thisYear) {
    if (!Number.isInteger(o.year) || o.year < 2000 || o.year > thisYear)
        throw new RangeError(`撮影年が不正です: ${o.year}`);
    if (!SV_STATES.some((s) => s.id === o.state))
        throw new RangeError(`様子の種類が不正です: ${String(o.state)}`);
}
export function estimateVacancy(obsIn, thisYear) {
    const obs = (obsIn ?? []).filter((o) => o.state === 'lived' || o.state === 'vacant').sort((a, b) => a.year - b.year);
    for (const o of obsIn ?? [])
        validateObs(o, thisYear);
    if (obs.length === 0)
        return { status: 'unknown', text: '判断できる記録がまだありません' };
    const latest = obs[obs.length - 1];
    // 同じ年に「住んでいる」と「空き家っぽい」が両方ある場合は、慎重に「住んでいる」とみなす
    const latestYear = latest.year;
    const sameYear = obs.filter((o) => o.year === latestYear);
    if (sameYear.some((o) => o.state === 'lived')) {
        return { status: 'lived', latestYear, text: `${latestYear}年の写真では住んでいる感じ` };
    }
    // 最新が空き家:それより前で最後に「住んでいる」だった年を探す
    const lastLived = [...obs].reverse().find((o) => o.state === 'lived');
    // 空き家っぽい記録のうち、最後の「住んでいる」より後で最初のもの
    const firstVacant = obs.find((o) => o.state === 'vacant' && (!lastLived || o.year > lastLived.year));
    const to = firstVacant.year;
    const minYears = thisYear - to;
    if (!lastLived) {
        return { status: 'vacant', to, minYears, latestYear, text: `遅くとも${to}年から空き家っぽい(少なくとも約${minYears}年)` };
    }
    const from = lastLived.year;
    const maxYears = thisYear - from;
    return { status: 'vacant', from, to, minYears, maxYears, latestYear, text: `${from}〜${to}年の間に空き家になった見込み(約${minYears}〜${maxYears}年)` };
}
export function estimateBuilt(absentYear, presentYear, thisYear) {
    if (presentYear == null)
        return null;
    const ok = (y) => Number.isInteger(y) && y >= 1900 && y <= thisYear;
    if (!ok(presentYear))
        throw new RangeError(`家が写っている年が不正です: ${presentYear}`);
    if (absentYear != null) {
        if (!ok(absentYear))
            throw new RangeError(`家が写っていない年が不正です: ${absentYear}`);
        if (absentYear >= presentYear)
            throw new RangeError('「写っていない年」は「写っている年」より前にしてください');
        const minAge = thisYear - presentYear;
        const maxAge = thisYear - absentYear;
        return { minAge, maxAge, text: `${absentYear}〜${presentYear}年の間に建った見込み(築約${minAge}〜${maxAge}年)` };
    }
    const minAge = thisYear - presentYear;
    return { minAge, text: `遅くとも${presentYear}年にはある(築約${minAge}年以上)` };
}
// ---------- 厚さの点数 ----------
/** 点数の重み(仮)。実際に買った・見送った案件と見比べて直す */
export const WEIGHTS = {
    base: 50,
    vacant10: 15,
    vacant5: 10,
    vacant2: 5,
    vacantLess: 2,
    lived: -15,
    age45: 10,
    age30: 6,
    ageYoung: -5,
    rebuild: { ok: 15, setback: 5, permit: -10, ng: -35 },
    hazardNone: 5,
    hazardSome: -10,
    frontageWide: 5,
    frontageNarrow: -15,
    roadWide: 5,
    roadNarrow: -3,
    /** 現地の空き家らしい印の数:4つ以上・2〜3つ・1つ */
    site4: 10,
    site2: 5,
    site1: 2,
    siteLived: -15,
    siteMarket: -5
};
/** 材料の数(厚さの「材料 n/7」の分母) */
export const MATERIAL_COUNT = 7;
function checkMeters(v, name) {
    if (v == null)
        return;
    if (!Number.isFinite(v) || v < 0 || v > 100)
        throw new RangeError(`${name}が不正です: ${v}`);
}
export function dealScore(inp, thisYear) {
    const W = WEIGHTS;
    const reasons = [];
    const missing = [];
    const add = (delta, text) => reasons.push({ delta, text });
    checkMeters(inp.frontageM, '間口');
    checkMeters(inp.roadWidthM, '道幅');
    const v = estimateVacancy(inp.svObs, thisYear);
    if (v.status === 'vacant') {
        const y = v.minYears ?? 0;
        if (y >= 10)
            add(W.vacant10, `空き家が長い(少なくとも約${y}年)`);
        else if (y >= 5)
            add(W.vacant5, `空き家が5年以上(少なくとも約${y}年)`);
        else if (y >= 2)
            add(W.vacant2, `空き家が数年(少なくとも約${y}年)`);
        else
            add(W.vacantLess, '最近空き家になった見込み');
    }
    else if (v.status === 'lived')
        add(W.lived, `${v.latestYear}年には住んでいる感じ`);
    else
        missing.push('ストリートビューの記録');
    const b = estimateBuilt(inp.builtAbsentYear, inp.builtPresentYear, thisYear);
    if (b) {
        if (b.minAge >= 45)
            add(W.age45, `築45年以上の見込み(建物より土地の話になりやすい)`);
        else if (b.minAge >= 30)
            add(W.age30, `築30年以上の見込み`);
        else if (b.maxAge != null && b.maxAge < 30)
            add(W.ageYoung, `築30年未満の見込み(まだ住める家の可能性)`);
    }
    else
        missing.push('築年');
    if (inp.rebuild)
        add(W.rebuild[inp.rebuild], `再建築:${REBUILD_LABELS[inp.rebuild]}`);
    else
        missing.push('再建築できるか');
    if (inp.hazard === 'none')
        add(W.hazardNone, '浸水・土砂の区域外');
    else if (inp.hazard === 'some')
        add(W.hazardSome, '浸水・土砂などの区域内');
    else
        missing.push('ハザード');
    if (inp.frontageM != null) {
        if (inp.frontageM < 2)
            add(W.frontageNarrow, `間口${inp.frontageM}m(2m未満は建て替えが難しい)`);
        else if (inp.frontageM >= 4)
            add(W.frontageWide, `間口${inp.frontageM}m(広い)`);
    }
    else
        missing.push('間口');
    if (inp.roadWidthM != null) {
        if (inp.roadWidthM >= 4)
            add(W.roadWide, `前の道${inp.roadWidthM}m(4m以上)`);
        else
            add(W.roadNarrow, `前の道${inp.roadWidthM}m(4m未満。下がる必要がある見込み)`);
    }
    else
        missing.push('前の道の幅');
    if (inp.siteSigns != null) {
        for (const id of inp.siteSigns)
            if (!SITE_SIGNS.some((s) => s.id === id))
                throw new RangeError(`現地の様子の種類が不正です: ${id}`);
        const has = (k) => SITE_SIGNS.filter((s) => s.kind === k && inp.siteSigns?.includes(s.id));
        const v = has('vacant').length;
        if (has('lived').length)
            add(W.siteLived, '現地で人の出入り・生活の気配あり');
        else if (v >= 4)
            add(W.site4, `現地で空き家らしい印が${v}つ`);
        else if (v >= 2)
            add(W.site2, `現地で空き家らしい印が${v}つ`);
        else if (v === 1)
            add(W.site1, '現地で空き家らしい印が1つ');
        if (has('market').length)
            add(W.siteMarket, 'すでに売物件・管理会社の看板あり(競合の可能性)');
    }
    else
        missing.push('現地の様子');
    const raw = W.base + reasons.reduce((s, r) => s + r.delta, 0);
    return { score: Math.max(0, Math.min(100, Math.round(raw))), reasons, missing, filled: MATERIAL_COUNT - missing.length };
}
