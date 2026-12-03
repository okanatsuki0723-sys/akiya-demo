// 記録セッションの状態表示と、軌跡の分割(欠測で線を切る)。
import { haversine } from './geo.js';
export function computeHealth(ns, now) {
    const warnings = [];
    const age = ns.lastFixT == null ? null : Math.max(0, (now - ns.lastFixT) / 1000);
    const recording = ns.state === 'recording';
    if (ns.auth === 'denied' || ns.auth === 'restricted') {
        warnings.push({ level: 'error', text: '位置情報の利用が許可されていません。設定アプリで「位置情報」を許可してください。' });
    }
    else if (ns.auth === 'notDetermined') {
        warnings.push({ level: 'warn', text: '位置情報の許可がまだ選ばれていません。' });
    }
    if (recording && age != null && age > 30) {
        warnings.push({ level: 'error', text: `GPSが${Math.round(age)}秒間取得できていません。記録が止まっている可能性があります。` });
    }
    else if (recording && age != null && age > 10) {
        warnings.push({ level: 'warn', text: `GPSの更新が${Math.round(age)}秒止まっています。` });
    }
    if (recording && ns.auth === 'whenInUse') {
        warnings.push({ level: 'info', text: '位置情報が「使用中のみ」です。画面ロック中は記録できますが、アプリが終了されると自動では再開しません。' });
    }
    if (!ns.fullAccuracy)
        warnings.push({ level: 'warn', text: '「正確な位置情報」がオフです。細い道の判別ができません。設定でオンにしてください。' });
    if (ns.lowPowerMode && recording)
        warnings.push({ level: 'info', text: '低電力モード中は位置更新が減ることがあります。' });
    if (recording && !ns.notificationsOk)
        warnings.push({ level: 'info', text: '通知が許可されていないため、記録停止のお知らせが出せません。' });
    const uncertain = ns.lastHAcc != null && ns.lastHAcc > 30;
    if (recording && uncertain)
        warnings.push({ level: 'warn', text: `位置が不確かです(誤差 約${Math.round(ns.lastHAcc)}m)。` });
    return {
        state: ns.state,
        mode: ns.mode,
        lastFixAgeSec: age,
        positionUncertain: uncertain,
        unsynced: ns.unsyncedFixes + ns.unsyncedEvents,
        warnings
    };
}
/** セッション中の「どちら側を見るか」の申告。変更履歴をもとに時刻から引く。未申告は安全側(左のみ)。 */
export function sidesAtFactory(events, sessionId) {
    const decl = events
        .filter((e) => e.type === 'session_sides' && e.data['sessionId'] === sessionId)
        .sort((a, b) => a.ts - b.ts)
        .map((e) => ({ ts: e.ts, v: e.data['declaredSides'] }));
    return (t) => {
        let cur = 'fwd-left';
        for (const d of decl) {
            if (d.ts <= t)
                cur = d.v;
            else
                break;
        }
        return cur;
    };
}
/**
 * 軌跡を描画用に分割する。時間の空き・端末が記録した欠測・モード切替で線を切り、
 * 欠測の前後は直線で結ばず「欠測マーカー」として返す。
 */
export function splitTrack(fixes, nativeGaps = [], maxGapSec = 20) {
    const sorted = [...fixes].sort((a, b) => a.t - b.t || a.seq - b.seq);
    const pieces = [];
    const gaps = [];
    let cur = null;
    let prev = null;
    for (const f of sorted) {
        if (prev) {
            const dt = (f.t - prev.t) / 1000;
            const ng = nativeGaps.find((g) => g.t1 > g.t0 && g.t0 <= f.t + 500 && g.t1 >= prev.t - 500 && !(g.t1 < prev.t || g.t0 > f.t));
            const jump = haversine(prev, f) / Math.max(0.5, dt) > 40;
            if (dt > maxGapSec || ng || jump) {
                gaps.push({
                    from: { lat: prev.lat, lon: prev.lon, t: prev.t },
                    to: { lat: f.lat, lon: f.lon, t: f.t },
                    reason: ng ? ng.reason : jump ? 'jump' : 'no_fix'
                });
                cur = null;
            }
        }
        if (!cur || cur.mode !== f.mode) {
            const keep = cur && prev && cur.mode !== f.mode ? [{ lat: prev.lat, lon: prev.lon, t: prev.t }] : [];
            cur = { pts: keep, mode: f.mode };
            pieces.push(cur);
        }
        cur.pts.push({ lat: f.lat, lon: f.lon, t: f.t });
        prev = f;
    }
    return { pieces, gaps };
}
export function trackLengthM(fixes) {
    const s = [...fixes].sort((a, b) => a.t - b.t);
    let t = 0;
    for (let i = 1; i < s.length; i++) {
        const dt = (s[i].t - s[i - 1].t) / 1000;
        if (dt <= 20)
            t += haversine(s[i - 1], s[i]);
    }
    return t;
}
/**
 * 画面に描く軌跡を間引く(表示だけ。記録は生のまま)。
 * 止まっているあいだの GPS の揺れで、同じ所に線がたまって見えるのを防ぐ(本人 12/3「止まっている時も同じ位置で青の線が引かれていく」)。
 * 前に残した点から minM 以上離れた点だけを残す。最初と最後の点は残す。
 */
export function thinForDisplay(pts, minM = 6) {
    if (pts.length <= 2)
        return pts.slice();
    const out = [pts[0]];
    let last = pts[0];
    for (let i = 1; i < pts.length - 1; i++) {
        if (haversine(last, pts[i]) >= minM) {
            out.push(pts[i]);
            last = pts[i];
        }
    }
    const end = pts[pts.length - 1];
    // 最後の点は、前に残した点のすぐそばなら置き換える(揺れの端で線が飛び出さないように)
    if (haversine(last, end) < minM && out.length > 1)
        out[out.length - 1] = end;
    else
        out.push(end);
    return out;
}
