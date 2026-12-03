const norm = (k) => k.toLowerCase().replace(/[^a-z0-9　-鿿]/g, '');
function validLL(lat, lon) {
    return Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && !(lat === 0 && lon === 0);
}
/** GoogleマップのURLから緯度経度を読み取る(通信はしない)。読めなければ null */
export function coordsFromUrl(url) {
    if (!url)
        return null;
    let u = url;
    try {
        u = decodeURIComponent(url);
    }
    catch {
        // そのまま使う
    }
    const pats = [/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/, /@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/, /[?&](?:q|query|ll|center)=(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)/];
    for (const re of pats) {
        const m = u.match(re);
        if (m) {
            const lat = Number(m[1]);
            const lon = Number(m[2]);
            if (validLL(lat, lon))
                return { lat, lon };
        }
    }
    return null;
}
function pick(obj, ...names) {
    if (!obj || typeof obj !== 'object')
        return undefined;
    const want = new Set(names.map(norm));
    for (const [k, v] of Object.entries(obj))
        if (want.has(norm(k)))
            return v;
    return undefined;
}
const str = (v) => (typeof v === 'string' ? v : v == null ? '' : typeof v === 'number' ? String(v) : '');
function fromGeoJson(text) {
    const out = { format: 'geojson', pins: [], skipped: [] };
    let j;
    try {
        j = JSON.parse(text);
    }
    catch {
        return { format: 'unknown', pins: [], skipped: [{ title: '(ファイル全体)', reason: 'JSONとして読めません' }] };
    }
    const feats = (j.features ?? []);
    for (const f of feats) {
        const props = pick(f, 'properties');
        const loc = pick(props, 'Location');
        const title = str(pick(props, 'Title', 'name')) || str(pick(loc, 'Business Name', 'name')) || str(pick(loc, 'Address')) || '(名前なし)';
        const note = str(pick(props, 'Comment', 'description', 'Note'));
        const url = str(pick(props, 'Google Maps URL', 'google_maps_url', 'url')) || undefined;
        const address = str(pick(loc, 'Address')) || undefined;
        let lat = NaN;
        let lon = NaN;
        const geom = pick(f, 'geometry');
        const c = geom?.coordinates;
        if (Array.isArray(c) && c.length >= 2) {
            lon = Number(c[0]);
            lat = Number(c[1]);
        }
        if (!validLL(lat, lon)) {
            const gc = pick(loc, 'Geo Coordinates');
            lat = Number(pick(gc, 'Latitude'));
            lon = Number(pick(gc, 'Longitude'));
        }
        if (!validLL(lat, lon)) {
            const u = coordsFromUrl(url);
            if (u) {
                lat = u.lat;
                lon = u.lon;
            }
        }
        if (validLL(lat, lon))
            out.pins.push({ title, note, lat, lon, url, address });
        else
            out.skipped.push({ title, reason: '位置を読み取れません' });
    }
    return out;
}
function unxml(s) {
    return s
        .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;|&apos;/g, "'")
        .replace(/&amp;/g, '&')
        .replace(/\s+/g, ' ')
        .trim();
}
function fromKml(text) {
    const out = { format: 'kml', pins: [], skipped: [] };
    const blocks = text.match(/<Placemark[\s\S]*?<\/Placemark>/g) ?? [];
    for (const b of blocks) {
        const title = unxml((b.match(/<name>([\s\S]*?)<\/name>/) ?? [])[1] ?? '') || '(名前なし)';
        const note = unxml((b.match(/<description>([\s\S]*?)<\/description>/) ?? [])[1] ?? '');
        const m = b.match(/<Point>[\s\S]*?<coordinates>\s*([-\d.eE]+)\s*,\s*([-\d.eE]+)/);
        if (!m) {
            out.skipped.push({ title, reason: '点ではありません(線・面は取り込みません)' });
            continue;
        }
        const lon = Number(m[1]);
        const lat = Number(m[2]);
        if (validLL(lat, lon))
            out.pins.push({ title, note, lat, lon });
        else
            out.skipped.push({ title, reason: '位置を読み取れません' });
    }
    return out;
}
export function parseCsv(text) {
    const rows = [];
    let row = [];
    let cur = '';
    let q = false;
    const t = text.replace(/^﻿/, '');
    for (let i = 0; i < t.length; i++) {
        const ch = t[i];
        if (q) {
            if (ch === '"') {
                if (t[i + 1] === '"') {
                    cur += '"';
                    i++;
                }
                else
                    q = false;
            }
            else
                cur += ch;
        }
        else if (ch === '"')
            q = true;
        else if (ch === ',') {
            row.push(cur);
            cur = '';
        }
        else if (ch === '\n' || ch === '\r') {
            if (ch === '\r' && t[i + 1] === '\n')
                i++;
            row.push(cur);
            cur = '';
            if (row.some((x) => x !== ''))
                rows.push(row);
            row = [];
        }
        else
            cur += ch;
    }
    row.push(cur);
    if (row.some((x) => x !== ''))
        rows.push(row);
    return rows;
}
function fromCsv(text) {
    const out = { format: 'csv', pins: [], skipped: [] };
    const rows = parseCsv(text);
    if (rows.length < 2)
        return out;
    const head = rows[0].map(norm);
    const col = (...names) => head.findIndex((h) => names.map(norm).includes(h));
    const iTitle = col('title', 'name', 'タイトル', '名前');
    const iNote = col('note', 'notes', 'メモ', 'description', 'comment', 'コメント');
    const iUrl = col('url', 'googlemapsurl');
    const iLat = col('lat', 'latitude', '緯度');
    const iLon = col('lon', 'lng', 'longitude', '経度');
    for (const r of rows.slice(1)) {
        const title = (iTitle >= 0 ? r[iTitle] : '') || '(名前なし)';
        const note = [iNote >= 0 ? r[iNote] : '', col('comment', 'コメント') >= 0 && col('comment', 'コメント') !== iNote ? r[col('comment', 'コメント')] : ''].filter(Boolean).join(' / ');
        const url = iUrl >= 0 ? r[iUrl] || undefined : undefined;
        let lat = iLat >= 0 ? Number(r[iLat]) : NaN;
        let lon = iLon >= 0 ? Number(r[iLon]) : NaN;
        if (!validLL(lat, lon)) {
            const u = coordsFromUrl(url);
            if (u) {
                lat = u.lat;
                lon = u.lon;
            }
        }
        if (validLL(lat, lon))
            out.pins.push({ title, note, lat, lon, url });
        else
            out.skipped.push({ title, reason: 'URLに位置情報がありません(IDだけのリンク)。通信して調べる方法は、送信の確認が必要なため使っていません' });
    }
    return out;
}
export function parsePins(text) {
    const t = text.trim();
    if (t.startsWith('{') || t.startsWith('['))
        return fromGeoJson(t);
    if (/<kml[\s>]/i.test(t) || /<Placemark[\s>]/.test(t))
        return fromKml(t);
    if (t.includes(','))
        return fromCsv(t);
    return { format: 'unknown', pins: [], skipped: [{ title: '(ファイル全体)', reason: '形式が分かりません(GeoJSON / KML / CSV に対応)' }] };
}
/** 同じ場所・同じ名前のピンは、何度取り込んでも同じIDになる(再取込で増えない) */
export function pinId(p) {
    const s = `${p.lat.toFixed(6)},${p.lon.toFixed(6)}|${p.title}`;
    let h1 = 0x811c9dc5;
    let h2 = 0x01000193;
    for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
        h2 = Math.imul(h2 + c, 0x85ebca6b) >>> 0;
    }
    return `gm-${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}
/**
 * ピンを案件(property_upsert)にする。イベントIDも固定なので、同じファイルを再取込しても重複しない。
 * 手入力済みの項目は、取込では上書きされない(reduceProperties の規則)。
 */
export function pinsToEvents(pins, base, links) {
    return pins.map((p) => {
        const id = pinId(p);
        const memo = [p.title, p.note].filter((x) => x && x !== '(名前なし)').join(' / ');
        const fields = { lat: p.lat, lon: p.lon, mapUrl: p.url ?? links(p.lat, p.lon) };
        if (memo)
            fields['memo'] = memo;
        if (p.address)
            fields['address'] = p.address;
        return { id: `imp:${id}`, ts: base.ts, dev: base.dev, type: 'property_upsert', data: { id, source: 'import', fields } };
    });
}
