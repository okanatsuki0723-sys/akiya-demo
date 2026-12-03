// 物件(空き家候補)の管理。道路の調査状態(coverage)とは完全に別。
//  - 写真・熱評価・短いメモ・地図リンクを1つの案件にまとめる。原文は変更せず残す。
//  - 手入力の値は、取込・自動処理(AI)で上書きしない。評価値の意味はAIが変えない。
//  - 同一URL・近い座標・似た住所は「重複候補」として表示するだけ。自動では統合しない。
import { haversine } from './geo.js';
export const PROP_KINDS = [
    { id: 'akiya', label: '空き家', mark: '家', color: '#d93025' },
    { id: 'furuya', label: '古家付き土地', mark: '古', color: '#e8710a' },
    { id: 'sarachi', label: '更地', mark: '更', color: '#8d6e63' },
    { id: 'other', label: 'その他', mark: '他', color: '#5f6368' }
];
export function kindInfo(kind) {
    return PROP_KINDS.find((k) => k.id === kind) ?? null;
}
/** 熱(1〜5)をボタンで選んだときの保存形式。原文の形「熱4」にそろえる */
export function heatLabel(n) {
    if (!Number.isInteger(n) || n < 1 || n > 5)
        throw new RangeError(`熱は1〜5です: ${n}`);
    return `熱${n}`;
}
const FIELD_KEYS = ['caseNo', 'kind', 'lat', 'lon', 'shotLat', 'shotLon', 'address', 'mapUrl', 'heatRaw', 'memo', 'status', 'ownerId', 'registryObtained', 'nextAction', 'nextDue', 'svObs', 'builtAbsentYear', 'builtPresentYear', 'rebuild', 'roadType', 'flagLot', 'hazard', 'frontageM', 'roadWidthM', 'zoning', 'landPrices', 'siteSigns', 'siteCheckedAt'];
export const PROPERTY_EVENT_TYPES = new Set(['property_upsert', 'property_photo_add']);
export function reduceProperties(eventsIn, revoked = new Set()) {
    const seen = new Set();
    const events = [...eventsIn].filter((e) => (seen.has(e.id) ? false : (seen.add(e.id), true))).sort((a, b) => a.ts - b.ts || (a.id < b.id ? -1 : 1));
    const out = new Map();
    // 写真の追加は、案件の作成より先に届いても(同時刻・同期の順序入れ替え)失わないよう、案件が現れるまで保留する
    const pendingPhotos = new Map();
    for (const ev of events) {
        if (revoked.has(ev.id))
            continue;
        if (ev.type === 'property_upsert') {
            const id = String(ev.data['id']);
            const src = ev.data['source'] ?? 'manual';
            const fields = ev.data['fields'] ?? {};
            let p = out.get(id);
            if (!p) {
                p = { id, photoIds: [], createdAt: ev.ts, updatedAt: ev.ts, sources: {} };
                out.set(id, p);
                for (const ph of pendingPhotos.get(id) ?? [])
                    if (!p.photoIds.includes(ph))
                        p.photoIds.push(ph);
                pendingPhotos.delete(id);
            }
            for (const k of FIELD_KEYS) {
                if (!(k in fields))
                    continue;
                const cur = p.sources[k];
                // 手入力済みの項目は、取込・AIでは上書きしない(手入力どうしは新しい方が勝つ)
                if (cur === 'manual' && src !== 'manual')
                    continue;
                // AIは評価の原文(熱)を書き換えない
                if (src === 'ai' && k === 'heatRaw')
                    continue;
                p[k] = fields[k];
                p.sources[k] = src;
            }
            p.updatedAt = ev.ts;
        }
        else if (ev.type === 'property_photo_add') {
            const id = String(ev.data['propertyId']);
            const p = out.get(id);
            const photoId = String(ev.data['photoId']);
            if (p) {
                if (!p.photoIds.includes(photoId))
                    p.photoIds.push(photoId);
            }
            else
                pendingPhotos.set(id, [...(pendingPhotos.get(id) ?? []), photoId]);
        }
    }
    return out;
}
export const DEFAULT_HEAT = {
    parse: (raw) => {
        if (!raw)
            return null;
        const m = raw.match(/[0-9０-９]+/);
        if (!m)
            return null;
        const n = parseInt(m[0].replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)), 10);
        return Number.isFinite(n) ? n : null;
    }
};
export function filterProperties(list, f, heat = DEFAULT_HEAT) {
    return list.filter((p) => {
        if (f.heatAtLeast != null) {
            const h = heat.parse(p.heatRaw);
            if (h == null || h < f.heatAtLeast)
                return false;
        }
        if (f.registryNotObtained && p.registryObtained === true)
            return false;
        if (f.dueOnOrBefore && !(p.nextDue && p.nextDue <= f.dueOnOrBefore))
            return false;
        if (f.status && p.status !== f.status)
            return false;
        return true;
    });
}
function normAddr(s) {
    return (s ?? '').replace(/[\s　\-－ー−丁目番地号]/g, '').replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
}
function mapKey(url) {
    if (!url)
        return null;
    try {
        const u = new URL(url);
        return `${u.host}${u.pathname}${u.search}`;
    }
    catch {
        return url;
    }
}
/** 重複の「候補」を返すだけ。統合は人が確認して行う(隣接する別物件を自動統合しない) */
export function findDuplicateCandidates(list, nearM = 12) {
    const out = [];
    for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
            const a = list[i];
            const b = list[j];
            const reasons = [];
            const ka = mapKey(a.mapUrl);
            if (ka && ka === mapKey(b.mapUrl))
                reasons.push('同じ地図リンク');
            if (a.lat != null && a.lon != null && b.lat != null && b.lon != null) {
                const d = haversine({ lat: a.lat, lon: a.lon }, { lat: b.lat, lon: b.lon });
                if (d <= nearM)
                    reasons.push(`座標が近い(約${Math.round(d)}m)`);
            }
            const aa = normAddr(a.address);
            const bb = normAddr(b.address);
            if (aa.length >= 6 && aa === bb)
                reasons.push('住所が同じ(表記ゆれ除く)');
            else if (aa.length >= 8 && bb.length >= 8 && (aa.includes(bb) || bb.includes(aa)))
                reasons.push('住所が似ている');
            if (reasons.length > 0)
                out.push({ a: a.id, b: b.id, reasons });
        }
    }
    return out;
}
export function nearby(list, here, radiusM) {
    const out = [];
    for (const p of list) {
        if (p.lat == null || p.lon == null)
            continue;
        const d = haversine(here, { lat: p.lat, lon: p.lon });
        if (d <= radiusM)
            out.push({ p, d });
    }
    return out.sort((x, y) => x.d - y.d);
}
/** 案件状態ごとのピンの色(状態名は未設定なら灰色) */
export const STATUS_COLORS = {
    未調査: '#9aa0a6',
    所有者確認済み: '#1a73e8',
    訪問予定: '#f9ab00',
    交渉中: '#d93025'
};
export function statusColor(status) {
    return (status && STATUS_COLORS[status]) || '#9aa0a6';
}
export function googleMapsLinks(lat, lon) {
    const ll = `${lat},${lon}`;
    return {
        search: `https://www.google.com/maps/search/?api=1&query=${ll}`,
        directions: `https://www.google.com/maps/dir/?api=1&destination=${ll}`,
        streetView: `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${ll}`
    };
}
