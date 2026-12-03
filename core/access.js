// 通行可否の判定。V8 Proの車両区分は未確認のため、
// 「どの車両区分で回るか」は設定(プロファイル)として選ぶ。商品名から自動で決めない。
// OSMのタグは「参考」であり、現地の通行可否の確定ではない。unknownは許可とみなさず「要確認」で残す。
export const PROFILE_LABELS = {
    walk: '徒歩',
    bicycle: '自転車扱い(V8 Pro)',
    moped: '原付・特定小型原付相当(車道のみ)',
    car: '自動車相当'
};
/** 移動速度の目安(m/s)。実測で調整する前提の初期値。 */
export const PROFILE_SPEED = {
    walk: 1.2,
    bicycle: 3.5,
    moped: 4.0,
    car: 5.0
};
const MOTOR_ROADS = new Set([
    'trunk', 'trunk_link', 'primary', 'primary_link', 'secondary', 'secondary_link',
    'tertiary', 'tertiary_link', 'unclassified', 'residential', 'living_street', 'service', 'road'
]);
const WALK_ONLY = new Set(['footway', 'pedestrian', 'steps', 'path', 'bridleway']);
const NO_VALUES = new Set(['no', 'private', 'customers', 'delivery', 'agricultural', 'forestry', 'destination']);
function isTrue(v) {
    return v === 'yes' || v === 'true' || v === '1';
}
function onewayDir(tags, profile) {
    let v = tags['oneway'];
    if (profile === 'bicycle') {
        const ob = tags['oneway:bicycle'];
        if (ob === 'no')
            return 'both';
        if (ob === 'yes')
            v = 'yes';
        if ((tags['cycleway'] ?? '').startsWith('opposite') || (tags['cycleway:both'] ?? '').startsWith('opposite'))
            return 'both';
    }
    if (!v && tags['junction'] === 'roundabout')
        v = 'yes';
    if (profile === 'walk')
        return 'both';
    if (isTrue(v))
        return 'fwd';
    if (v === '-1' || v === 'reverse')
        return 'bwd';
    return 'both';
}
/** 人が地図に追加した道(補助線)の通行可否。追加時に「徒歩のみ/車も通れる/不明」を選んだ内容をそのまま使う */
function evalAuxAccess(tags, profile) {
    const v = tags['akiya:access'] ?? 'unknown';
    if (v === 'all')
        return { fwd: 'yes', bwd: 'yes', reasons: ['手で追加した道(車も通れると登録)'] };
    if (profile === 'walk')
        return { fwd: 'yes', bwd: 'yes', reasons: ['手で追加した道'] };
    if (v === 'walk')
        return { fwd: 'no', bwd: 'no', reasons: ['手で追加した道(徒歩のみと登録)'] };
    return { fwd: 'unknown', bwd: 'unknown', reasons: ['手で追加した道(車の通行可否は未登録)'] };
}
export function evalAccess(tags, profile) {
    if (tags['highway'] === 'aux')
        return evalAuxAccess(tags, profile);
    const hw = tags['highway'] ?? '';
    const reasons = [];
    let base = 'unknown';
    if (profile === 'walk') {
        if (hw === 'motorway' || hw === 'motorway_link')
            base = 'no';
        else if (WALK_ONLY.has(hw) || MOTOR_ROADS.has(hw) || hw === 'cycleway' || hw === 'track')
            base = 'yes';
        if (hw === 'cycleway' || hw === 'track') {
            base = tags['foot'] === 'yes' || tags['foot'] === 'designated' ? 'yes' : 'unknown';
            if (base === 'unknown')
                reasons.push('歩行者の通行可否が不明');
        }
        const foot = tags['foot'];
        if (foot === 'no')
            base = 'no';
        else if (foot === 'yes' || foot === 'designated' || foot === 'permissive')
            base = 'yes';
        else if (NO_VALUES.has(tags['access'] ?? '') && base === 'yes') {
            base = tags['access'] === 'private' ? 'unknown' : 'no';
            reasons.push(`access=${tags['access']}`);
        }
    }
    else {
        const vehKeys = profile === 'bicycle'
            ? ['bicycle', 'vehicle']
            : profile === 'moped'
                ? ['moped', 'motorcycle', 'motor_vehicle', 'vehicle']
                : ['motorcar', 'motor_vehicle', 'vehicle'];
        if (profile === 'bicycle') {
            if (MOTOR_ROADS.has(hw) || hw === 'cycleway' || hw === 'track')
                base = 'yes';
            else if (WALK_ONLY.has(hw))
                base = 'no';
            if (hw === 'trunk' || hw === 'trunk_link')
                base = 'unknown';
            // 歩行者専用・小道は、自転車の通行可否が場所ごとに違うため、禁止と決めつけず要確認にする
            if (hw === 'pedestrian' || hw === 'path' || hw === 'bridleway')
                base = 'unknown';
        }
        else {
            if (MOTOR_ROADS.has(hw))
                base = 'yes';
            else if (WALK_ONLY.has(hw) || hw === 'cycleway')
                base = 'no';
            else if (hw === 'track')
                base = 'unknown';
            if (hw === 'trunk' || hw === 'trunk_link') {
                // 自動車専用道路の可能性があるため、明示がなければ要確認
                if (profile === 'moped')
                    base = 'unknown';
            }
        }
        if (hw === 'motorway' || hw === 'motorway_link')
            base = 'no';
        // 明示タグ(個別→一般の順)
        let explicit;
        for (const k of vehKeys) {
            if (tags[k] != null) {
                explicit = tags[k];
                break;
            }
        }
        if (explicit != null) {
            if (explicit === 'yes' || explicit === 'designated' || explicit === 'permissive')
                base = 'yes';
            else if (NO_VALUES.has(explicit)) {
                base = explicit === 'private' || explicit === 'destination' || explicit === 'customers' ? 'unknown' : 'no';
                reasons.push(`通行制限タグ(${explicit})`);
            }
        }
        else if (tags['access'] != null && NO_VALUES.has(tags['access'])) {
            base = tags['access'] === 'private' || tags['access'] === 'destination' ? 'unknown' : 'no';
            reasons.push(`access=${tags['access']}`);
        }
        // 私道・敷地内道路・駐車場通路は通行可否を確認する
        if (hw === 'service') {
            const sv = tags['service'];
            if (sv === 'driveway' || sv === 'parking_aisle' || sv === 'alley' || sv === 'drive-through') {
                if (base === 'yes')
                    base = 'unknown';
                reasons.push(`service=${sv}`);
            }
        }
        if (profile !== 'bicycle') {
            const w = parseFloat(tags['width'] ?? tags['est_width'] ?? '');
            if (Number.isFinite(w) && w < 2.5 && base === 'yes') {
                base = 'unknown';
                reasons.push(`幅員が狭い(${w}m)`);
            }
        }
    }
    const ow = onewayDir(tags, profile);
    let fwd = base;
    let bwd = base;
    if (ow === 'fwd' && base !== 'no')
        bwd = 'no';
    if (ow === 'bwd' && base !== 'no')
        fwd = 'no';
    if (base === 'unknown' && reasons.length === 0)
        reasons.push('OSMに通行条件の記載なし');
    return { fwd, bwd, reasons };
}
/** 現地で人が確定した通行状態(edge_status)で、OSM由来の判定を上書きする */
export function applyOverride(a, status) {
    if (status === 'blocked' || status === 'no_entry') {
        return { fwd: 'no', bwd: 'no', reasons: [...a.reasons, status === 'blocked' ? '現地で通行不可と記録' : '現地で立入不可と記録'] };
    }
    return a;
}
