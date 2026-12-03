export const ROAD_TYPES = [
    { id: 'r1', label: '42条1項の道路(道路法・開発・既存・計画・位置指定)' },
    { id: 'r2', label: '42条2項道路(幅4m未満のみなし道路)' },
    { id: 'r43', label: '43条の許可・認定が要る道(空地・通路)' },
    { id: 'none', label: '建築基準法の道路ではない' },
    { id: 'unclear', label: '色が2種類以上・表示がない(道路判定が要る)' }
];
/** 法律で必要な間口(道路に接する長さ) */
export const MIN_FRONTAGE_M = 2;
/** 法律で必要な道の幅 */
export const MIN_ROAD_M = 4;
function checkM(v, name) {
    if (v == null)
        return null;
    if (!Number.isFinite(v) || v < 0 || v > 100)
        throw new RangeError(`${name}が不正です: ${v}`);
    return v;
}
export function judgeRebuild(inp) {
    if (!ROAD_TYPES.some((t) => t.id === inp.roadType))
        throw new RangeError(`道の種別が不正です: ${String(inp.roadType)}`);
    const front = checkM(inp.frontageM, '間口');
    const width = checkM(inp.roadWidthM, '道幅');
    const reasons = [];
    const cautions = [];
    const typeLabel = ROAD_TYPES.find((t) => t.id === inp.roadType)?.label ?? '';
    if (inp.flagLot)
        cautions.push('旗竿地(通路の奥の土地)は、大阪府の条例で通路の幅と長さに条件があります。通路の幅を測って確かめてください');
    cautions.push('目安です。確定は市の窓口(大阪市は計画調整局 建築指導部の道路判定)で確かめてください');
    if (inp.roadType === 'none') {
        reasons.push('前の道が建築基準法の道路ではない');
        return { rebuild: 'ng', mark: '×', label: '建て替えは難しい', reasons, cautions };
    }
    if (inp.roadType === 'unclear') {
        reasons.push('道路の種別がはっきりしない(色が2種類以上・表示がない)');
        return { rebuild: null, mark: '？', label: '市役所で道路判定が要る', reasons, cautions };
    }
    reasons.push(`前の道:${typeLabel}`);
    // 間口が2m未満なら、道の種別にかかわらず難しい
    if (front != null && front < MIN_FRONTAGE_M) {
        reasons.push(`間口${front}m(2m未満)`);
        return { rebuild: 'ng', mark: '×', label: '建て替えは難しい(間口が足りない)', reasons, cautions };
    }
    if (front == null)
        cautions.unshift('間口が2m以上あるかを測ってください(📏)');
    else
        reasons.push(`間口${front}m(2m以上)`);
    if (inp.roadType === 'r1') {
        if (width != null && width < MIN_ROAD_M)
            cautions.unshift(`1項の道路なのに道幅${width}m(4m未満)です。測り方か種別を確かめてください`);
        return { rebuild: 'ok', mark: '○', label: '建て替えできる見込み', reasons, cautions };
    }
    if (inp.roadType === 'r2') {
        if (width != null) {
            const back = Math.max(0, (MIN_ROAD_M - width) / 2);
            reasons.push(back > 0 ? `道幅${width}m → 道の中心から2mまで、約${Math.round(back * 100) / 100}m下がる(セットバック)` : `道幅${width}m(4m以上ある)`);
            if (back > 0)
                cautions.unshift('向かい側が川・がけ・線路なら、向かい側の端から4mまで下がるので、下がる幅が大きくなります');
        }
        else
            cautions.unshift('道幅を測ると、どれだけ下がるか(セットバック)が出ます');
        return { rebuild: 'setback', mark: '△', label: '下がれば建てられる(セットバック)', reasons, cautions };
    }
    // r43
    reasons.push('43条の許可・認定(建築審査会の同意など)が要る');
    return { rebuild: 'permit', mark: '△', label: '許可しだい', reasons, cautions };
}
