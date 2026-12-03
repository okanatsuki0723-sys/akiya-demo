// ブラウザでの動作確認用デモ。合成の街区と、昨日調査済みの道・数件の案件を MockNative に入れる。
// 実在の道路・案件ではない。実機では使われない(?demo=1 を付けて開いた時だけ)。
import { candidatesFromMatch, makeConfirmEvent } from '../core/coverage.js';
import { matchTrack } from '../core/matcher.js';
import { graphFromOverpass } from '../core/osm.js';
import { simulate, polyline } from '../tools/sim.js';
import { ORIGIN, makeNeighborhood } from '../tools/fixtures.js';
export async function loadDemo(mock, settings) {
    const json = makeNeighborhood();
    mock.kv.set('graph.v1', JSON.stringify({ origin: ORIGIN, overpass: json, importedAt: Date.now() }));
    const g = graphFromOverpass(json, ORIGIN);
    const yesterday = Date.now() - 86400000;
    const dev = 'demo-device';
    const ev = (type, data, ts = yesterday) => ({ id: `demo-${mock.events.length}-${type}`, ts, dev, type, data });
    // 昨日の調査: 横道0を東へ、縦道5を北へ(進行方向の左側だけ見る設定)
    const route = polyline([[0, 0], [350, 0], [350, 350]]);
    const fixes = simulate(g.proj, route, { sessionId: 'S-demo-1', t0: yesterday, sigma: 3, hAcc: 5, seed: 7, mode: 'survey' });
    mock.fixes.push(...fixes);
    mock.events.push(ev('session_start', { sessionId: 'S-demo-1', mode: 'survey' }));
    mock.events.push(ev('session_sides', { sessionId: 'S-demo-1', declaredSides: settings.declaredSides }));
    const m = matchTrack(g, fixes, []);
    const cand = candidatesFromMatch(g, m, () => 'fwd-left');
    mock.events.push({ ...makeConfirmEvent(g, cand, { id: 'demo-confirm-1', ts: yesterday + 3600000, dev, sessionId: 'S-demo-1' }), ts: yesterday + 3600000 });
    mock.events.push(ev('session_end', { sessionId: 'S-demo-1' }));
    // 住所検索(合成。通信しない)。ピンを打って登録すると「大阪市北区デモ町◯丁目」が入る
    mock.gsi = (what, lat) => (what === 'reverse' ? JSON.stringify({ results: { muniCd: '27127', lv01Nm: `デモ町${Math.abs(Math.round(((lat ?? 0) * 1e4) % 3)) + 1}丁目` } }) : '');
    // 案件(合成)
    const at = (x, y) => g.proj.toLL({ x, y });
    const props = [
        ['A-001', '熱4', '未調査', 120, 20, '雨戸が閉まったまま。郵便物たまり'],
        ['A-002', '熱2', '所有者確認済み', 210, 140, '表札あり。庭は手入れされている'],
        ['A-003', '熱5', '未調査', 280, 330, '屋根が一部崩れている']
    ];
    props.forEach(([caseNo, heat, status, x, y, memo], i) => {
        const p = at(x, y);
        mock.events.push(ev('property_upsert', { id: `demo-prop-${i}`, source: 'manual', fields: { caseNo, heatRaw: heat, status, memo, lat: p.lat, lon: p.lon, address: `デモ市デモ町${i + 1}` } }));
    });
}
