// 画面のメイン処理。記録の操作・確認・計画・物件を1つの画面にまとめる。
import { PROFILE_LABELS, PROFILE_SPEED } from '../core/access.js';
import { evalAccess } from '../core/access.js';
import { candidatesFromMatch, coverageSummary, edgeHistory, edgeView, isComplete, makeConfirmEvent, openRevisits, pendingCandidates, reduceCoverage, sidesFor } from '../core/coverage.js';
import { Announcer, GuidanceTracker, LiveMatcher, autoZoomScale, hitOnStep, maneuverArrowDeg, maneuverHeading, maneuverText, nextManeuver, shouldAdopt, stepBearing } from '../core/guidance.js';
import { HeadingFuser, PositionFilter, snapToStep } from '../core/position.js';
import { learnSpeed, reviewRun } from '../core/review.js';
import { BICYCLE_TURN, isFrontageRoad } from '../core/turns.js';
import { Projection, haversine } from '../core/geo.js';
import { matchTrack } from '../core/matcher.js';
import { graphFromOverpass, buildOverpassQuery } from '../core/osm.js';
import { nearestNode, suggestClusters } from '../core/planner.js';
import { approachSec, PROPOSAL_BUDGET_MIN, PROPOSAL_DEFAULT_MIN } from '../core/proposals.js';
import { filterProperties, findDuplicateCandidates, googleMapsLinks, heatLabel, kindInfo, nearby, PROP_KINDS, reduceProperties, statusColor } from '../core/properties.js';
import { buildGraph, withAuxLines } from '../core/roadgraph.js';
import { computeHealth, sidesAtFactory, splitTrack, thinForDisplay } from '../core/session.js';
import { backoffSec, syncOnce } from '../core/sync.js';
import { uuid } from '../core/types.js';
import { areaEvents, edgesInPolygon, pointInPolygon, suggestAreas } from '../core/area.js';
import { parsePins, pinsToEvents } from '../core/importers.js';
import { Api, createApi } from './bridge.js';
import { Cancelled, Computer } from './compute.js';
import { DEFAULT_LAYERS, MapView } from './mapview.js';
import { findLayer, OLD_PHOTOS, OVERLAY_LAYERS, sliderIndexOf, sliderStops } from '../core/tiles.js';
import { camKey, NATIVE_OFF, useNativeSat } from '../core/nativemap.js';
import { fmtLen, nearestTo, pathLength, pathMidpoint, toFieldMeters } from '../core/measure.js';
import { dealScore, estimateBuilt, estimateVacancy, MATERIAL_COUNT, SITE_SIGNS, streetViewUrl, SV_STATES } from '../core/dealscore.js';
import { judgeRebuild, ROAD_TYPES } from '../core/rebuild.js';
import { chibanPlaces, cityMapsNote, roadTypePlace } from '../core/citymaps.js';
import { lookupAddress } from '../core/address.js';
import { classifyDepth, classifyLandslide, hazardSummary, pixelAt } from '../core/hazard.js';
import { CREDIT as REINFO_CREDIT, fireZoneAt, fmtYen, nearestLandPrices, tilesAround, zoningAt } from '../core/zoning.js';
import { tileAt } from '../core/tiles.js';
const HW_JA = {
    residential: '住宅街の道', service: '細い道・私道など', tertiary: '一般道', secondary: '幹線道', primary: '主要道', unclassified: '一般道', living_street: '生活道路',
    footway: '歩行者道', path: '小道', track: '農道・未舗装', pedestrian: '歩行者専用', cycleway: '自転車道', aux: '補助線', trunk: '国道クラス', steps: '階段', road: '道'
};
const REVISIT_JA = {
    one_side_unseen: '片側が未確認',
    low_visibility: '見えにくかった',
    walk_in: '徒歩で入り直す',
    later: '後回し',
    uncertain_position: '位置が不確か'
};
const S = {
    api: null,
    mock: null,
    deviceId: '',
    settings: { declaredSides: 'both', profile: 'bicycle', budgetMin: null, syncUrl: '', allowWalkIn: true, frontageOnly: true, straight: true, navView: 'heading' },
    status: null,
    events: [],
    cov: { edges: new Map(), revoked: new Set() },
    props: new Map(),
    graph: null,
    baseGraph: null,
    proj: null,
    sessions: [],
    /** すべての記録の位置(走った道を数えるのに、日付の設定に関係なく全部使う) */
    fixesBySession: new Map(),
    gaps: [],
    /** 地図に線を出す記録(「表示する日」で絞る)。null は全部 */
    showSessions: null,
    matchCache: new Map(),
    cand: null,
    dateMode: 'today',
    dateStr: '',
    layers: { ...DEFAULT_LAYERS },
    selectedEdge: null,
    me: null,
    plan: null,
    planOpts: null,
    planScope: 'view',
    /** 「いま表示している範囲」で計画した時の範囲(再計画でも同じ範囲を使う。傾けた表示で広がらないように) */
    planViewBox: null,
    /** 計画のために囲んだ範囲 */
    planArea: null,
    /** 範囲の提案から選んだ区間(選んだときは、囲んだ範囲の代わりにこの区間だけを回る) */
    planAreaEdges: null,
    /** 範囲の提案(地図に色分けで出す) */
    proposals: [],
    proposalMin: PROPOSAL_DEFAULT_MIN,
    /** 提案の場所:地図の真ん中 / いまの場所 */
    proposalAt: 'view',
    /** 範囲を描いている目的: 見た範囲の登録 / 計画の範囲 */
    areaPurpose: 'seen',
    /** なぞって範囲を描く */
    areaTrace: false,
    /** 直近の、今いる道の推定 */
    liveHit: null,
    /** ナビ中(計画で回っている) */
    navOn: false,
    /** 表示のための、なめらかにした位置と向き(記録は生のまま) */
    posF: new PositionFilter(),
    head: new HeadingFuser(),
    announcer: new Announcer(),
    /** 最後の生の点(吸い付け・外れの判断に使う) */
    raw: null,
    /** 吸い付けたときの道の向き */
    snapBearing: null,
    /** 指で拡大縮小したら、しばらく自動の拡大をしない */
    zoomHoldUntil: 0,
    /** ナビを使った記録(終了時に回り方の分析を出す) */
    navSessions: new Set(),
    wasOffRoute: false,
    planMs: 0,
    tracker: null,
    live: null,
    pickCb: null,
    auxDraft: null,
    areaDraft: null,
    measure: null,
    areaOpt: { accuracyM: 100, note: '', batch: '' },
    syncFail: 0,
    lastCandCalc: 0,
    /** ピンを打つモード(地図をタップするとピンが動く)。最初はオン */
    pinMode: true,
    /** 打ったばかりで、まだ登録していないピン */
    draftPin: null,
    /** 昔の写真を見ている間、最後に選んだ年代(衛星・地図に戻しても覚えておく) */
    lastOld: 'photo1974',
    /** いま見ている場所に写真がある昔の年代(調べる前は null) */
    oldAvail: null,
    oldProbeKey: '',
    /** 最後に端末へ送った地図の映し方(同じものを送り直さない) */
    camKey: '',
    /** 端末に保存した道路データ(作業場所に同じ地図を作らせるため) */
    graphRaw: null,
    /** 計画・提案の計算をする所(作業場所。使えなければ画面の側) */
    computer: null,
    /** 計画の流れ:範囲を決める → (提案から選ぶ) → 道順の確認 → (直す) → ナビ */
    flow: null,
    /** 提案のうち、いま選んでいる案 */
    proposalSel: -1,
    /** 道順を直すとき:外す道・入れる道(区間idx) */
    editExclude: new Set(),
    editInclude: new Set(),
    /** 前に「外した」道(区間のid)。次の計画からも外す(直した内容を覚える) */
    learnedExclude: new Set(),
    /** いまの計画を作った頼み(直したあとに同じ条件で作り直すため) */
    planReq: null,
    /** 計算中の表示 */
    busyTimer: 0
};
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fmtT = (t) => (t == null ? '--' : new Date(t).toLocaleTimeString('ja-JP', { hour12: false }));
const mm = (sec) => `${Math.round(sec / 60)}分`;
const meters = (m) => (m >= 1000 ? `${(m / 1000).toFixed(1)}km` : `${Math.round(m)}m`);
let mapView;
// ================= 起動 =================
async function boot() {
    const { api, mock } = createApi();
    S.api = api;
    S.mock = mock;
    S.computer = new Computer(new URL('./planworker.js', import.meta.url));
    mapView = new MapView($('map'));
    mapView.onTap = onMapTap;
    mapView.onTrace = onTrace;
    mapView.onUserMove = () => $('btn-locate').classList.remove('on');
    mapView.onUserZoom = () => (S.zoomHoldUntil = Date.now() + 15000);
    mapView.onCamera = sendCam;
    mapView.onMoveEnd = () => {
        if (findLayer(S.layers.base)?.id.startsWith('photo'))
            void probeOld();
    };
    let aerialErrAt = 0;
    mapView.onAerialError = () => {
        if (Date.now() - aerialErrAt < 60_000)
            return;
        aerialErrAt = Date.now();
        toast('写真を読み込めませんでした。電波がないか、この年代の写真がない地域です。', 4000);
    };
    api.on(onNative);
    S.deviceId = (await api.kvGet('deviceId')) ?? '';
    if (!S.deviceId) {
        S.deviceId = uuid();
        await api.kvSet('deviceId', S.deviceId);
    }
    const st = await api.kvGet('settings');
    if (st) {
        const saved = JSON.parse(st);
        S.settings = { ...S.settings, ...saved };
        // 12/3: 見る側の初期値を「両側」に(左だけだと、どの道も行きと帰りの2回走る計画になっていた)。初期値のままの人だけ替える
        if ((saved.ver ?? 1) < 2) {
            if (saved.declaredSides === 'fwd-left')
                S.settings.declaredSides = 'both';
            S.settings.ver = 2;
        }
    }
    else
        S.settings.ver = 2;
    // V8 Pro は「自転車扱い」で確定(ユーザー回答)。以前の版で未設定のまま保存されていた場合も自転車扱いにそろえる
    if (S.settings.profile == null)
        S.settings.profile = 'bicycle';
    const q = new URLSearchParams(location.search);
    if (mock && q.get('demo')) {
        const { loadDemo } = await import('./demo.js');
        await loadDemo(mock, S.settings);
    }
    // 背景は最初は衛星(本人の希望 2026-12-02)。地図に重ねるハザード・土地の成り立ちは無くした
    S.layers.base = findLayer(await api.kvGet('layers.base2'))?.id ?? 'aerial';
    S.layers.overlay = null;
    S.lastOld = findLayer(await api.kvGet('layers.lastOld'))?.id ?? S.lastOld;
    S.pinMode = (await api.kvGet('pinMode')) !== '0';
    S.status = await api.getStatus();
    await loadGraph();
    await reloadAll();
    wire();
    mapView.fit();
    renderAll();
    setInterval(tick, 1000);
    // 背面にいる間(画面ロック・Googleマップ使用中)に端末が記録した分を、前面に戻った時に読み直す
    document.addEventListener('visibilitychange', () => {
        if (document.hidden)
            return;
        void (async () => {
            S.status = await S.api.getStatus();
            await reloadAll();
            renderAll();
        })();
    });
    setInterval(() => void autoSync(), 5 * 60 * 1000);
    void autoSync();
    window.__app = { S, reloadAll, recompute, renderAll, mapView: () => mapView };
}
async function loadGraph() {
    const raw = await S.api.kvGet('graph.v1');
    S.graphRaw = raw;
    if (!raw) {
        S.baseGraph = null;
        S.graph = null;
        return;
    }
    const j = JSON.parse(raw);
    S.baseGraph = graphFromOverpass(j.overpass, j.origin);
    S.proj = S.baseGraph.proj;
}
function rebuildGraphWithAux() {
    if (!S.baseGraph) {
        S.graph = null;
        S.computer?.setGraph('', null, null);
        return;
    }
    const aux = S.events
        .filter((e) => e.type === 'aux_line' && !S.cov.revoked.has(e.id))
        .map((e) => ({
        id: String(e.data['id']),
        coords: e.data['coords'],
        tags: { 'akiya:access': String(e.data['access'] ?? 'unknown'), ...(e.data['name'] ? { name: String(e.data['name']) } : {}) }
    }));
    S.graph = withAuxLines(S.baseGraph, aux);
    // 作業場所にも同じ地図を作らせる(道路データの長さ・先頭と、補助線のidで見分ける)
    const raw = S.graphRaw ?? '';
    const key = `${raw.length}:${raw.slice(0, 64)}:${raw.slice(-64)}:${aux.map((a) => a.id).join(',')}`;
    S.computer?.setGraph(key, raw ? { raw, aux } : null, S.graph);
}
/** 道順を直したときに「外した」道を覚える(次の計画からも外す)。「戻す」で取り消せる */
function learnFromEdits() {
    const set = new Set();
    const list = S.events.filter((e) => e.type === 'plan_edit' && !S.cov.revoked.has(e.id)).sort((a, b) => a.ts - b.ts);
    for (const e of list) {
        const ids = e.data['edgeIds'] ?? [];
        if (e.data['op'] === 'exclude')
            ids.forEach((id) => set.add(id));
        else if (e.data['op'] === 'restore') {
            if (e.data['all'])
                set.clear();
            else
                ids.forEach((id) => set.delete(id));
        }
    }
    S.learnedExclude = set;
}
// ================= データ読み込み =================
function dayRange() {
    if (S.dateMode === 'all')
        return null;
    const d = S.dateMode === 'today' ? new Date() : new Date(`${S.dateStr}T00:00:00`);
    const from = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    return { from, to: from + 86400000 };
}
async function reloadAll() {
    S.events = uniqueById(await S.api.getEvents());
    S.cov = reduceCoverage(S.events);
    S.props = reduceProperties(S.events, S.cov.revoked);
    rebuildGraphWithAux();
    learnFromEdits();
    S.sessions = await S.api.getSessions();
    const r = dayRange();
    // 走った道(次の計画から外す・地図で「走った」と出す)は過去の記録すべてから数える。線を出すのは「表示する日」の分だけ
    S.gaps = await S.api.getGaps({});
    S.fixesBySession.clear();
    S.showSessions = r ? new Set() : null;
    for (const s of S.sessions) {
        S.fixesBySession.set(s.sessionId, await S.api.getFixes({ sessionId: s.sessionId }));
        if (r && !((s.t1 ?? s.t0) < r.from || s.t0 > r.to))
            S.showSessions?.add(s.sessionId);
    }
    if (S.status?.state === 'recording' && S.status.sessionId)
        S.showSessions?.add(S.status.sessionId);
    recompute();
}
function recompute() {
    const g = S.graph;
    const proj = g?.proj ?? S.proj;
    if (!proj) {
        const first = [...S.fixesBySession.values()].flat()[0];
        if (first)
            S.proj = new Projection(first.lat, first.lon);
    }
    else
        S.proj = proj;
    if (g) {
        const merged = { items: [], ambiguous: [], travelled: new Map() };
        for (const [sid, fixes] of S.fixesBySession) {
            if (fixes.length < 2)
                continue;
            const gaps = S.gaps.filter((x) => x.sessionId === sid);
            let c = S.matchCache.get(sid);
            if (!c || c.n !== fixes.length || c.gapN !== gaps.length) {
                c = { n: fixes.length, gapN: gaps.length, res: matchTrack(g, fixes, gaps) };
                S.matchCache.set(sid, c);
            }
            const cs = candidatesFromMatch(g, c.res, sidesAtFactory(S.events, sid));
            merged.items.push(...cs.items);
            merged.ambiguous.push(...cs.ambiguous);
        }
        S.cand = pendingCandidates(g, merged, S.cov);
    }
    else
        S.cand = null;
    S.lastCandCalc = Date.now();
    drawMap();
}
// ================= 描画 =================
function toXY(p) {
    return S.proj.toXY(p);
}
function drawMap() {
    if (!mapView)
        return;
    syncUnderlay();
    const proj = S.proj;
    const pieces = [];
    const gapsOut = [];
    if (proj) {
        for (const [sid, fixes] of S.fixesBySession) {
            if (S.showSessions && !S.showSessions.has(sid))
                continue;
            // ナビ中は、いま走っている記録の線は描かない(走った所は道順の灰色で分かる。Google マップと同じ)
            if (S.navOn && sid === S.status?.sessionId)
                continue;
            const sp = splitTrack(fixes, S.gaps.filter((x) => x.sessionId === sid));
            for (const pc of sp.pieces)
                pieces.push({ pts: thinForDisplay(pc.pts).map(toXY), mode: pc.mode });
            for (const gp of sp.gaps)
                if (gp.reason !== 'user_paused')
                    gapsOut.push({ from: toXY(gp.from), to: toXY(gp.to), reason: gp.reason });
        }
    }
    const revisitEdges = new Set();
    if (S.graph)
        for (const r of openRevisits(S.graph, S.cov)) {
            const i = S.graph.edgeIndexById.get(r.edgeId);
            if (i != null)
                revisitEdges.add(i);
        }
    const pins = proj
        ? [...S.props.values()].filter((p) => p.lat != null && p.lon != null).map((p) => {
            const xy = toXY({ lat: p.lat, lon: p.lon });
            const k = kindInfo(p.kind);
            return { id: p.id, x: xy.x, y: xy.y, color: k ? k.color : statusColor(p.status), label: p.heatRaw ?? '', mark: k?.mark };
        })
        : [];
    mapView.setModel({
        graph: S.graph,
        cov: S.cov,
        cand: S.cand,
        track: { pieces, gaps: gapsOut },
        plan: S.plan,
        planIdx: S.tracker?.position ?? 0,
        revisitEdges,
        pins,
        me: S.me,
        selectedEdge: S.selectedEdge,
        draft: S.auxDraft ?? undefined,
        area: S.areaDraft ?? undefined,
        proposals: S.proposals.map((p, i) => ({ edges: p.edges, color: PROPOSAL_COLORS[i] ?? '#888', label: String(i + 1), at: p.center, sel: S.proposalSel === i, dim: S.proposalSel >= 0 && S.proposalSel !== i })),
        editMarks: S.flow === 'edit' ? [...[...S.editExclude].map((edge) => ({ edge, kind: 'x' })), ...[...S.editInclude].map((edge) => ({ edge, kind: 'plus' }))] : undefined,
        nav: S.navOn,
        measure: S.measure ?? undefined,
        draftPin: S.draftPin,
        layers: S.layers,
        proj: S.proj
    });
}
function renderAll() {
    renderStatus();
    renderControls();
    renderGuide();
    renderBadge();
}
function renderBadge() {
    const n = S.cand ? new Set(S.cand.items.map((i) => i.edge)).size : 0;
    $('badge-confirm').textContent = n > 0 ? String(n) : '';
}
function renderStatus() {
    const ns = S.status;
    if (!ns)
        return;
    const h = computeHealth(ns, Date.now());
    const dot = $('st-dot');
    dot.className = `dot ${ns.state === 'recording' ? 'rec' : ns.state === 'paused' ? 'pause' : 'idle'}`;
    $('st-state').textContent = ns.state === 'recording' ? '記録中' : ns.state === 'paused' ? '一時停止' : '停止中';
    $('st-mode').textContent = ns.state === 'idle' ? '' : ns.mode === 'survey' ? '調査中' : ns.mode === 'transit' ? '移動だけ' : '';
    $('st-last').textContent = `最終取得 ${fmtT(ns.lastFixT)}${h.lastFixAgeSec != null && ns.state === 'recording' ? `(${Math.round(h.lastFixAgeSec)}秒前)` : ''}`;
    $('st-acc').textContent = h.positionUncertain ? '位置不確か' : ns.lastHAcc != null ? `誤差約${Math.round(ns.lastHAcc)}m` : '';
    const unsynced = h.unsynced;
    $('st-sync').textContent = unsynced > 0 ? `端末のみ・未同期 ${unsynced}` : S.settings.syncUrl ? '同期済み' : '同期先なし(端末内のみ)';
    $('warnings').innerHTML = h.warnings.map((w) => `<div class="w ${w.level}">${esc(w.text)}</div>`).join('');
}
function renderControls() {
    const ns = S.status;
    const c = $('controls');
    const st = ns?.state ?? 'idle';
    if (st === 'idle') {
        c.innerHTML = `<button class="green" data-act="start-survey">調査開始</button><button class="gray" data-act="start-transit">移動だけ</button>`;
    }
    else if (st === 'recording') {
        const toTransit = ns?.mode === 'survey';
        c.innerHTML = `<button class="orange" data-act="pause">一時停止</button>
      <button class="${toTransit ? 'gray' : 'green'}" data-act="toggle-mode">${toTransit ? '移動だけにする' : '調査にする'}</button>
      <button class="light" data-act="photo">📷 写真</button>
      <button class="red" data-act="end">終了</button>`;
    }
    else {
        c.innerHTML = `<button class="green" data-act="resume">再開</button><button class="red" data-act="end">終了</button>`;
    }
}
function renderGuide() {
    const el = $('guide');
    const top = $('navtop');
    $('app').classList.toggle('navmode', S.navOn);
    if (!S.plan || !S.graph || S.flow) {
        el.hidden = true;
        top.hidden = true;
        return;
    }
    const g = S.graph;
    const plan = S.plan;
    if (!S.navOn || !S.tracker) {
        // 計画はあるがナビはしていない:始める・道順を見る・消す
        top.hidden = true;
        el.hidden = false;
        el.className = 'planbar';
        el.innerHTML = `<div class="pbtxt"><b>計画 約${hm(plan.estTotalSec)}</b><span>調べる道 ${meters(plan.serviceLenM)}${plan.turns ? `・曲がる${plan.turns.turns}回` : ''}</span></div>
      <button class="pbgo" data-nv="start">▶ ナビ</button><button class="pbsee" data-nv="see">道順</button><button class="pbx" data-nv="clear" aria-label="計画を消す">✕</button>`;
    }
    else {
        const gd = S.tracker.peek();
        const cur = gd.index;
        const hit = S.liveHit;
        const man = nextManeuver(g, plan, cur, hitOnStep(g, plan, cur, hit, S.raw));
        const then = thenManeuver(man);
        const bike = S.planOpts?.profile === 'bicycle';
        const roadName = (i) => {
            const st = plan.steps[i];
            if (!st)
                return '';
            const e = g.edges[st.edge];
            return e.name || HW_JA[e.highway] || '道';
        };
        const arrow = man ? (man.kind === 'uturn' ? '<span class="uturn">↶</span>' : `<svg viewBox="0 0 40 40" style="transform:rotate(${Math.round(maneuverArrowDeg(man))}deg)"><path d="M20 3 L34 20 H25 V37 H15 V20 H6 Z" fill="currentColor"/></svg>`) : '';
        const heading = man ? maneuverHeading(g, plan, man) : '';
        top.hidden = false;
        top.className = gd.offRoute ? 'off' : '';
        top.innerHTML = gd.offRoute
            ? '<div class="ntop"><div class="nar">!</div><div class="ntx"><div class="nd">予定の道から外れています</div><div class="nm">いまの場所から引き直しています…</div></div></div>'
            : `<div class="ntop">${man ? `<div class="nar">${arrow}</div>` : ''}<div class="ntx">
        ${man ? `<div class="nd">${esc(navDist(man.distM))}${man.kind === 'arrive' ? 'で' : '先'}</div><div class="nm">${esc(maneuverText(man, bike))}</div>` : `<div class="nm">${esc(roadName(cur))}を進む</div>`}
        ${heading ? `<div class="nh">${esc(heading)}</div>` : ''}</div></div>
        ${then ? `<div class="nthen">その先すぐ ${esc(maneuverText(then, bike))}</div>` : ''}`;
        const rem = remainingTotalSec(plan, cur);
        const remM = plan.steps.slice(cur).reduce((t, st) => t + st.len, 0);
        const end = new Date(Date.now() + rem * 1000);
        const nv = S.settings.navView ?? 'heading';
        const voice = S.settings.navVoice !== false;
        el.hidden = false;
        el.className = 'navbar';
        el.innerHTML = `<div class="nbinfo"><b>${esc(hm(rem))}</b><span>${meters(remM)}・終わり ${end.getHours()}:${String(end.getMinutes()).padStart(2, '0')}</span><span class="nbroad">いま: ${esc(roadName(cur))}</span></div>
      <button class="nbbtn" data-nv="${nv === 'north' ? 'heading' : 'north'}">${nv === 'north' ? '北が上' : '進む向き'}</button>
      <button class="nbbtn" data-nv="voice">${voice ? '🔊' : '🔇'}</button>
      <button class="nbend" data-nv="stop">終了</button>`;
    }
    el.querySelectorAll('[data-nv]').forEach((b) => b.addEventListener('click', () => {
        const v = b.dataset['nv'];
        if (v === 'start')
            void startNav();
        else if (v === 'see')
            openRouteConfirm();
        else if (v === 'clear') {
            clearPlan();
            toast('計画を消しました');
        }
        else if (v === 'stop')
            askStopNav();
        else if (v === 'voice') {
            S.settings.navVoice = S.settings.navVoice === false;
            void saveSettings();
            if (S.settings.navVoice)
                void S.api.speak('声の案内をオンにしました').catch(() => { });
        }
        else {
            S.settings.navView = v;
            void saveSettings();
            mapView.setFollow(true);
            $('btn-locate').classList.add('on');
            updateNavView();
            toast(v === 'north' ? '北が上の地図にしました' : '進む向きが上の地図にしました', 1500);
        }
        renderGuide();
    }));
}
/** ナビの終了:記録も終えるか選ぶ */
function askStopNav() {
    const rec = S.status?.state && S.status.state !== 'idle';
    modal(`<h3>ナビを終わりますか？</h3>
    <p class="muted">${rec ? '調査の記録も終えると、走った道が「確認」に出ます。' : ''}道順は残ります(下の帯の ✕ で消せます)。</p>
    ${rec ? '<div class="row"><button class="btn primary" data-m="all">ナビと記録を終える</button></div>' : ''}
    <div class="row"><button class="btn" data-m="nav">ナビだけ終える</button><button class="btn" data-m="cancel">続ける</button></div>`, {
        all: async () => {
            closeModal();
            stopNav();
            await onAct('end');
        },
        nav: () => {
            closeModal();
            stopNav();
        }
    });
}
/** 残りの所要時間の目安(計画全体の所要時間を、残りの道の長さで割り振る。観察・曲がりの時間も含む) */
function remainingTotalSec(plan, idx) {
    const total = plan.steps.reduce((t, s) => t + s.len, 0);
    if (total <= 0)
        return 0;
    const rest = plan.steps.slice(idx).reduce((t, s) => t + s.len, 0);
    return (plan.estTotalSec * rest) / total;
}
/** 曲がり角までの距離の言い方(近いほど細かく) */
function navDist(m) {
    if (m >= 1000)
        return `${(m / 1000).toFixed(1)}km`;
    if (m >= 100)
        return `${Math.round(m / 10) * 10}m`;
    return `${Math.max(0, Math.round(m / 5) * 5)}m`;
}
/** m で曲がったあと、すぐ(30m 以内に)また曲がるなら、その曲がり角(距離は m の曲がり角から) */
function thenManeuver(m) {
    if (!m || !S.plan || !S.graph || m.kind === 'arrive' || m.kind === 'walk' || m.kind === 'ride')
        return null;
    const t = nextManeuver(S.graph, S.plan, m.stepIndex, null);
    return t && t.kind !== 'arrive' && t.distM <= 30 ? t : null;
}
// ================= ナビ(計画で回る) =================
async function startNav() {
    if (!S.plan || !S.graph)
        return;
    // 計画を見ていた途中(案を選んでいたなど)から始めたときも、ナビ用の位置の追いかけを作り直す
    if (!S.tracker)
        applyPlan(S.plan);
    setFlow(null);
    S.navOn = true;
    S.announcer.reset();
    S.wasOffRoute = false;
    S.zoomHoldUntil = 0;
    void S.api.setNav(S.settings.navPrecise !== false, true).catch(() => { });
    // 位置は記録中だけ届く。記録していなければ、調査の記録も始める
    if (S.status?.state === 'idle') {
        await startSession('survey');
        toast('ナビのために、調査の記録も始めました');
    }
    if (S.status?.sessionId)
        S.navSessions.add(S.status.sessionId);
    mapView.setFollow(true);
    $('btn-locate').classList.add('on');
    if (S.me)
        mapView.centerOn(S.me.x, S.me.y);
    else
        toast('いまの場所を探しています…', 2500);
    // Google マップのように、ナビを始めたら寄って、進む向きを上にする
    mapView.zoomTo(3.2);
    updateNavView();
    renderGuide();
    drawMap();
    const g = S.graph;
    const man = nextManeuver(g, S.plan, S.tracker?.position ?? 0, null);
    const first = man ? `${navDist(man.distM)}先、${maneuverText(man, S.planOpts?.profile === 'bicycle')}` : '';
    say(`ナビを始めます。約${hm(S.plan.estTotalSec)}の道順です。${first}`, 'turn');
}
function stopNav() {
    S.navOn = false;
    S.snapBearing = null;
    void S.api.setNav(false, false).catch(() => { });
    setTilt(false);
    mapView.followLead = 0;
    mapView.setUpBearing(null);
    updateMe();
    renderGuide();
    drawMap();
}
/** 画面の「いまの場所」と向きを作り直す(なめらか化した点。ナビ中で迷いがなければ計画の道に吸い付ける) */
function updateMe() {
    const r = S.raw;
    if (!r)
        return;
    const f = S.posF.at(r.t) ?? { x: r.x, y: r.y };
    let p = f;
    S.snapBearing = null;
    if (S.navOn && S.plan && S.graph && S.tracker) {
        const g = S.graph;
        const st = S.plan.steps[S.tracker.position];
        const sn = snapToStep(g, st, S.liveHit, r.hAcc, f, (fr) => stepBearing(g, st, fr));
        if (sn) {
            p = sn.p;
            S.snapBearing = sn.bearing;
        }
    }
    // 自分の印の矢印は、吸い付けても計画の向きにはしない(逆に走っている時に分かるように)
    S.me = { x: p.x, y: p.y, hAcc: r.hAcc, course: S.head.value };
}
/** 声と振動(設定でオフなら言わない) */
function say(text, kind) {
    void S.api.haptic(kind).catch(() => { });
    if (S.settings.navVoice !== false)
        void S.api.speak(text).catch(() => { });
}
/** ナビ中、位置が届くたびに:声の案内・外れたときの知らせ・自動の拡大 */
function navTick(offRoute) {
    if (!S.navOn || !S.plan || !S.graph || !S.tracker)
        return;
    const g = S.graph;
    const cur = S.tracker.position;
    const hit = S.liveHit;
    const man = nextManeuver(g, S.plan, cur, hitOnStep(g, S.plan, cur, hit, S.raw));
    const bicycle = S.planOpts?.profile === 'bicycle';
    if (offRoute && !S.wasOffRoute)
        say('道を外れました。いまの場所から引き直します', 'warn');
    S.wasOffRoute = offRoute;
    if (!offRoute) {
        const t = S.announcer.update(man, S.posF.speed, bicycle, thenManeuver(man), S.raw?.hAcc ?? null);
        if (t)
            say(t, t.startsWith('まもなく') ? 'near' : 'turn');
    }
    if (Date.now() > S.zoomHoldUntil && mapView.following && (S.settings.navView ?? 'heading') === 'heading') {
        mapView.zoomTo(autoZoomScale($('map').clientHeight || 600, S.posF.speed, man ? man.distM : null));
    }
}
/** 斜め後ろから見る表示(CSS で地図を傾ける) */
function setTilt(on) {
    const w = $('mapwrap');
    if (w.classList.contains('tilt') === on)
        return;
    w.classList.toggle('tilt', on);
    mapView.maxDpr = on ? 2 : 3;
    syncUnderlay();
    mapView.relayout();
}
/**
 * 「衛星」は、iPhone では Apple の衛星写真(端末の地図)を地図の下に敷く。国土地理院の写真(1画素 約50cm)より細かく、
 * 家を1軒ずつ見分けやすい(本人 2026-12-03「グーグルマップの衛星は物件がどれかわかりやすい」)。
 * パソコンのデモ・ナビで斜めにしている間・昔の写真・地図のときは、今までどおり国土地理院の画像を描く。
 */
function syncUnderlay() {
    const on = useNativeSat(S.layers.base, S.api.kind === 'ios', !!S.proj, $('mapwrap').classList.contains('tilt'));
    if (mapView.underlay === on)
        return;
    mapView.underlay = on;
    document.documentElement.classList.toggle('nsat', on);
    if (!on) {
        sendCam(NATIVE_OFF);
        mapView.setMaxScale(40);
    }
    renderCredit();
}
function sendCam(c) {
    const k = camKey(c);
    if (k === S.camKey)
        return;
    S.camKey = k;
    S.api.mapCam(c);
}
function renderCredit() {
    const base = findLayer(S.layers.base);
    const credit = mapView?.underlay ? '衛星写真：Apple マップ' : base?.credit;
    $('credit').textContent = [credit, '© OpenStreetMap contributors (ODbL)'].filter(Boolean).join(' / ');
}
/** ナビの見え方を、いまの場所と進む向きに合わせる */
function updateNavView() {
    if (!S.navOn || !S.plan || !S.graph || !S.tracker)
        return;
    if ((S.settings.navView ?? 'heading') !== 'heading') {
        setTilt(false);
        mapView.followLead = 0;
        mapView.setUpBearing(null);
        return;
    }
    setTilt(true);
    // 斜め後ろから見るときは、傾けた地図の作り(真ん中が画面の下のほう)で、自分の印が下に来て前の道が広く見える
    mapView.followLead = 0;
    const g = S.graph;
    const st = S.plan.steps[S.tracker.position];
    // 画面の上:計画の道に乗っていれば道の向き、それ以外は向き(動いている時は GPS、止まっている時は方位磁針)
    let b = null;
    if (S.snapBearing != null)
        b = S.snapBearing;
    else if (S.head.value != null)
        b = S.head.value;
    else if (st)
        b = stepBearing(g, st, st.dir === 1 ? 0 : 1);
    if (b != null)
        mapView.setUpBearing(b);
}
function toast(msg, ms = 2800) {
    const t = $('toast');
    t.textContent = msg;
    t.hidden = false;
    setTimeout(() => (t.hidden = true), ms);
}
function modal(html, handlers) {
    const m = $('modal');
    m.hidden = false;
    m.innerHTML = `<div class="box">${html}</div>`;
    m.querySelectorAll('[data-m]').forEach((b) => b.addEventListener('click', async () => {
        const k = b.dataset['m'];
        if (k === 'cancel') {
            closeModal();
            return;
        }
        const vals = {};
        m.querySelectorAll('[name]').forEach((el) => {
            vals[el.name] = el.value;
        });
        await handlers[k]?.(vals);
    }));
}
function closeModal() {
    $('modal').hidden = true;
    $('modal').innerHTML = '';
}
const val = (v, name) => v[name] ?? '';
// ================= 記録の操作 =================
async function commit(events) {
    await S.api.appendEvents(events);
    S.events = uniqueById([...S.events, ...events]);
    S.cov = reduceCoverage(S.events);
    S.props = reduceProperties(S.events, S.cov.revoked);
    rebuildGraphWithAux();
    learnFromEdits();
    recompute();
    S.status = await S.api.getStatus();
    renderAll();
}
/** 同じIDのイベントは1件だけ残す(再送・再読込で二重に数えない) */
function uniqueById(list) {
    const seen = new Set();
    return list.filter((e) => (seen.has(e.id) ? false : (seen.add(e.id), true)));
}
const mk = (type, data) => ({ id: uuid(), ts: Date.now(), dev: S.deviceId, type, data });
async function startSession(mode) {
    if (!S.graph)
        toast('道路データが未取込です。軌跡は記録できますが、道路の確認はできません。', 4500);
    const sid = `S-${new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}-${uuid().slice(0, 4)}`;
    try {
        S.status = await S.api.startSession(sid, mode);
    }
    catch (e) {
        toast(`記録を始められませんでした: ${e instanceof Error ? e.message : e}`, 6000);
        S.status = await S.api.getStatus();
        renderAll();
        return;
    }
    await commit([mk('session_start', { sessionId: sid, mode }), mk('session_sides', { sessionId: sid, declaredSides: S.settings.declaredSides })]);
    if (S.status.auth === 'whenInUse')
        void S.api.requestAlways().then((s) => (S.status = s));
    S.fixesBySession.set(sid, []);
    S.showSessions?.add(sid);
    mapView.setFollow(true);
    $('btn-locate').classList.add('on');
}
async function onAct(act) {
    const ns = S.status;
    switch (act) {
        case 'start-survey':
            return startSession('survey');
        case 'start-transit':
            return startSession('transit');
        case 'pause':
            S.status = await S.api.pause();
            await commit([mk('session_pause', { sessionId: ns?.sessionId })]);
            recompute();
            return;
        case 'resume':
            S.status = await S.api.resume();
            await commit([mk('session_resume', { sessionId: ns?.sessionId })]);
            return;
        case 'end': {
            const sid = ns?.sessionId ?? null;
            if (S.navOn)
                stopNav();
            S.status = await S.api.end();
            await commit([mk('session_end', { sessionId: sid })]);
            await reloadAll();
            renderAll();
            const n = S.cand ? new Set(S.cand.items.map((i) => i.edge)).size : 0;
            if (sid && S.navSessions.has(sid) && S.plan && S.graph)
                await showRunReview(sid);
            else if (n > 0)
                toast(`調査中に通った ${n} 区間が確認待ちです。「確認」から確認済みにできます。`, 5000);
            return;
        }
        case 'toggle-mode': {
            const next = ns?.mode === 'survey' ? 'transit' : 'survey';
            S.status = await S.api.setMode(next);
            await commit([mk('session_mode', { sessionId: ns?.sessionId, mode: next })]);
            return;
        }
        case 'photo':
            // ピンを打っていればその場所、無ければ今いる場所で登録する
            return captureAndRegister(S.draftPin && S.proj ? S.proj.toLL(S.draftPin) : null);
    }
}
/** 今日の回り方(ナビを使った記録の終わりに出す) */
async function showRunReview(sid) {
    const g = S.graph;
    const plan = S.plan;
    const fixes = S.fixesBySession.get(sid) ?? [];
    const gaps = S.gaps.filter((x) => x.sessionId === sid);
    if (fixes.length < 10)
        return;
    const m = S.matchCache.get(sid)?.res ?? matchTrack(g, fixes, gaps);
    const r = reviewRun(g, plan, m.chains, fixes, gaps);
    const before = S.settings.speedLearned ?? null;
    let learned = '';
    if (S.settings.learnSpeed) {
        const next = learnSpeed(before, r);
        if (next !== before) {
            S.settings.speedLearned = next;
            await saveSettings();
            learned = `次の計画の速さを 時速${kmh(before ?? PROFILE_SPEED.bicycle)} → ${kmh(next ?? 0)} にしました。`;
        }
        else
            learned = '今回は走った時間が短いので、計画の速さは変えていません。';
    }
    // 回り方の結果を記録に残す(管理表・あとでの見直し用。数字だけ)
    await commit([mk('run_review', { sessionId: sid, planLenM: Math.round(r.planLenM), doneLenM: Math.round(r.doneLenM), elapsedSec: Math.round(r.elapsedSec), movingSec: Math.round(r.movingSec), stoppedSec: Math.round(r.stoppedSec), gapSec: Math.round(r.gapSec), estSec: Math.round(r.estSec), medianSpeed: r.medianSpeed })]);
    // 見積もりは、走った分だけ(途中で終えた回でも比べられるように)
    const estDone = r.estSec * r.doneRatio;
    const diff = r.elapsedSec - estDone;
    modal(`<h3>今日の回り方</h3>
    <div class="kv"><b>計画の道を走った割合</b><span>${Math.round(r.doneRatio * 100)}%(${meters(r.doneLenM)} / ${meters(r.planLenM)})</span>
    <b>かかった時間</b><span>${mm(r.elapsedSec)}(走った分の見積もり ${mm(estDone)}・${diff >= 0 ? `${mm(diff)} 長い` : `${mm(-diff)} 短い`})</span>
    <b>走っていた</b><span>${mm(r.movingSec)}${r.medianSpeed ? `(ふだんの速さ 時速${kmh(r.medianSpeed)})` : ''}</span>
    <b>止まっていた</b><span>${mm(r.stoppedSec)}(信号・観察・撮影・休憩など)</span>
    ${r.gapSec >= 30 ? `<b>記録が途切れた</b><span>${mm(r.gapSec)}(この間の道は数えていません)</span>` : ''}
    ${r.turnSec > 0 ? `<b>計画で見込んだ曲がりの時間</b><span>${mm(r.turnSec)}</span>` : ''}</div>
    ${learned ? `<p class="muted">${esc(learned)}</p>` : `<p class="muted">設定の「実際の速さで計画を直す」をオンにすると、次の計画の速さに少しずつ入れます。</p>`}
    <div class="row"><button class="btn primary" data-m="cancel">閉じる</button></div>`, {});
}
let lastHeadDrawn = null;
const kmh = (ms) => `${(ms * 3.6).toFixed(1)}km`;
function onNative(type, payload) {
    if (type === 'heading') {
        const h = payload;
        S.head.onCompass(h.deg, h.acc, h.t);
        // 描き直しは向きが3度以上変わった時だけ(1秒に5回届くため)
        const v = S.head.value;
        if (v == null || (lastHeadDrawn != null && Math.abs(((v - lastHeadDrawn + 540) % 360) - 180) < 3))
            return;
        lastHeadDrawn = v;
        if (S.raw) {
            updateMe();
            if (S.navOn && S.snapBearing == null)
                updateNavView();
            drawMap();
        }
        return;
    }
    if (type === 'satClamp') {
        // 端末の衛星写真がそれ以上寄れない:画面の地図もそこで止める(ピンと写真がずれないように)
        const m = Number(payload.maxScale);
        if (mapView.underlay && Number.isFinite(m) && m > 0)
            mapView.setMaxScale(m);
        return;
    }
    if (type === 'status') {
        S.status = payload;
        renderStatus();
        renderControls();
    }
    else if (type === 'fix') {
        const f = payload;
        const arr = S.fixesBySession.get(f.sessionId) ?? [];
        if (!S.fixesBySession.has(f.sessionId))
            S.fixesBySession.set(f.sessionId, arr);
        arr.push(f);
        if (!S.proj)
            S.proj = new Projection(f.lat, f.lon);
        const p = S.proj.toXY(f);
        const courseAcc = payload.courseAcc ?? null;
        S.raw = { x: p.x, y: p.y, hAcc: f.hAcc, t: f.t };
        S.posF.update({ t: f.t, x: p.x, y: p.y, hAcc: f.hAcc, speed: f.speed, course: f.course });
        S.head.onFix(f.speed, f.course, courseAcc, f.t);
        if (S.graph) {
            if (!S.live)
                S.live = new LiveMatcher(S.graph);
            // 今いる道・計画の位置・外れの判断は、なめらか化する前の生の点で行う
            const hit = S.live.update(p, f.hAcc);
            S.liveHit = hit;
            if (S.tracker) {
                // 進む向きは GPS の向きが確かな時だけ渡す(行き帰りの見分けに使う)
                const travel = S.head.source === 'gps' && f.speed != null && f.speed >= 1.5 ? f.course : null;
                const gd = S.tracker.update(hit, travel, p, f.hAcc);
                updateMe();
                navTick(gd.offRoute);
                if (gd.offRoute && S.planOpts && Date.now() - lastReplan > 20000)
                    void replan(true);
                renderGuide();
                updateNavView();
            }
            else
                updateMe();
        }
        else
            updateMe();
        if (Date.now() - S.lastCandCalc > 60000)
            recompute();
        else
            drawMap();
    }
}
function tick() {
    renderStatus();
}
// ================= 地図のタップ =================
function onMapTap(t) {
    if (S.measure) {
        if (t.kind !== 'pin') {
            S.measure.push({ x: t.x, y: t.y });
            drawMap();
            renderMeasureBar();
        }
        return;
    }
    if (S.areaDraft) {
        if (t.kind !== 'pin') {
            S.areaDraft.push({ x: t.x, y: t.y });
            drawMap();
            renderAreaBar();
        }
        return;
    }
    if (S.auxDraft) {
        if (t.kind !== 'pin') {
            S.auxDraft.push({ x: t.x, y: t.y });
            drawMap();
            renderAuxBar();
        }
        return;
    }
    if (S.flow === 'edit') {
        if (t.kind === 'edge')
            toggleEditEdge(t.edge);
        return;
    }
    if (S.flow === 'proposals') {
        if (t.kind === 'edge') {
            const i = S.proposals.findIndex((p) => p.edges.includes(t.edge));
            if (i >= 0)
                selectProposal(i);
        }
        return;
    }
    if (S.flow === 'start' || S.flow === 'confirm')
        return;
    if (S.pickCb) {
        const cb = S.pickCb;
        S.pickCb = null;
        if (t.kind !== 'pin')
            cb(t.x, t.y);
        return;
    }
    if (t.kind === 'pin')
        return openPropSheet(t.id);
    // ピンを打つモード:タップした所にピンを置く(打ち直すたびに動く)。登録は右下のボタンで
    if (S.pinMode) {
        S.draftPin = { x: t.x, y: t.y };
        S.selectedEdge = null;
        closeSheet();
        drawMap();
        renderPinBar();
        return;
    }
    if (t.kind === 'edge') {
        S.selectedEdge = t.edge;
        drawMap();
        openEdgeSheet(t.edge);
    }
    else {
        S.selectedEdge = null;
        drawMap();
        closeSheet();
    }
}
// ================= 距離を測る(間口・道幅の目安) =================
function startMeasure() {
    if (S.measure)
        return endMeasure();
    if (S.auxDraft || S.areaDraft)
        return toast('いまの操作(道の追加・範囲の登録)を終えてから測ってください');
    if (!S.proj)
        return toast('先に道路データかピンを取り込んでください');
    S.measure = [];
    $('panel').hidden = true;
    $('btn-measure').classList.add('on');
    drawMap();
    renderMeasureBar();
}
function endMeasure() {
    S.measure = null;
    $('sheet').hidden = true;
    $('btn-measure').classList.remove('on');
    drawMap();
}
function renderMeasureBar() {
    const sh = $('sheet');
    const d = S.measure;
    if (!d)
        return;
    const len = pathLength(d);
    sh.hidden = false;
    sh.innerHTML = `<h3 style="margin:0 0 6px">距離を測る ${d.length >= 2 ? `<span style="font-size:22px">${fmtLen(len)}</span>` : ''}</h3>
    <div class="muted">測りたい所の端から端へ、地図を順にタップしてください(いま ${d.length}点)。拡大して、衛星の写真の上で測ると正確です。写真のずれがあるので 0.5〜1m ほどの誤差がある目安です。</div>
    <div class="row"><button class="btn" data-a="m-undo" ${d.length ? '' : 'disabled'}>1点戻す</button><button class="btn" data-a="m-clear" ${d.length ? '' : 'disabled'}>やり直す</button><button class="btn danger" data-a="m-end">終わる</button></div>
    ${d.length >= 2 ? '<div class="row"><button class="btn sm" data-a="m-front">近くの案件の間口にする</button><button class="btn sm" data-a="m-road">近くの案件の道幅にする</button></div>' : ''}`;
    sh.querySelector('[data-a="m-undo"]')?.addEventListener('click', () => {
        S.measure?.pop();
        drawMap();
        renderMeasureBar();
    });
    sh.querySelector('[data-a="m-clear"]')?.addEventListener('click', () => {
        S.measure = [];
        drawMap();
        renderMeasureBar();
    });
    sh.querySelector('[data-a="m-end"]')?.addEventListener('click', endMeasure);
    const toProp = (field, name) => {
        const proj = S.proj;
        const mid = pathMidpoint(d);
        if (!proj || !mid)
            return;
        const items = [...S.props.values()].filter((p) => p.lat != null && p.lon != null).map((p) => ({ p, ...proj.toXY({ lat: p.lat, lon: p.lon }) }));
        const hit = nearestTo(items, mid, 60);
        if (!hit)
            return toast('測った所から60m以内に案件がありません');
        const v = toFieldMeters(len);
        modal(`<h3>${esc(name)}を入れます</h3><p>案件 <b>${esc(hit.p.caseNo ?? '案件番号なし')}</b>(${esc(hit.p.address ?? '')})の${esc(name)}を <b>${v}m</b> にします。</p>
      ${hit.p[field] != null ? `<p class="muted">いまの値 ${hit.p[field]}m を置き換えます。</p>` : ''}
      <div class="row"><button class="btn primary" data-m="ok">入れる</button><button class="btn" data-m="cancel">やめる</button></div>`, {
            ok: async () => {
                closeModal();
                await commit([mk('property_upsert', { id: hit.p.id, source: 'manual', fields: { [field]: v } })]);
                toast(`${hit.p.caseNo ?? '案件'}の${name}を${v}mにしました`);
            }
        });
    };
    sh.querySelector('[data-a="m-front"]')?.addEventListener('click', () => toProp('frontageM', '間口'));
    sh.querySelector('[data-a="m-road"]')?.addEventListener('click', () => toProp('roadWidthM', '前の道の幅'));
}
// ================= 地図にない道の追加(補助線) =================
function startAux() {
    if (!S.graph || !S.proj)
        return toast('先に道路データを取り込んでください');
    S.auxDraft = [];
    $('panel').hidden = true;
    renderAuxBar();
}
function renderAuxBar() {
    const sh = $('sheet');
    const d = S.auxDraft;
    if (!d)
        return;
    sh.hidden = false;
    sh.innerHTML = `<h3 style="margin:0 0 6px">地図にない道を追加</h3>
    <div class="muted">道の形に沿って、地図を順にタップしてください(いま ${d.length}点)。既存の道の端の近くをタップすると、つながります。</div>
    <div class="row"><button class="btn primary" data-a="aux-done" ${d.length >= 2 ? '' : 'disabled'}>この道を追加</button><button class="btn" data-a="aux-undo" ${d.length ? '' : 'disabled'}>1点戻す</button><button class="btn danger" data-a="aux-cancel">やめる</button></div>`;
    sh.querySelector('[data-a="aux-undo"]')?.addEventListener('click', () => {
        S.auxDraft?.pop();
        drawMap();
        renderAuxBar();
    });
    sh.querySelector('[data-a="aux-cancel"]')?.addEventListener('click', () => {
        S.auxDraft = null;
        sh.hidden = true;
        drawMap();
    });
    sh.querySelector('[data-a="aux-done"]')?.addEventListener('click', () => {
        const pts = S.auxDraft;
        modal(`<h3>この道の情報</h3>
      <div class="row"><label>名前</label><input type="text" name="name" placeholder="例: ○○さん裏の私道(任意)"></div>
      <div class="row"><label>通れるもの</label><select name="access"><option value="unknown">不明(歩きなら可。車は要確認)</option><option value="walk">徒歩のみ</option><option value="all">車・バイクも通れる</option></select></div>
      <div class="muted">地図(OpenStreetMap)に無い道を、この端末の記録として追加します。OpenStreetMap自体は変更しません。</div>
      <div class="row"><button class="btn primary" data-m="ok">追加する</button><button class="btn" data-m="cancel">戻る</button></div>`, {
            ok: async (v) => {
                closeModal();
                const proj = S.proj;
                const coords = pts.map((p) => proj.toLL(p));
                S.auxDraft = null;
                sh.hidden = true;
                await commit([mk('aux_line', { id: uuid(), coords, access: val(v, 'access'), name: val(v, 'name') })]);
                toast('道を追加しました。調査の対象になります。');
            }
        });
    });
}
function closeSheet() {
    $('sheet').hidden = true;
    S.selectedEdge = null;
    drawMap();
}
function pickOnMap(msg, cb) {
    closeModal();
    $('panel').hidden = true;
    S.pickCb = cb;
    toast(msg, 5000);
}
// ================= 区間の詳細 =================
function openEdgeSheet(ei) {
    const g = S.graph;
    if (!g)
        return;
    const e = g.edges[ei];
    const v = edgeView(g, S.cov, e, S.cand ?? undefined);
    const cov = S.cov.edges.get(e.id);
    const prof = S.settings.profile;
    const acc = evalAccess(e.tags, prof ?? 'bicycle');
    const accText = (a) => (a === 'yes' ? '可' : a === 'no' ? '不可' : '要確認');
    const vis = { untouched: '未調査', candidate: '確認候補あり(未確認)', partial: '一部確認済み', done: '両側確認済み', revisit: 'あとで戻る', excluded: '除外' };
    const hist = edgeHistory(S.events, e.id);
    const rv = cov?.revisits.map((r) => `<span class="tag o">${esc(REVISIT_JA[r.reason])}${r.side === 'both' ? '' : `(${r.side === 'L' ? '左' : '右'})`}</span>`).join('') ?? '';
    const sh = $('sheet');
    sh.hidden = false;
    sh.innerHTML = `<button class="close" data-a="close">閉じる</button>
    <h3 style="margin:0 60px 6px 0">${esc(e.name || HW_JA[e.highway] || '道')} <span class="muted">${meters(e.len)}</span></h3>
    <div class="kv"><b>状態</b><span>${esc(vis[v.visual])} ${rv}${v.excludedReason ? ` <span class="tag r">${esc(v.excludedReason)}</span>` : ''}</span>
    <b>確認済み</b><span>左 ${Math.round(v.sideRatio.L * 100)}% / 右 ${Math.round(v.sideRatio.R * 100)}% <span class="muted">(区間の向きを基準にした左右)</span></span>
    <b>通行(${esc(prof ? PROFILE_LABELS[prof] : '徒歩')})</b><span>順方向 ${accText(acc.fwd)} / 逆方向 ${accText(acc.bwd)} <span class="muted">${esc(acc.reasons.join('・'))}</span></span>
    <b>出どころ</b><span class="muted">${esc(e.id)}</span></div>
    <div class="row"><button class="btn primary" data-a="manual">確認済みにする(記憶・範囲)</button><button class="btn" data-a="later">あとで戻る</button></div>
    <div class="row"><button class="btn danger" data-a="blocked">通行不可</button><button class="btn danger" data-a="no_entry">立入不可</button><button class="btn" data-a="out_of_scope">今回の対象外</button>${cov?.status ? '<button class="btn" data-a="clear">除外を解除</button>' : ''}</div>
    ${hist.length ? `<div class="muted" style="margin-top:8px">履歴</div><div class="list">${hist.map((h) => `<div class="item">${esc(new Date(h.ts).toLocaleString('ja-JP'))} ${esc(h.summary)} ${h.revoked ? '<span class="tag">取消済み</span>' : h.type !== 'revoke' ? `<button class="btn sm" data-a="revoke" data-id="${esc(h.id)}">取り消す</button>` : ''}</div>`).join('')}</div>` : ''}`;
    sh.querySelectorAll('[data-a]').forEach((b) => b.addEventListener('click', () => void onEdgeAction(ei, b.dataset['a'], b.dataset['id'])));
}
async function onEdgeAction(ei, a, id) {
    const g = S.graph;
    const e = g.edges[ei];
    if (a === 'close')
        return closeSheet();
    if (a === 'revoke' && id) {
        modal(`<h3>取り消しますか</h3><div class="row"><label>理由</label><input type="text" name="reason" placeholder="例: 勘違いだった"></div><div class="row"><button class="btn primary" data-m="ok">取り消す</button><button class="btn" data-m="cancel">やめる</button></div>`, {
            ok: async (r) => {
                closeModal();
                await commit([mk('revoke', { targetId: id, reason: val(r, 'reason') })]);
                openEdgeSheet(ei);
            }
        });
        return;
    }
    if (a === 'clear') {
        await commit([mk('edge_status', { edge: e.id, status: 'clear', reason: '' })]);
        return openEdgeSheet(ei);
    }
    if (a === 'blocked' || a === 'no_entry' || a === 'out_of_scope') {
        const title = a === 'blocked' ? '通行不可にする' : a === 'no_entry' ? '立入不可にする' : '今回の対象外にする';
        modal(`<h3>${title}</h3><div class="row"><label>理由</label><input type="text" name="reason" placeholder="例: 工事中・私有地・行き止まり"></div><div class="row"><button class="btn primary" data-m="ok">記録する</button><button class="btn" data-m="cancel">やめる</button></div>`, {
            ok: async (r) => {
                closeModal();
                await commit([mk('edge_status', { edge: e.id, status: a, reason: val(r, 'reason') || title })]);
                openEdgeSheet(ei);
                if (S.plan && a !== 'out_of_scope') {
                    await replan(false);
                    toast('通行不可を反映して、残りの経路を再計算しました。');
                }
            }
        });
        return;
    }
    if (a === 'later') {
        modal(`<h3>あとで戻る</h3><div class="row"><label>理由</label><select name="reason">${Object.keys(REVISIT_JA).map((k) => `<option value="${k}">${REVISIT_JA[k]}</option>`).join('')}</select></div>
      <div class="row"><label>どちら側</label><select name="side"><option value="both">両側/全体</option><option value="L">左側(区間の向き基準)</option><option value="R">右側(区間の向き基準)</option></select></div>
      <div class="row"><label>メモ</label><input type="text" name="note"></div><div class="row"><button class="btn primary" data-m="ok">残す</button><button class="btn" data-m="cancel">やめる</button></div>`, {
            ok: async (r) => {
                closeModal();
                await commit([mk('revisit', { edge: e.id, side: val(r, 'side'), reason: val(r, 'reason'), s: 0, e: 1, note: val(r, 'note') })]);
                openEdgeSheet(ei);
            }
        });
        return;
    }
    if (a === 'manual') {
        modal(`<h3>確認済みにする(GPSの根拠なし)</h3><p class="muted">過去に見て回った記憶など、GPSの記録がない場合に、根拠と精度を残して追加します。</p>
      <div class="row"><label>根拠</label><select name="basis"><option value="memory">記憶による手動登録</option><option value="approx_area">おおよその範囲</option><option value="field">現地で目視</option></select></div>
      <div class="row"><label>どちら側</label><select name="side"><option value="both">両側</option><option value="L">左側(区間の向き基準)</option><option value="R">右側(区間の向き基準)</option></select></div>
      <div class="row"><label>範囲(%)</label><input type="number" name="s" value="0" min="0" max="100"><span>〜</span><input type="number" name="e" value="100" min="0" max="100"></div>
      <div class="row"><label>誤差(m)</label><input type="number" name="acc" placeholder="わかれば"></div>
      <div class="row"><label>メモ</label><input type="text" name="note"></div>
      <div class="row"><button class="btn primary" data-m="ok">追加する</button><button class="btn" data-m="cancel">やめる</button></div>`, {
            ok: async (r) => {
                closeModal();
                const acc = val(r, 'acc');
                await commit([mk('inspect_manual', { edge: e.id, side: val(r, 'side'), s: Number(val(r, 's')) / 100, e: Number(val(r, 'e')) / 100, basis: val(r, 'basis'), accuracyM: acc ? Number(acc) : undefined, note: val(r, 'note') })]);
                openEdgeSheet(ei);
            }
        });
    }
}
// ================= 確認(調査中に通った区間をまとめて確認済みへ) =================
function openConfirm() {
    const g = S.graph;
    const p = $('panel');
    p.hidden = false;
    if (!g || !S.cand) {
        p.innerHTML = `<button class="close" data-a="close">閉じる</button><h2>確認</h2><p>道路データが未取込のため、確認できる区間がありません。「設定」から道路データを取り込んでください。</p>`;
        bindPanel(p);
        return;
    }
    const byEdge = new Map();
    for (const c of S.cand.items) {
        const x = byEdge.get(c.edge) ?? { L: 0, R: 0 };
        x[c.side] += (c.e - c.s) * g.edges[c.edge].len;
        byEdge.set(c.edge, x);
    }
    const amb = [...new Set(S.cand.ambiguous.map((a) => a.edge))];
    const total = [...byEdge.keys()].reduce((t, e) => t + g.edges[e].len, 0);
    const sm = coverageSummary(g, S.cov);
    p.innerHTML = `<button class="close" data-a="close">閉じる</button><h2>確認</h2>
    <p>調査中に通った道は「確認候補」として自動で溜まります(移動だけの区間は含みません)。外観を見終えた区間を、休憩時や終了時にまとめて確認済みにします。</p>
    <p><b>確認候補 ${byEdge.size}区間(約${meters(total)})</b><br><span class="muted">見る側の設定: ${esc(sidesLabel(S.settings.declaredSides))} / 対象道路の確認率 ${Math.round(sm.ratio * 100)}%${sm.ratio - sm.ratioVerified > 0.005 ? `(うちGPS・現地での確認 ${Math.round(sm.ratioVerified * 100)}%、記憶・おおよその登録 ${Math.round((sm.ratio - sm.ratioVerified) * 100)}%)` : ''}(空き家の発見率ではありません)</span></p>
    <div class="row"><button class="btn primary" data-a="confirm-all" ${byEdge.size ? '' : 'disabled'}>すべて確認済みにする</button></div>
    <div class="muted">例外にする区間(チェックすると確認済みにせず「あとで戻る」に残す)</div>
    <div class="list">${[...byEdge.entries()].map(([e, v]) => `<div class="item"><label><input type="checkbox" data-ex="${e}"> ${esc(g.edges[e].name || HW_JA[g.edges[e].highway] || '道')} ${meters(g.edges[e].len)} <span class="muted">左${Math.round(v.L)}m 右${Math.round(v.R)}m</span></label></div>`).join('') || '<div class="item muted">確認候補はありません</div>'}</div>
    <div class="row"><label>例外の理由</label><select id="ex-reason">${Object.keys(REVISIT_JA).map((k) => `<option value="${k}">${REVISIT_JA[k]}</option>`).join('')}</select></div>
    ${amb.length ? `<div class="muted" style="margin-top:10px">位置が不確かで候補にしなかった区間 ${amb.length}件(オレンジの「?」)</div><div class="row"><button class="btn" data-a="amb-later">すべて「位置が不確か」であとで戻るに残す</button></div>` : ''}`;
    bindPanel(p);
    p.querySelector('[data-a="confirm-all"]')?.addEventListener('click', async () => {
        const ex = new Set([...p.querySelectorAll('[data-ex]:checked')].map((x) => Number(x.dataset['ex'])));
        const reason = p.querySelector('#ex-reason').value;
        const sid = S.status?.sessionId ?? [...S.fixesBySession.keys()].pop() ?? 'unknown';
        const evs = [];
        const confirm = makeConfirmEvent(g, S.cand, { id: uuid(), ts: Date.now(), dev: S.deviceId, sessionId: sid }, { exceptEdges: ex });
        evs.push(confirm);
        for (const e of ex)
            evs.push(mk('revisit', { edge: g.edges[e].id, side: 'both', reason, s: 0, e: 1 }));
        const items = confirm.data['items'] ?? [];
        const last = items[items.length - 1];
        if (last)
            evs.push(mk('resume_point', { edge: last.edge }));
        await commit(evs);
        p.hidden = true;
        toast(`${items.length}件を確認済みにしました。`);
    });
    p.querySelector('[data-a="amb-later"]')?.addEventListener('click', async () => {
        await commit(amb.map((e) => mk('revisit', { edge: g.edges[e].id, side: 'both', reason: 'uncertain_position', s: 0, e: 1 })));
        p.hidden = true;
    });
}
function sidesLabel(d) {
    return d === 'both' ? '両側を見る' : d === 'fwd-left' ? '進行方向の左側だけ見る' : '進行方向の右側だけ見る';
}
function bindPanel(p) {
    p.querySelector('[data-a="close"]')?.addEventListener('click', () => (p.hidden = true));
}
// ================= 計画(未調査の道を回る) =================
let lastReplan = 0;
function requiredEdges(scope, box = null) {
    const g = S.graph;
    const vb = scope === 'view' ? (box ?? mapView.viewBounds()) : null;
    const poly = scope === 'area' ? S.planArea : null;
    const frontage = S.settings.frontageOnly !== false;
    const declared = S.settings.declaredSides;
    const pend = S.cand;
    const skipRidden = S.settings.skipRidden !== false;
    const required = [];
    const needDirs = new Map();
    for (const e of g.edges) {
        const v = edgeView(g, S.cov, e, pend ?? undefined);
        if (v.visual === 'excluded')
            continue;
        const cov = S.cov.edges.get(e.id);
        const missing = ['L', 'R'].filter((sd) => {
            if (cov && isComplete(cov.inspected[sd], e.len))
                return false;
            // 確認候補(通ったが未確認)は、確認する前提で計画から外す
            const candLen = pend?.items.filter((c) => c.edge === e.idx && c.side === sd).reduce((t, c) => t + (c.e - c.s) * e.len, 0) ?? 0;
            return candLen < e.len * 0.9;
        });
        if (missing.length === 0)
            continue;
        // 一度走った道(片側だけでも)は、同じ道をもう一度走らないよう次の計画から外す
        if (skipRidden && missing.length < 2)
            continue;
        if (vb) {
            const m = g.pointOnEdge(e.idx, 0.5);
            if (m.x < vb.minX || m.x > vb.maxX || m.y < vb.minY || m.y > vb.maxY)
                continue;
        }
        if (scope === 'area') {
            if (S.planAreaEdges) {
                if (!S.planAreaEdges.has(e.idx))
                    continue;
            }
            else if (!poly || poly.length < 3 || !pointInPolygon(g.pointOnEdge(e.idx, 0.5), poly))
                continue;
        }
        if (frontage && !isFrontageRoad(e))
            continue;
        required.push(e.idx);
        if (declared === 'both')
            needDirs.set(e.idx, null);
        else {
            const dirs = new Set();
            for (const sd of missing)
                dirs.add(sidesFor(1, declared).includes(sd) ? 1 : -1);
            needDirs.set(e.idx, [...dirs]);
        }
    }
    return { required, needDirs };
}
// ---------- 計画の流れ(本人 12/3:範囲を決める → 計算中を見せる → 3案から選ぶ → 道順を確認 → 直す → ナビ) ----------
/** 計算の頼みに入れる設定(区間ごとの状態・必要な向きは配列にして作業場所へ渡す) */
function jobOpts(profile, needDirs) {
    const g = S.graph;
    return {
        profile,
        allowWalkIn: S.settings.allowWalkIn,
        status: g.edges.map((e) => statusOfFn(e.idx) ?? null),
        needDirs: [...needDirs.entries()],
        turnCost: S.settings.straight !== false && profile === 'bicycle' ? BICYCLE_TURN : null,
        vehicleSpeed: planSpeed(profile)
    };
}
let busyState = null;
/** 計算中の表示(地図の上。何秒たったか・何案目か・やめるボタン) */
function showBusy(msg, sub = '') {
    busyState = { msg, sub, t0: Date.now() };
    renderBusy();
    clearInterval(S.busyTimer);
    S.busyTimer = window.setInterval(renderBusy, 1000);
}
function setBusySub(sub) {
    if (!busyState)
        return;
    busyState.sub = sub;
    renderBusy();
}
function renderBusy() {
    const b = $('busy');
    if (!busyState) {
        b.hidden = true;
        return;
    }
    b.hidden = false;
    const sec = Math.floor((Date.now() - busyState.t0) / 1000);
    b.innerHTML = `<div class="spin"></div><div class="bmsg">${esc(busyState.msg)}</div>
    <div class="bsub">${esc(busyState.sub)}${busyState.sub ? '・' : ''}${sec}秒</div>
    <button class="btn" id="busy-x">やめる</button>`;
    $('busy-x').addEventListener('click', () => S.computer.cancel());
}
function hideBusy() {
    busyState = null;
    clearInterval(S.busyTimer);
    renderBusy();
}
/** 計画を地図と案内に入れる(まだナビは始めない) */
function applyPlan(plan) {
    const g = S.graph;
    const profile = S.planOpts?.profile ?? S.settings.profile ?? 'bicycle';
    S.plan = plan;
    S.tracker = new GuidanceTracker(plan, profile, planSpeed(profile), g);
    S.announcer.reset();
    S.live = new LiveMatcher(g);
    drawMap();
    renderGuide();
}
/** 計画に使う速さ。「実績で直す」がオンで、学んだ速さがあれば自転車だけそれを使う */
function planSpeed(profile) {
    if (profile !== 'bicycle' || !S.settings.learnSpeed || !S.settings.speedLearned)
        return undefined;
    return S.settings.speedLearned;
}
/** 頼みどおりに計画を作る(作業場所で。画面には計算中を出す)。できたら true */
async function computePlan(req) {
    if (!S.graph)
        return false;
    if (req.required.length === 0) {
        toast('この範囲に、まだ回っていない道がありません');
        return false;
    }
    const profile = S.settings.profile ?? 'bicycle';
    showBusy('道順を計算中…', req.label);
    try {
        const t0 = performance.now();
        const plan = await S.computer.plan({ kind: 'plan', required: req.required, startNode: req.startNode, endNode: req.endNode, budgetSec: req.budgetSec, opts: jobOpts(profile, new Map(req.needDirs)) });
        S.planMs = Math.round(performance.now() - t0);
        if (plan.scheduled.length === 0) {
            toast('回れる道が見つかりませんでした(通れない道・つながらない道だけかもしれません)', 4500);
            return false;
        }
        S.planReq = req;
        S.planOpts = { profile, endNode: req.endNode };
        applyPlan(plan);
        return true;
    }
    catch (e) {
        if (!(e instanceof Cancelled))
            toast(`計算できませんでした: ${e instanceof Error ? e.message : e}`, 5000);
        return false;
    }
    finally {
        hideBusy();
    }
}
/** 出発の地点:いまの場所(なければ地図の真ん中) */
function startNodeHere() {
    const g = S.graph;
    const vb = mapView.viewBounds();
    return nearestNode(g, S.me ? { x: S.me.x, y: S.me.y } : { x: (vb.minX + vb.maxX) / 2, y: (vb.minY + vb.maxY) / 2 });
}
/** 範囲(scope)で頼みを作る */
function reqFor(scope, label) {
    S.planScope = scope;
    S.planViewBox = scope === 'view' ? mapView.viewBounds() : null;
    const { required, needDirs } = requiredEdges(scope, S.planViewBox);
    const startNode = startNodeHere();
    const budget = S.settings.budgetMin && !(scope === 'area' && S.planAreaEdges) ? S.settings.budgetMin * 60 : null;
    return { required, needDirs: [...needDirs.entries()], startNode, endNode: startNode, budgetSec: budget, label };
}
/** 道順の確認で「回る順番を見る」:点を出発から終わりまで動かす */
let previewRaf = 0;
function stopPreview() {
    if (previewRaf)
        cancelAnimationFrame(previewRaf);
    previewRaf = 0;
    mapView.setPreview(null);
}
function startPreview() {
    stopPreview();
    const n = S.plan?.steps.length ?? 0;
    if (n === 0)
        return;
    // 道の本数に合わせて 6〜14 秒で一回り
    const durMs = Math.max(6000, Math.min(14000, n * 120));
    const t0 = performance.now();
    const tick = (now) => {
        const k = (now - t0) / durMs;
        if (k >= 1.15 || S.flow !== 'confirm') {
            stopPreview();
            renderFlow();
            return;
        }
        mapView.setPreview(Math.min(1, k));
        previewRaf = requestAnimationFrame(tick);
    };
    previewRaf = requestAnimationFrame(tick);
}
function setFlow(f) {
    if (f !== 'confirm')
        stopPreview();
    S.flow = f;
    $('app').classList.toggle('flowing', f != null);
    $('crosshair').hidden = !(f === 'start' && S.proposalAt === 'view');
    if (f !== 'proposals')
        S.proposalSel = -1;
    renderFlow();
    renderGuide();
    drawMap();
}
/** 計画のタブ:まず「どこを回るか」を決める */
function openPlan() {
    $('panel').hidden = true;
    if (!S.graph) {
        toast('道路データがまだありません。「設定」から道路データを取り込んでください', 4500);
        return;
    }
    if (S.navOn) {
        toast('ナビ中です。計画を変えるときは、先にナビを終えてください');
        return;
    }
    mapView.setUpBearing(null);
    setFlow('start');
}
function budgetLabel(m) {
    return m % 60 ? `${Math.floor(m / 60)}時間${m % 60}分` : `${m / 60}時間`;
}
function renderFlow() {
    const el = $('flow');
    const f = S.flow;
    if (!f || !S.graph) {
        el.hidden = true;
        return;
    }
    el.hidden = false;
    if (f === 'start') {
        el.innerHTML = `<div class="fhead"><b>どこを回る？</b><button class="fx" data-f="close" aria-label="閉じる">✕</button></div>
      <div class="flabel">おまかせ(この辺で、時間内に回って戻れる範囲を3つ出します)</div>
      <div class="qchips">${PROPOSAL_BUDGET_MIN.map((m) => `<button class="qchip ${S.proposalMin === m ? 'on' : ''}" data-min="${m}">${budgetLabel(m)}</button>`).join('')}</div>
      <div class="fseg"><button class="${S.proposalAt === 'view' ? 'on' : ''}" data-at="view">地図の真ん中(＋の所)</button><button class="${S.proposalAt === 'me' ? 'on' : ''}" data-at="me" ${S.me ? '' : 'disabled'}>いまの場所</button></div>
      <button class="btn primary wide" data-f="propose">この辺で3案を出す</button>
      <div class="flabel">自分で決める</div>
      <div class="frow"><button class="btn" data-f="draw">地図で囲む</button><button class="btn" data-f="view">見えている範囲で</button></div>
      <button class="flink" data-f="settings">詳しい設定(家が面した道だけ・まっすぐ優先・時間・終わる場所・歩き)</button>`;
    }
    else if (f === 'proposals') {
        const speed = PROFILE_SPEED[S.settings.profile ?? 'bicycle'];
        const sel = S.proposalSel;
        el.innerHTML = `<div class="fhead"><b>${S.proposals.length}つの案</b><span class="muted">選ぶと、地図に回る道順が出ます</span><button class="fx" data-f="back" aria-label="戻る">✕</button></div>
      <div class="pcards">${S.proposals
            .map((p, i) => {
            const t = p.plan.turns;
            return `<button class="pcard ${sel === i ? 'on' : ''}" data-pp="${i}" style="--c:${PROPOSAL_COLORS[i]}">
            <span class="pnum">${i + 1}</span><span class="pbody"><b>${esc(p.dir === 'この辺' ? 'この辺' : `${p.dir}のほう`)}・約${hm(p.estSec)}</b>
            <span>調べる道 ${meters(p.lenM)}${t ? `・曲がる${t.turns}回` : ''}${S.me ? `・入口まで約${hm(approachSec(S.me, p, speed))}` : ''}</span></span></button>`;
        })
            .join('')}</div>
      ${S.proposals.length < 3 ? '<div class="muted">この辺のまだ回っていない道は、これで全部です(走った道・確認した道は外しています)。</div>' : ''}
      <button class="btn primary wide" data-f="use" ${sel >= 0 ? '' : 'disabled'}>${sel >= 0 ? `案${sel + 1}で道順を確認する` : '案を選んでください'}</button>`;
    }
    else if (f === 'confirm' && S.plan) {
        const pl = S.plan;
        const end = new Date(Date.now() + pl.estTotalSec * 1000);
        const learned = learnedCountNear();
        el.innerHTML = `<div class="fhead"><b>この道順で回りますか？</b><button class="fx" data-f="cancel" aria-label="やめる">✕</button></div>
      <div class="fbig">約${hm(pl.estTotalSec)}<span>(終わり ${end.getHours()}:${String(end.getMinutes()).padStart(2, '0')}ごろ)</span></div>
      <div class="fstats">調べる道 ${meters(pl.serviceLenM)}(${pl.scheduled.length}本)・移動だけ ${meters(pl.connectLenM)}${pl.walkLenM > 0 ? `・歩き ${meters(pl.walkLenM)}` : ''}<br>
      ${pl.turns ? `曲がる ${pl.turns.turns}回(右折 ${pl.turns.rightTurns}・Uターン ${pl.turns.uturns})` : ''}${pl.method === 'streets' ? '・通りごとに一本道' : ''}</div>
      ${pl.leftover.length ? `<div class="muted">入らなかった道 ${pl.leftover.length}本(時間・通れないなど)</div>` : ''}
      ${learned > 0 ? `<div class="muted">前に外した道 ${learned}本は入れていません <button class="flink in" data-f="restore">戻す</button></div>` : ''}
      <button class="btn go wide" data-f="go">▶ この道順でナビを始める</button>
      <div class="frow"><button class="btn" data-f="preview">${previewRaf ? '■ 止める' : '回る順番を見る'}</button><button class="btn" data-f="edit">直す</button><button class="btn" data-f="cancel">やめる</button></div>`;
    }
    else if (f === 'edit') {
        el.innerHTML = `<div class="fhead"><b>道順を直す</b><button class="fx" data-f="edit-x" aria-label="直すのをやめる">✕</button></div>
      <div class="muted">地図の道をタップ:紫の道(回る道)→ 外す ✕ ／ 橙の道(まだの道)→ 入れる ＋ 。もう一度タップで元に戻ります。外した道は覚えて、次の計画からも外します。</div>
      <div class="fstats">外す ${S.editExclude.size}本・入れる ${S.editInclude.size}本</div>
      <div class="frow"><button class="btn primary" data-f="recalc" ${S.editExclude.size + S.editInclude.size ? '' : 'disabled'}>この直しで計算し直す</button><button class="btn" data-f="edit-x">戻る</button></div>`;
    }
    el.querySelectorAll('[data-min]').forEach((b) => b.addEventListener('click', () => {
        S.proposalMin = Number(b.dataset['min']);
        renderFlow();
    }));
    el.querySelectorAll('[data-at]').forEach((b) => b.addEventListener('click', () => {
        S.proposalAt = b.dataset['at'];
        if (S.proposalAt === 'me' && S.me)
            mapView.centerOn(S.me.x, S.me.y);
        setFlow('start');
    }));
    el.querySelectorAll('[data-pp]').forEach((b) => b.addEventListener('click', () => selectProposal(Number(b.dataset['pp']))));
    el.querySelectorAll('[data-f]').forEach((b) => b.addEventListener('click', () => void onFlow(b.dataset['f'])));
}
/** いまの計画の頼みのうち、前に外したので入れていない道の数(この範囲のもの) */
function learnedCountNear() {
    const g = S.graph;
    if (!g || S.learnedExclude.size === 0 || !S.plan)
        return 0;
    const xs = [];
    const ys = [];
    for (const st of S.plan.steps) {
        const m = g.pointOnEdge(st.edge, 0.5);
        xs.push(m.x);
        ys.push(m.y);
    }
    const box = { minX: Math.min(...xs) - 100, maxX: Math.max(...xs) + 100, minY: Math.min(...ys) - 100, maxY: Math.max(...ys) + 100 };
    let n = 0;
    for (const id of S.learnedExclude) {
        const i = g.edgeIndexById.get(id);
        if (i == null)
            continue;
        const m = g.pointOnEdge(i, 0.5);
        if (m.x >= box.minX && m.x <= box.maxX && m.y >= box.minY && m.y <= box.maxY)
            n++;
    }
    return n;
}
async function onFlow(a) {
    switch (a) {
        case 'close':
            setFlow(null);
            return;
        case 'propose':
            return runProposals();
        case 'draw':
            setFlow(null);
            S.planScope = 'area';
            beginPlanArea();
            return;
        case 'view':
            if (await computePlan(reqFor('view', 'いま見えている範囲')))
                openRouteConfirm();
            return;
        case 'settings':
            setFlow(null);
            openPlanSettings();
            return;
        case 'back':
            S.proposals = [];
            if (S.plan && !S.tracker?.position)
                clearPlan();
            setFlow('start');
            return;
        case 'use':
            if (S.proposalSel >= 0)
                await useProposal(S.proposalSel);
            return;
        case 'preview':
            if (previewRaf)
                stopPreview();
            else
                startPreview();
            renderFlow();
            return;
        case 'go':
            setFlow(null);
            void startNav();
            return;
        case 'edit':
            S.editExclude = new Set();
            S.editInclude = new Set();
            setFlow('edit');
            return;
        case 'edit-x':
            S.editExclude = new Set();
            S.editInclude = new Set();
            openRouteConfirm();
            return;
        case 'recalc':
            return recalcWithEdits();
        case 'cancel':
            clearPlan();
            setFlow(null);
            return;
        case 'restore': {
            const g = S.graph;
            const ids = [...S.learnedExclude];
            await commit([mk('plan_edit', { op: 'restore', all: true, edgeIds: ids })]);
            toast(`外していた道 ${ids.length}本を、次の計画から入れるように戻しました`);
            void g;
            if (S.planReq) {
                // 今の範囲で、戻した道も入れて作り直す
                const req = reqFor(S.planScope, S.planReq.label);
                if (await computePlan({ ...req, startNode: S.planReq.startNode, endNode: S.planReq.endNode }))
                    openRouteConfirm();
            }
            return;
        }
    }
}
/** 道順の確認:地図を道順の全体に合わせて、「この道順で回りますか？」を出す */
function openRouteConfirm() {
    fitToPlan();
    setFlow('confirm');
}
function fitToPlan() {
    const g = S.graph;
    const pl = S.plan;
    if (!g || !pl || pl.steps.length === 0)
        return;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const st of pl.steps)
        for (const p of g.edges[st.edge].pts) {
            minX = Math.min(minX, p.x);
            maxX = Math.max(maxX, p.x);
            minY = Math.min(minY, p.y);
            maxY = Math.max(maxY, p.y);
        }
    mapView.setFollow(false);
    $('btn-locate').classList.remove('on');
    mapView.setUpBearing(null, false);
    requestAnimationFrame(() => mapView.fitBounds({ minX, minY, maxX, maxY }, 28));
}
function clearPlan() {
    if (S.navOn)
        stopNav();
    S.plan = null;
    S.tracker = null;
    S.planReq = null;
    drawMap();
    renderGuide();
}
/** 直した内容で計算し直す。外した道は覚えて、次の計画からも外す */
async function recalcWithEdits() {
    const g = S.graph;
    const base = S.planReq;
    if (!base)
        return;
    const ex = new Set(S.editExclude);
    const inc = new Set(S.editInclude);
    const nd = new Map(base.needDirs);
    for (const ei of inc)
        if (!nd.has(ei))
            nd.set(ei, null);
    const required = [...new Set([...base.required.filter((ei) => !ex.has(ei)), ...inc])];
    const evs = [];
    if (ex.size)
        evs.push(mk('plan_edit', { op: 'exclude', edgeIds: [...ex].map((ei) => g.edges[ei].id) }));
    const back = [...inc].map((ei) => g.edges[ei].id).filter((id) => S.learnedExclude.has(id));
    if (back.length)
        evs.push(mk('plan_edit', { op: 'restore', edgeIds: back }));
    if (evs.length)
        await commit(evs);
    const ok = await computePlan({ ...base, required, needDirs: [...nd.entries()], label: '直した道順' });
    S.editExclude = new Set();
    S.editInclude = new Set();
    if (ok) {
        if (ex.size)
            toast(`外した ${ex.size}本は覚えました。次の計画からも外します(戻すこともできます)`, 4000);
        openRouteConfirm();
    }
    else
        setFlow('edit');
}
/** 直すとき:地図の道をタップ */
function toggleEditEdge(ei) {
    const pl = S.plan;
    if (!pl)
        return;
    if (pl.scheduled.includes(ei)) {
        if (S.editExclude.has(ei))
            S.editExclude.delete(ei);
        else
            S.editExclude.add(ei);
    }
    else if (S.editInclude.has(ei))
        S.editInclude.delete(ei);
    else
        S.editInclude.add(ei);
    renderFlow();
    drawMap();
}
/** 詳しい設定(今までの「計画」の画面) */
function openPlanSettings() {
    const p = $('panel');
    p.hidden = false;
    const g = S.graph;
    const prof = S.settings.profile;
    p.innerHTML = `<button class="close" data-a="close">閉じる</button><h2>計画の詳しい設定</h2>
    <p class="muted">未確認の道路区間を、往復を減らして回る順番を提案します。推奨ルートであり、最短・最適の証明はありません。</p>
    <div class="kv"><b>回る手段</b><span>${esc(PROFILE_LABELS[prof ?? 'bicycle'])}</span><b>見る側</b><span>${esc(sidesLabel(S.settings.declaredSides))}</span></div>
    <div class="row"><label>範囲</label><select id="pl-scope"><option value="area" ${S.planScope === 'area' ? 'selected' : ''}>地図で囲んだ範囲</option><option value="view" ${S.planScope === 'view' ? 'selected' : ''}>いま表示している範囲</option><option value="all" ${S.planScope === 'all' ? 'selected' : ''}>取り込んだ全域</option></select></div>
    <div class="row" id="pl-arearow"><span class="muted">${S.planAreaEdges ? `提案から選んだ範囲(${S.planAreaEdges.size}区間)` : S.planArea ? `囲んだ範囲あり(${requiredEdges('area').required.length}区間)` : 'まだ囲んでいません'}</span><button class="btn sm" id="pl-draw">${S.planArea ? '囲み直す' : '地図で囲む'}</button></div>
    <div class="row"><label>使える時間</label><select id="pl-budget"><option value="">制限なし</option>${[30, 45, 60, 90, 120, 150, 180, 240].map((m) => `<option value="${m}" ${S.settings.budgetMin === m ? 'selected' : ''}>${m < 60 ? `あと${m}分` : `あと${budgetLabel(m)}`}</option>`).join('')}</select></div>
    <label class="chk"><input type="checkbox" id="pl-front" ${S.settings.frontageOnly !== false ? 'checked' : ''}> 家が面した道だけ(歩道・細い路地・橋・敷地の通路は外す)</label>
    <label class="chk"><input type="checkbox" id="pl-straight" ${S.settings.straight !== false ? 'checked' : ''}> まっすぐ優先(曲がる回数・右折・Uターンを減らす)</label>
    <div class="row"><label>終了地点</label><select id="pl-end"><option value="back">出発した所に戻る</option><option value="none">指定しない</option><option value="pick">地図で選ぶ</option></select></div>
    <div class="row"><label>徒歩で入り直す</label><select id="pl-walk"><option value="1" ${S.settings.allowWalkIn ? 'selected' : ''}>入れない道は停車して歩く</option><option value="0" ${S.settings.allowWalkIn ? '' : 'selected'}>含めない</option></select></div>
    ${S.learnedExclude.size ? `<div class="row"><span class="muted">道順を直して外した道 ${S.learnedExclude.size}本(次の計画からも外しています)</span><button class="btn sm" id="pl-restore">すべて戻す</button></div>` : ''}
    <div class="row"><button class="btn primary" id="pl-go">この設定で道順を作る</button>${S.plan ? '<button class="btn danger" id="pl-clear">計画を消す</button>' : ''}</div>
    <div id="pl-clusters"></div>`;
    bindPanel(p);
    const readSettings = async () => {
        const b = $('pl-budget').value;
        S.settings.budgetMin = b ? Number(b) : null;
        S.settings.allowWalkIn = $('pl-walk').value === '1';
        S.settings.frontageOnly = $('pl-front').checked;
        S.settings.straight = $('pl-straight').checked;
        await saveSettings();
    };
    p.querySelectorAll('select, input').forEach((x) => x.addEventListener('change', () => void readSettings()));
    $('pl-go').addEventListener('click', async () => {
        await readSettings();
        const scope = $('pl-scope').value;
        const endSel = $('pl-end').value;
        if (scope === 'area' && !S.planArea && !S.planAreaEdges) {
            p.hidden = true;
            S.planScope = 'area';
            beginPlanArea();
            return;
        }
        p.hidden = true;
        const req = reqFor(scope, scope === 'all' ? '取り込んだ全域' : scope === 'view' ? 'いま見えている範囲' : '囲んだ範囲');
        const go = async (endNode) => {
            if (await computePlan({ ...req, endNode }))
                openRouteConfirm();
        };
        if (endSel === 'none')
            void go(null);
        else if (endSel === 'back')
            void go(req.startNode);
        else
            pickOnMap('終了地点にしたい場所を地図でタップしてください', (x, y) => void go(nearestNode(g, { x, y })));
    });
    $('pl-draw').addEventListener('click', () => {
        p.hidden = true;
        S.planScope = 'area';
        beginPlanArea();
    });
    $('pl-restore')?.addEventListener('click', async () => {
        await commit([mk('plan_edit', { op: 'restore', all: true, edgeIds: [...S.learnedExclude] })]);
        toast('外していた道を戻しました。次の計画から入ります');
        openPlanSettings();
    });
    $('pl-clear')?.addEventListener('click', () => {
        clearPlan();
        p.hidden = true;
    });
    // 候補エリア
    const { required } = requiredEdges('view');
    const cl = suggestClusters(g, required, { profile: prof ?? 'bicycle', startNode: startNodeHere(), statusOf: statusOfFn }).slice(0, 5);
    $('pl-clusters').innerHTML = cl.length ? `<h3>候補エリア(表示範囲内の未確認道路のまとまり)</h3><div class="list">${cl.map((c, i) => `<div class="item"><b>エリア${i + 1}</b> 約${meters(c.lenM)}・${c.edges.length}区間 / 移動を含め約${mm(c.estSec)}(目安)<br><button class="btn sm" data-center="${c.center.x},${c.center.y}">地図で見る</button></div>`).join('')}</div>` : '<p class="muted">表示範囲に未確認の道路はありません。</p>';
    p.querySelectorAll('[data-center]').forEach((b) => b.addEventListener('click', () => {
        const [x, y] = b.dataset['center'].split(',').map(Number);
        p.hidden = true;
        mapView.centerOn(x, y);
    }));
}
const statusOfFn = (i) => {
    const g = S.graph;
    return S.cov.edges.get(g.edges[i].id)?.status?.status;
};
// ================= 範囲の提案(第3弾) =================
const PROPOSAL_COLORS = ['#e53935', '#1e88e5', '#43a047'];
const hm = (sec) => {
    const m = Math.round(sec / 60);
    return m >= 60 ? `${Math.floor(m / 60)}時間${m % 60 ? `${m % 60}分` : ''}` : `${m}分`;
};
/** 地図の真ん中(またはいまの場所)の近くで、時間内に回れる範囲を3案。作業場所で計算し、できた案から地図に出す */
async function runProposals() {
    const g = S.graph;
    if (!g)
        return;
    const vb = mapView.viewBounds();
    const at = S.proposalAt === 'me' && S.me ? { x: S.me.x, y: S.me.y } : { x: (vb.minX + vb.maxX) / 2, y: (vb.minY + vb.maxY) / 2 };
    // 道路データの外を指しているとき
    const nn = g.nodes[nearestNode(g, at)];
    if (!nn || Math.hypot(nn.x - at.x, nn.y - at.y) > 800) {
        toast('この場所の道路データがありません。地図を道路データのある所へ動かすか、「設定」から取り込んでください', 5000);
        return;
    }
    const profile = S.settings.profile ?? 'bicycle';
    const { required, needDirs } = requiredEdges('all');
    S.proposals = [];
    S.proposalSel = -1;
    clearPlan();
    showBusy(`範囲の案を計算中…(${budgetLabel(S.proposalMin)})`, '案1/3');
    const t0 = performance.now();
    try {
        await S.computer.propose({ kind: 'propose', required, at, budgetSec: S.proposalMin * 60, count: 3, opts: jobOpts(profile, needDirs) }, (p, i) => {
            S.proposals[i] = p;
            setBusySub(i + 1 < 3 ? `案${i + 2}/3` : 'まとめ中');
            fitToProposals();
            drawMap();
        });
    }
    catch (e) {
        hideBusy();
        if (e instanceof Cancelled) {
            if (S.proposals.length === 0)
                return setFlow('start');
        }
        else {
            toast(`計算できませんでした: ${e instanceof Error ? e.message : e}`, 5000);
            return setFlow('start');
        }
    }
    hideBusy();
    const ms = Math.round(performance.now() - t0);
    if (S.proposals.length === 0) {
        toast('この辺に、まだ回っていない道がありません(走った道・確認した道は外しています)', 5000);
        return setFlow('start');
    }
    S.planMs = ms;
    fitToProposals();
    setFlow('proposals');
    selectProposal(0);
}
function fitToProposals() {
    const g = S.graph;
    if (!g || S.proposals.length === 0)
        return;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const p of S.proposals)
        for (const ei of p.edges)
            for (const q of g.edges[ei].pts) {
                minX = Math.min(minX, q.x);
                maxX = Math.max(maxX, q.x);
                minY = Math.min(minY, q.y);
                maxY = Math.max(maxY, q.y);
            }
    mapView.setFollow(false);
    $('btn-locate').classList.remove('on');
    mapView.setUpBearing(null, false);
    mapView.fitBounds({ minX, minY, maxX, maxY }, 24);
}
/** 案を選ぶ:その案の道順(入口から回って戻る)を地図に出す */
function selectProposal(i) {
    const p = S.proposals[i];
    if (!p)
        return;
    S.proposalSel = i;
    S.plan = p.plan;
    S.tracker = null;
    renderFlow();
    drawMap();
}
/** 選んだ案で道順を作る。いまの場所が入口と違えば、いまの場所から入口へ行って回り、いまの場所へ戻る道順にし直す */
async function useProposal(i) {
    const p = S.proposals[i];
    const g = S.graph;
    if (!p || !g)
        return;
    S.planAreaEdges = new Set(p.edges);
    S.planArea = null;
    S.planScope = 'area';
    const profile = S.settings.profile ?? 'bicycle';
    const startNode = S.me ? nearestNode(g, { x: S.me.x, y: S.me.y }) : p.entryNode;
    const { needDirs } = requiredEdges('area');
    const req = { required: [...p.edges], needDirs: [...needDirs.entries()], startNode, endNode: startNode, budgetSec: null, label: `案${i + 1}` };
    S.proposals = [];
    if (startNode === p.entryNode) {
        // 入口から始めるなら、提案で計算した道順をそのまま使う
        S.planReq = req;
        S.planOpts = { profile, endNode: startNode };
        applyPlan(p.plan);
        openRouteConfirm();
        return;
    }
    if (await computePlan(req))
        openRouteConfirm();
    else
        setFlow('start');
}
/** ナビ中に道を外れたとき:いまの場所から残りを作り直す(作業場所で。計算のあいだは前の道順のまま) */
async function replan(auto) {
    if (!S.graph || !S.planOpts || !S.planReq || S.computer.busy)
        return;
    lastReplan = Date.now();
    const g = S.graph;
    const startNode = S.me ? nearestNode(g, { x: S.me.x, y: S.me.y }) : S.planReq.startNode;
    // まだ回っていない道だけで作り直す
    const done = new Set();
    const pos = S.tracker?.position ?? 0;
    S.plan?.steps.slice(0, pos).forEach((st) => st.kind === 'service' && done.add(st.edge));
    const required = S.planReq.required.filter((ei) => !done.has(ei));
    const oldRem = S.tracker ? S.tracker.peek().remainingSec : Infinity;
    try {
        const plan = await S.computer.plan({ kind: 'plan', required, startNode, endNode: S.planOpts.endNode, budgetSec: null, opts: jobOpts(S.planOpts.profile, new Map(S.planReq.needDirs)) });
        if (!S.navOn && auto)
            return;
        if (auto && S.plan && !shouldAdopt(oldRem, plan, true))
            return;
        applyPlan(plan);
        if (auto)
            toast('予定の道から外れたので、いまの場所から残りを引き直しました。');
    }
    catch {
        /* やめた・失敗したときは前の道順のまま */
    }
}
// ================= 物件 =================
function openProps() {
    const p = $('panel');
    p.hidden = false;
    const all = [...S.props.values()];
    const dup = findDuplicateCandidates(all);
    p.innerHTML = `<button class="close" data-a="close">閉じる</button><h2>物件</h2>
    <div class="row"><button class="btn primary" id="pr-new">📷 撮影して登録</button><button class="btn" id="pr-here">現在地付近の案件</button></div>
    <div class="row"><button class="btn" id="pr-import">Googleマップのピンを取り込む</button></div>
    <div class="row"><select id="pr-filter"><option value="">すべて(${all.length}件)</option><option value="heat4">熱4以上</option><option value="reg">謄本未取得</option><option value="due">次回期限が来ている</option><option value="thick">厚さの順(高い順)</option></select></div>
    ${dup.length ? `<p><span class="tag o">重複候補 ${dup.length}組</span><span class="muted">自動では統合しません。内容を確認してください。</span></p>` : ''}
    <div class="list" id="pr-list"></div>`;
    bindPanel(p);
    const renderList = () => {
        const f = $('pr-filter').value;
        const today = new Date().toISOString().slice(0, 10);
        const list = filterProperties(all, f === 'heat4' ? { heatAtLeast: 4 } : f === 'reg' ? { registryNotObtained: true } : f === 'due' ? { dueOnOrBefore: today } : {});
        // 厚さ(材料が1つ以上ある案件だけ点数を出す)
        const thick = new Map();
        for (const x of list) {
            try {
                const s = dealScore(dealInputs(x), thisYear());
                if (s.filled > 0)
                    thick.set(x.id, s.score);
            }
            catch {
                /* 計算できない案件は点数なし */
            }
        }
        if (f === 'thick')
            list.sort((a, b) => (thick.get(b.id) ?? -1) - (thick.get(a.id) ?? -1));
        $('pr-list').innerHTML = list.map((x) => `<div class="item" data-p="${esc(x.id)}"><b>${esc(x.caseNo ?? '案件番号なし')}</b> <span class="tag">${esc(x.status ?? '未設定')}</span> <span class="tag o">${esc(x.heatRaw ?? '評価なし')}</span>${thick.has(x.id) ? ` <span class="tag g">厚さ ${thick.get(x.id)}</span>` : ''}<br>${esc(x.memo ?? '')}<div class="muted">${esc(x.address ?? '')}${x.nextDue ? ` / 次回 ${esc(x.nextDue)}` : ''}</div></div>`).join('') || '<div class="item muted">該当する案件がありません</div>';
        $('pr-list').querySelectorAll('[data-p]').forEach((d) => d.addEventListener('click', () => {
            p.hidden = true;
            openPropSheet(d.dataset['p']);
        }));
    };
    $('pr-filter').addEventListener('change', renderList);
    renderList();
    $('pr-new').addEventListener('click', () => {
        p.hidden = true;
        void captureAndRegister();
    });
    $('pr-import').addEventListener('click', () => {
        p.hidden = true;
        openPinImport();
    });
    $('pr-here').addEventListener('click', () => {
        if (!S.me || !S.proj)
            return toast('現在地がまだ取得できていません');
        const here = S.proj.toLL(S.me);
        const n = nearby(all, here, 150);
        toast(n.length ? `150m以内に${n.length}件: ${n.slice(0, 3).map((x) => `${x.p.caseNo ?? x.p.id.slice(0, 4)}(${Math.round(x.d)}m)`).join('、')}` : '150m以内の案件はありません', 5000);
        if (n[0] && S.proj) {
            const xy = S.proj.toXY({ lat: n[0].p.lat, lon: n[0].p.lon });
            p.hidden = true;
            mapView.centerOn(xy.x, xy.y, 2.5);
        }
    });
}
// ================= 案件の厚さ(ストリートビューの記録・築年・再建築など) =================
const thisYear = () => new Date().getFullYear();
/** 家の正面のストリートビュー:近くの道路に立って家の方を向く URL */
function svUrlFor(p) {
    if (p.lat == null || p.lon == null)
        return null;
    const house = { lat: p.lat, lon: p.lon };
    let road = null;
    if (S.graph && S.proj) {
        const hit = S.graph.nearest(S.proj.toXY(house), 40, 1)[0];
        if (hit)
            road = S.proj.toLL({ x: hit.x, y: hit.y });
    }
    return streetViewUrl(house, road);
}
function dealInputs(p) {
    const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
    return {
        svObs: Array.isArray(p.svObs) ? p.svObs : undefined,
        siteSigns: Array.isArray(p.siteSigns) ? p.siteSigns.filter((id) => SITE_SIGNS.some((s) => s.id === id)) : undefined,
        builtAbsentYear: num(p.builtAbsentYear),
        builtPresentYear: num(p.builtPresentYear),
        // 前の道の種別が入っていれば、そこから判定した結果を使う(手で選んだ古い値より優先)
        rebuild: rebuildOf(p)?.rebuild ?? p.rebuild ?? undefined,
        hazard: p.hazard ?? undefined,
        frontageM: num(p.frontageM),
        roadWidthM: num(p.roadWidthM)
    };
}
// ---------- 案件の位置のハザードを、ハザードマップポータルサイトの画像の色から読む ----------
const hazardResults = new Map();
/** 画像の1画素の色。画像が無い(区域のない所)・読めないときは null */
function readPixel(url, px, py) {
    return new Promise((resolve) => {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        const timer = setTimeout(() => resolve(null), 10000);
        img.onload = () => {
            clearTimeout(timer);
            try {
                const c = document.createElement('canvas');
                c.width = 256;
                c.height = 256;
                const g = c.getContext('2d');
                g.drawImage(img, 0, 0, 256, 256);
                const d = g.getImageData(px, py, 1, 1).data;
                resolve([d[0], d[1], d[2], d[3]]);
            }
            catch {
                resolve(null);
            }
        };
        img.onerror = () => {
            clearTimeout(timer);
            resolve(null);
        };
        img.src = url;
    });
}
async function checkHazards(p) {
    if (p.lat == null || p.lon == null)
        return toast('この案件には位置がありません');
    toast('ハザードを調べています…');
    const online = navigator.onLine !== false;
    const rows = await Promise.all(OVERLAY_LAYERS.map(async (l) => {
        const z = l.maxZoom;
        const r = pixelAt({ lat: p.lat, lon: p.lon }, z);
        const c = await readPixel(l.url({ z, x: r.x, y: r.y }), r.px, r.py);
        let hit;
        if (c)
            hit = l.id === 'dosha' ? classifyLandslide(c) : classifyDepth(c);
        // 区域のない所は画像そのものが無い(読めない)。電波がないときは判定しない
        else
            hit = online ? { kind: 'none', label: '区域外の見込み(画像なし)', level: 0 } : null;
        return { label: l.label, hit };
    }));
    hazardResults.set(p.id, { at: Date.now(), rows });
    openPropSheet(p.id);
}
function hazardHtml(p) {
    const r = hazardResults.get(p.id);
    const sum = r ? hazardSummary(r.rows.map((x) => x.hit)) : null;
    return `<h4 style="margin:12px 0 2px">ハザード</h4>
    <div class="row"><button class="btn sm" data-d="hz">この場所のハザードを調べる</button></div>
    ${r ? `<div class="muted" style="line-height:1.6">${r.rows.map((x) => `${esc(x.label)}:<b>${esc(x.hit ? x.hit.label : '判定できない(電波なし)')}</b>`).join('<br>')}</div>
      <div class="muted">ピンの位置の色から読んだ目安です(出典:ハザードマップポータルサイト)。確定は市町村のハザードマップで確かめます。</div>
      ${sum ? `<div class="row"><button class="btn sm" data-d="hz-set" data-v="${sum}">「${sum === 'some' ? '区域内' : '区域外'}」として厚さに入れる</button></div>` : ''}` : ''}`;
}
// ---------- 用途地域・防火地域・地価(国交省 不動産情報ライブラリ。キーは Keychain、通信はネイティブ側) ----------
async function lookupZoning(p) {
    if (p.lat == null || p.lon == null)
        return toast('この案件には位置がありません');
    if (!(await S.api.secretExists('reinfolib')))
        return toast('先に設定画面で、不動産情報ライブラリのキーを入れてください', 4500);
    const ll = { lat: p.lat, lon: p.lon };
    toast('用途地域と地価を調べています…');
    try {
        const get = async (api, t, year) => {
            const r = await S.api.reinfoGet(api, { ...t, year });
            if (r.status === 401 || r.status === 403)
                throw new Error('キーが使えません(審査中か、入力の間違い)');
            if (r.status !== 200)
                throw new Error(`国交省のサーバーの応答が ${r.status} でした`);
            return r.body;
        };
        const t15 = tileAt(ll, 15);
        const zoning = zoningAt(await get('XKT002', t15), ll);
        const fire = fireZoneAt(await get('XKT014', t15), ll);
        // 地価:今年の分がまだ無ければ前の年
        let prices = [];
        for (const year of [thisYear(), thisYear() - 1]) {
            const bodies = await Promise.all(tilesAround(ll, 14).map((t) => get('XPT002', t, year)));
            prices = nearestLandPrices(bodies, ll, 3);
            if (prices.length)
                break;
        }
        await commit([mk('property_upsert', { id: p.id, source: 'import', fields: {
                    zoning: { useArea: zoning?.useArea ?? null, bcrPct: zoning?.bcrPct ?? null, farPct: zoning?.farPct ?? null, fire, at: Date.now() },
                    landPrices: prices.map((x) => ({ distM: Math.round(x.distM), yen: x.yen, location: x.location, use: x.use, year: x.year, change: x.change, kind: x.kind }))
                } })]);
        openPropSheet(p.id);
    }
    catch (e) {
        toast(e.message, 5000);
    }
}
function zoningHtml(p) {
    const z = p.zoning;
    const lp = Array.isArray(p.landPrices) ? p.landPrices : [];
    return `<h4 style="margin:12px 0 2px">用途地域・地価</h4>
    <div class="row"><button class="btn sm" data-d="zn">この場所の用途地域・地価を調べる</button></div>
    ${z ? `<div>${z.useArea ? `<b>${esc(z.useArea)}</b> 建蔽率 ${z.bcrPct ?? '?'}% / 容積率 ${z.farPct ?? '?'}%` : '用途地域:見つかりません(区域外か、データなし)'}${z.fire ? ` / ${esc(z.fire)}` : ''}</div>
      ${lp.length ? `<div class="muted" style="line-height:1.6">近くの${lp.map((x) => `${esc(x.kind)}:<b>${esc(fmtYen(x.yen))}</b>(約${x.distM >= 1000 ? (x.distM / 1000).toFixed(1) + 'km' : x.distM + 'm'}・${esc(x.use)}・${esc(x.location)}・${esc(x.year)}${x.change != null ? `・前年比 ${x.change > 0 ? '+' : ''}${x.change}%` : ''})`).join('<br>')}</div>` : '<div class="muted">近くに地価公示・地価調査の地点がありません</div>'}
      <div class="muted" style="font-size:11px">${esc(REINFO_CREDIT)}。出典:国土交通省 不動産情報ライブラリ。地価は近くの標準的な土地の価格で、この土地の価格ではありません。</div>` : ''}`;
}
/** 案件の再建築の目安。前の道の種別が未入力なら null */
function rebuildOf(p) {
    if (!p.roadType || !ROAD_TYPES.some((t) => t.id === p.roadType))
        return null;
    const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    try {
        return judgeRebuild({ roadType: p.roadType, frontageM: num(p.frontageM), roadWidthM: num(p.roadWidthM), flagLot: p.flagLot === true });
    }
    catch {
        return null;
    }
}
/** 地番・道路の種別を確かめる所。市の無料の地図は営利目的の利用が禁止なので開かない(core/citymaps.ts) */
function cityMapsHtml(p) {
    const places = [...chibanPlaces(), roadTypePlace(p.address)];
    return `<div class="muted">${esc(cityMapsNote(p.address))}</div>
    <div class="muted" style="line-height:1.6">${places.map((c) => `・<b>${esc(c.label)}</b>:${esc(c.note)}`).join('<br>')}</div>
    <div class="row" style="flex-wrap:wrap">${places.filter((c) => c.url).map((c) => `<button class="btn sm" data-u="${esc(c.url)}">${esc(c.label)}を開く</button>`).join('')}</div>`;
}
function rebuildHtml(p) {
    const j = rebuildOf(p);
    const color = j?.mark === '○' ? 'g' : j?.mark === '×' ? 'r' : 'o';
    return `<h4 style="margin:12px 0 2px">再建築の目安</h4>
    ${j ? `<div><span class="tag ${color}" style="font-size:14px">${j.mark}</span><b>${esc(j.label)}</b></div>
      <div class="muted" style="line-height:1.6">${j.reasons.map((r) => `・${esc(r)}`).join('<br>')}</div>
      <div class="muted" style="line-height:1.6;color:#8a5a00">${j.cautions.map((c) => `⚠ ${esc(c)}`).join('<br>')}</div>`
        : '<div class="muted">前の道の種別を入れると、○△×と理由が出ます。</div>'}
    ${cityMapsHtml(p)}
    ${p.lat != null && p.lon != null ? `<div class="muted">この案件の位置:<span style="user-select:all">${p.lat.toFixed(6)}, ${p.lon.toFixed(6)}</span>${p.address ? `(${esc(p.address)})` : ''}</div>` : ''}`;
}
function dealHtml(p) {
    const y = thisYear();
    const inp = dealInputs(p);
    let head;
    let vac = '';
    let built = '';
    try {
        const s = dealScore(inp, y);
        vac = estimateVacancy(inp.svObs, y).text;
        built = estimateBuilt(inp.builtAbsentYear, inp.builtPresentYear, y)?.text ?? '未入力';
        head = `<h3 style="margin:14px 0 4px">厚さ <span style="font-size:24px">${s.score}</span>点 <span class="muted" style="font-size:12px">材料 ${s.filled}/${MATERIAL_COUNT}・重みは仮</span></h3>
      <div class="muted" style="line-height:1.7">${s.reasons.map((r) => `<span class="tag ${r.delta >= 0 ? 'g' : 'r'}">${r.delta >= 0 ? '+' : ''}${r.delta}</span>${esc(r.text)}`).join('<br>') || '加点・減点の材料はまだありません'}</div>
      ${s.missing.length ? `<div class="muted">未入力:${esc(s.missing.join('・'))}</div>` : ''}`;
    }
    catch (e) {
        head = `<p class="tag r">厚さを計算できません:${esc(e.message)}</p>`;
    }
    const obs = [...(inp.svObs ?? [])].sort((a, b) => b.year - a.year);
    const label = (s) => SV_STATES.find((x) => x.id === s)?.label ?? s;
    const years = [];
    for (let k = y; k >= 2008; k--)
        years.push(k);
    const land = [
        `前の道の種別:${p.roadType ? esc(ROAD_TYPES.find((t) => t.id === p.roadType)?.label ?? '') : '未入力'}${p.flagLot ? '(旗竿地)' : ''}`,
        `ハザード:${inp.hazard === 'none' ? '区域外' : inp.hazard === 'some' ? '区域内' : '未入力'}`,
        `間口:${inp.frontageM != null ? `${inp.frontageM}m` : '未入力'}`,
        `前の道:${inp.roadWidthM != null ? `${inp.roadWidthM}m` : '未入力'}`
    ].join(' / ');
    return `${head}
    <h4 style="margin:12px 0 2px">現地の様子(押すだけ)</h4>
    <div class="muted">家の前で見た様子を押して記録します。もう一度押すと外れます。${p.siteCheckedAt ? `最終の記録:${esc(p.siteCheckedAt)}` : 'まだ記録していません'}</div>
    <div class="row" style="flex-wrap:wrap">${SITE_SIGNS.map((s) => `<button class="btn sm${p.siteSigns?.includes(s.id) ? ' primary' : ''}" data-sign="${s.id}">${esc(s.label)}</button>`).join('')}</div>
    ${p.siteSigns == null ? '<div class="row"><button class="btn sm" data-sign="">見たが、どれも当てはまらない</button></div>' : ''}
    <h4 style="margin:12px 0 2px">ストリートビューの記録</h4>
    <div class="muted">「家の正面を開く」→ Googleマップで時計のマーク(その他の日付)から昔の写真を選び、年ごとの様子をここで押して記録します。写真はアプリに保存しません。</div>
    <div class="row"><button class="btn sm" data-d="sv">家の正面を開く</button></div>
    <div>${esc(vac)}</div>
    ${obs.map((o) => `<div class="row" style="margin:2px 0">${o.year}年 ${esc(label(o.state))} <button class="btn sm" data-del="${o.year}|${o.state}">消す</button></div>`).join('')}
    <div class="row"><select id="sv-year">${years.map((k) => `<option>${k}</option>`).join('')}</select></div>
    <div class="row">${SV_STATES.map((s) => `<button class="btn sm" data-s="${s.id}">${esc(s.label)}</button>`).join('')}</div>
    <h4 style="margin:12px 0 2px">築年・土地</h4>
    <div>築年:${esc(built)}</div>
    <div class="muted">${land}</div>
    <div class="row"><button class="btn sm" data-d="land">築年・道の種別・間口などを入力</button></div>
    ${rebuildHtml(p)}
    ${hazardHtml(p)}
    ${zoningHtml(p)}`;
}
function bindDeal(sh, p) {
    const save = async (fields) => {
        await commit([mk('property_upsert', { id: p.id, source: 'manual', fields })]);
        openPropSheet(p.id);
    };
    sh.querySelector('[data-d="hz"]')?.addEventListener('click', () => void checkHazards(p));
    sh.querySelector('[data-d="zn"]')?.addEventListener('click', () => void lookupZoning(p));
    sh.querySelectorAll('[data-sign]').forEach((b) => b.addEventListener('click', () => {
        const id = b.dataset['sign'] ?? '';
        const cur = new Set(p.siteSigns ?? []);
        if (id) {
            if (cur.has(id))
                cur.delete(id);
            else
                cur.add(id);
        }
        void save({ siteSigns: [...cur], siteCheckedAt: new Date().toLocaleDateString('sv-SE') });
    }));
    sh.querySelector('[data-d="hz-set"]')?.addEventListener('click', (ev) => {
        const v = ev.currentTarget.dataset['v'];
        if (v === 'some' || v === 'none')
            void save({ hazard: v });
    });
    sh.querySelector('[data-d="sv"]')?.addEventListener('click', () => {
        const u = svUrlFor(p);
        if (!u)
            return toast('この案件には位置がありません');
        void S.api.openExternal(u);
    });
    sh.querySelectorAll('[data-s]').forEach((b) => b.addEventListener('click', () => {
        const year = Number(sh.querySelector('#sv-year')?.value);
        const state = b.dataset['s'];
        // 同じ年の記録は置き換える(1年に1つ)
        const next = [...(p.svObs ?? []).filter((o) => o.year !== year), { year, state }];
        try {
            estimateVacancy(next, thisYear());
        }
        catch (e) {
            return toast(e.message);
        }
        void save({ svObs: next });
    }));
    sh.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', () => {
        const [yy, st] = b.dataset['del'].split('|');
        void save({ svObs: (p.svObs ?? []).filter((o) => !(o.year === Number(yy) && o.state === st)) });
    }));
    sh.querySelector('[data-d="land"]')?.addEventListener('click', () => {
        const inp = dealInputs(p);
        const opt = (v, cur, text) => `<option value="${v}" ${cur === v ? 'selected' : ''}>${text}</option>`;
        modal(`<h3>厚さの材料</h3>
      <div class="muted">築年は、地図の左上の「昔の写真」で年代を動かして見比べて入れます。わかる方だけでかまいません。</div>
      <div class="row"><label>家が写っていない最後の年</label><input type="number" name="absent" placeholder="例 1974" value="${inp.builtAbsentYear ?? ''}"></div>
      <div class="row"><label>家が写っている最初の年</label><input type="number" name="present" placeholder="例 1985" value="${inp.builtPresentYear ?? ''}"></div>
      <div class="row"><label>前の道の種別</label><select name="roadType">${opt('', p.roadType, '未入力')}${ROAD_TYPES.map((t) => opt(t.id, p.roadType, t.label)).join('')}</select></div>
      <div class="row"><label>旗竿地(通路の奥)</label><select name="flagLot">${opt('', p.flagLot ? 'yes' : '', 'いいえ')}${opt('yes', p.flagLot ? 'yes' : '', 'はい')}</select></div>
      <div class="muted">前の道の種別は、市役所の建築の窓口で確かめます(市の無料の地図は営利目的の利用が禁止なので使いません)。判定は目安です。</div>
      <div class="muted">ハザードは、案件の画面の「この場所のハザードを調べる」で確かめられます。</div>
      <div class="row"><label>ハザード</label><select name="hazard">${opt('', inp.hazard, '未入力')}${opt('none', inp.hazard, '浸水・土砂の区域外')}${opt('some', inp.hazard, '区域内')}</select></div>
      <div class="muted">間口・道幅は、地図の 📏 で測って「近くの案件の間口にする」でも入れられます。</div>
      <div class="row"><label>間口(m)</label><input type="number" step="0.1" name="front" value="${inp.frontageM ?? ''}"></div>
      <div class="row"><label>前の道の幅(m)</label><input type="number" step="0.1" name="road" value="${inp.roadWidthM ?? ''}"></div>
      <div class="row"><button class="btn primary" data-m="ok">保存</button><button class="btn" data-m="cancel">やめる</button></div>`, {
            ok: async (r) => {
                const n = (name) => (val(r, name).trim() === '' ? null : Number(val(r, name)));
                const fields = {
                    builtAbsentYear: n('absent'),
                    builtPresentYear: n('present'),
                    roadType: (val(r, 'roadType') || null),
                    flagLot: val(r, 'flagLot') === 'yes',
                    hazard: val(r, 'hazard') || null,
                    frontageM: n('front'),
                    roadWidthM: n('road')
                };
                const check = {
                    builtAbsentYear: fields['builtAbsentYear'] ?? undefined,
                    builtPresentYear: fields['builtPresentYear'] ?? undefined,
                    frontageM: fields['frontageM'] ?? undefined,
                    roadWidthM: fields['roadWidthM'] ?? undefined
                };
                try {
                    if (check.builtAbsentYear != null && check.builtPresentYear == null)
                        throw new RangeError('「家が写っている最初の年」も入れてください');
                    estimateBuilt(check.builtAbsentYear, check.builtPresentYear, thisYear());
                    dealScore(check, thisYear());
                }
                catch (e) {
                    return toast(e.message, 4000);
                }
                closeModal();
                await save(fields);
            }
        });
    });
}
/**
 * 撮影して登録する。target があればその場所(地図で打ったピン)、無ければ撮影した場所。
 * 先にカメラ → そのあと種類・熱・現地の様子をボタンで選んで「登録」。
 */
async function captureAndRegister(target = null) {
    let photo;
    try {
        photo = await S.api.capturePhoto();
    }
    catch (e) {
        return toast(`撮影できませんでした: ${e instanceof Error ? e.message : e}`);
    }
    if (!photo)
        return toast('撮影をやめました。ピンはそのまま残っています');
    const here = photo.lat != null && photo.lon != null ? { lat: photo.lat, lon: photo.lon } : S.me && S.proj ? S.proj.toLL(S.me) : null;
    openQuickForm(target ?? here, here, [photo.photoId]);
}
/** 撮影のあとの入力(大きなボタンで選ぶだけ。文字は任意) */
function openQuickForm(target, shot, photoIds) {
    const st = { kind: 'akiya', heat: 0, signs: new Set() };
    // 住所はピンの位置から自動で(国土地理院。町丁目まで)。手で直してもよい
    const addr = { state: target ? 'loading' : 'none', value: '', typed: false, savedId: null, saving: null };
    const form = ++quickSeq;
    const p = $('panel');
    p.hidden = false;
    p.classList.add('quick');
    const addrNote = () => addr.typed ? '' : addr.state === 'loading' ? '住所を調べています…' : addr.state === 'ok' ? '自動で入れました(町丁目まで・目安)' : addr.state === 'partial' ? '市区町村が分からず、町名だけです' : addr.state === 'error' ? '住所を調べられませんでした(電波など)。あとで案件の画面から調べられます' : target ? '住所が見つかりませんでした' : '';
    const draw = () => {
        const isIos = S.api.kind === 'ios';
        p.innerHTML = `<h2>空き家の登録</h2>
      <div class="qphotos">${photoIds.map((ph) => (isIos ? `<img src="app://photo/${esc(ph)}">` : '<div class="ph">📷</div>')).join('')}<button class="qadd" data-q="more">＋もう1枚</button></div>
      <div class="qlabel">種類</div>
      <div class="qgrid">${PROP_KINDS.map((k) => `<button class="qbtn${st.kind === k.id ? ' on' : ''}" data-k="${k.id}" style="--c:${k.color}"><b>${esc(k.mark)}</b>${esc(k.label)}</button>`).join('')}</div>
      <div class="qlabel">熱(見込みの強さ)</div>
      <div class="qgrid five">${[1, 2, 3, 4, 5].map((n) => `<button class="qbtn${st.heat === n ? ' on' : ''}" data-h="${n}">${n}</button>`).join('')}</div>
      <div class="qlabel">現地の様子(当てはまるものを押す)</div>
      <div class="qchips">${SITE_SIGNS.map((g) => `<button class="qchip${st.signs.has(g.id) ? ' on' : ''}" data-g="${g.id}">${esc(g.label)}</button>`).join('')}</div>
      <div class="qlabel">住所</div>
      <input id="q-addr" type="text" style="width:100%;box-sizing:border-box" placeholder="${addr.state === 'loading' ? '調べています…' : '例: 大阪市阿倍野区松崎町一丁目'}" autocomplete="off">
      <div class="muted" id="q-addr-note">${esc(addrNote())}</div>
      <div class="qlabel">メモ(なくてもよい)</div>
      <textarea id="q-memo" placeholder="気づいたこと"></textarea>
      <div class="muted">${target ? `ピンの位置 ${target.lat.toFixed(5)}, ${target.lon.toFixed(5)}` : '位置がまだ取れていません(あとで地図で合わせられます)'}</div>
      <div class="qfoot"><button class="btn" data-q="cancel">やめる</button><button class="btn primary big" data-q="save">登録</button></div>`;
        p.querySelectorAll('[data-k]').forEach((b) => b.addEventListener('click', () => {
            st.kind = b.dataset['k'];
            keepMemo(draw);
        }));
        p.querySelectorAll('[data-h]').forEach((b) => b.addEventListener('click', () => {
            const n = Number(b.dataset['h']);
            st.heat = st.heat === n ? 0 : n;
            keepMemo(draw);
        }));
        p.querySelectorAll('[data-g]').forEach((b) => b.addEventListener('click', () => {
            const g = b.dataset['g'];
            if (st.signs.has(g))
                st.signs.delete(g);
            else
                st.signs.add(g);
            keepMemo(draw);
        }));
        p.querySelector('[data-q="more"]')?.addEventListener('click', async () => {
            const memo = $('q-memo').value;
            try {
                const ph = await S.api.capturePhoto();
                if (ph)
                    photoIds.push(ph.photoId);
            }
            catch (e) {
                toast(`撮影できませんでした: ${e instanceof Error ? e.message : e}`);
            }
            draw();
            $('q-memo').value = memo;
        });
        p.querySelector('[data-q="cancel"]')?.addEventListener('click', () => {
            closeQuick();
            toast('登録をやめました(写真は端末に残っています)。ピンはそのまま残っています');
        });
        p.querySelector('[data-q="save"]')?.addEventListener('click', async () => {
            const memo = $('q-memo').value.trim();
            const address = addrInput()?.value.trim() ?? '';
            const id = uuid();
            const fields = { status: '未調査', kind: st.kind };
            // 手で打った住所は手入力として、自動で入ったままの住所は「取込」として残す(管理表の正しい住所で上書きできるように)
            const autoAddr = address && !addr.typed ? address : '';
            if (address && addr.typed)
                fields['address'] = address;
            // 住所がまだ届いていなければ、届いたときに入れる
            else if (!address && addr.state === 'loading')
                addr.savedId = id;
            if (target) {
                fields['lat'] = target.lat;
                fields['lon'] = target.lon;
                fields['mapUrl'] = googleMapsLinks(target.lat, target.lon).search;
            }
            if (shot) {
                fields['shotLat'] = shot.lat;
                fields['shotLon'] = shot.lon;
            }
            if (st.heat)
                fields['heatRaw'] = heatLabel(st.heat);
            if (st.signs.size) {
                fields['siteSigns'] = [...st.signs];
                fields['siteCheckedAt'] = new Date().toISOString().slice(0, 10);
            }
            if (memo)
                fields['memo'] = memo;
            closeQuick();
            S.draftPin = null;
            renderPinBar();
            const evs = [mk('property_upsert', { id, source: 'manual', fields }), ...photoIds.map((photoId) => mk('property_photo_add', { propertyId: id, photoId }))];
            if (autoAddr)
                evs.push(mk('property_upsert', { id, source: 'import', fields: { address: autoAddr } }));
            addr.saving = commit(evs);
            await addr.saving;
            toast(`${kindInfo(st.kind)?.label ?? '物件'}を登録しました`);
        });
        const ai = addrInput();
        if (ai) {
            ai.value = addr.value;
            ai.addEventListener('input', () => {
                addr.value = ai.value;
                addr.typed = true;
                $('q-addr-note').textContent = '';
            });
        }
    };
    draw();
    if (target) {
        void lookupAddress(S.api, target).then((g) => {
            addr.state = g ? (g.partial ? 'partial' : 'ok') : 'none';
            if (g)
                void addrArrived(g.address);
        }, () => {
            addr.state = 'error';
            void addrArrived(null);
        });
    }
    async function addrArrived(v) {
        if (addr.savedId) {
            const id = addr.savedId;
            addr.savedId = null;
            // 保存が終わってから案件を見る(保存の途中に住所が届いても失わない)
            if (addr.saving)
                await addr.saving.catch(() => undefined);
            const p0 = S.props.get(id);
            if (v && p0 && !p0.address)
                await commit([mk('property_upsert', { id, source: 'import', fields: { address: v } })]);
            return;
        }
        if (v && !addr.typed)
            addr.value = v;
        const ai = addrInput();
        if (!ai || form !== quickSeq)
            return;
        if (!addr.typed)
            ai.value = addr.value;
        ai.placeholder = '例: 大阪市阿倍野区松崎町一丁目';
        $('q-addr-note').textContent = addrNote();
    }
}
/** 登録画面を開いた回数(前の画面の住所が、あとから開いた画面に入らないように) */
let quickSeq = 0;
function addrInput() {
    return $('q-addr');
}
/** 選び直して描き直すときに、書きかけのメモを消さない */
function keepMemo(draw) {
    const memo = $('q-memo')?.value ?? '';
    draw();
    const el = $('q-memo');
    if (el)
        el.value = memo;
}
function closeQuick() {
    const p = $('panel');
    p.hidden = true;
    p.classList.remove('quick');
    p.innerHTML = '';
}
/** 打ったピンの登録ボタン(地図の右下) */
function renderPinBar() {
    const bar = $('pinbar');
    bar.hidden = !S.draftPin;
    if (!S.draftPin)
        return;
    bar.innerHTML = `<button class="pin-x" data-a="pin-clear" aria-label="ピンを消す">✕</button><button class="pin-go" data-a="pin-go">📷 ここを登録</button>`;
    bar.querySelector('[data-a="pin-clear"]')?.addEventListener('click', () => {
        S.draftPin = null;
        renderPinBar();
        drawMap();
    });
    bar.querySelector('[data-a="pin-go"]')?.addEventListener('click', () => {
        if (!S.draftPin || !S.proj)
            return;
        void captureAndRegister(S.proj.toLL(S.draftPin));
    });
}
function setPinMode(on) {
    S.pinMode = on;
    void S.api.kvSet('pinMode', on ? '1' : '0');
    $('btn-pin').classList.toggle('on', on);
    if (!on) {
        S.draftPin = null;
        renderPinBar();
        drawMap();
    }
    toast(on ? 'ピンを打つ:オン(地図をタップした所にピン)' : 'ピンを打つ:オフ(タップで道の確認)');
}
function openPropSheet(id) {
    const p = S.props.get(id);
    if (!p)
        return;
    const sh = $('sheet');
    sh.hidden = false;
    const links = p.lat != null && p.lon != null ? googleMapsLinks(p.lat, p.lon) : null;
    const isIos = S.api.kind === 'ios';
    sh.innerHTML = `<button class="close" data-a="close">閉じる</button>
    <h3 style="margin:0 60px 6px 0">${esc(p.caseNo ?? '新規案件')} ${kindInfo(p.kind) ? `<span class="tag" style="background:${kindInfo(p.kind)?.color};color:#fff">${esc(kindInfo(p.kind)?.label)}</span> ` : ''}<span class="tag">${esc(p.status ?? '未設定')}</span> <span class="tag o">${esc(p.heatRaw ?? '評価なし')}</span></h3>
    <div>${esc(p.memo ?? '')}</div><div class="muted">${esc(p.address ?? '')}${!p.address && p.lat != null && p.lon != null ? '<button class="btn sm" data-a="addr">住所を調べる</button>' : ''}</div>
    ${isIos ? p.photoIds.map((ph) => `<img src="app://photo/${esc(ph)}" style="width:96px;height:96px;object-fit:cover;border-radius:8px;margin:6px 6px 0 0">`).join('') : `<div class="muted">写真 ${p.photoIds.length}枚</div>`}
    ${links ? `<div class="row"><button class="btn sm" data-u="${esc(links.search)}">Googleマップ</button><button class="btn sm" data-u="${esc(links.directions)}">ルート</button><button class="btn sm" data-u="${esc(svUrlFor(p) ?? links.streetView)}">ストリートビュー</button></div>` : ''}
    <div class="row"><button class="btn sm" data-a="edit">メモ・評価を編集</button></div>
    ${dealHtml(p)}`;
    bindDeal(sh, p);
    sh.querySelector('[data-a="close"]')?.addEventListener('click', closeSheet);
    sh.querySelector('[data-a="addr"]')?.addEventListener('click', async (e) => {
        const b = e.currentTarget;
        b.disabled = true;
        b.textContent = '調べています…';
        try {
            const g = await lookupAddress(S.api, { lat: p.lat, lon: p.lon });
            if (!g) {
                toast('住所が見つかりませんでした(編集で入れられます)');
                b.textContent = '見つかりませんでした';
                return;
            }
            await commit([mk('property_upsert', { id: p.id, source: 'import', fields: { address: g.address } })]);
            toast(g.partial ? '町名だけ入れました(市区町村は編集で)' : '住所を入れました(町丁目まで・目安)');
            openPropSheet(p.id);
        }
        catch (err) {
            toast(`住所を調べられませんでした: ${err instanceof Error ? err.message : err}`);
            b.disabled = false;
            b.textContent = '住所を調べる';
        }
    });
    sh.querySelectorAll('[data-u]').forEach((b) => b.addEventListener('click', () => void S.api.openExternal(b.dataset['u'])));
    sh.querySelector('[data-a="edit"]')?.addEventListener('click', () => {
        modal(`<h3>編集</h3><div class="row"><label>案件番号</label><input type="text" name="caseNo" value="${esc(p.caseNo ?? '')}"></div>
      <div class="row"><label>種類</label><select name="kind"><option value="">未設定</option>${PROP_KINDS.map((k) => `<option value="${k.id}" ${p.kind === k.id ? 'selected' : ''}>${esc(k.label)}</option>`).join('')}</select></div>
      <div class="row"><label>住所</label><input type="text" name="address" value="${esc(p.address ?? '')}"></div>
      <div class="row"><label>熱評価</label><input type="text" name="heat" value="${esc(p.heatRaw ?? '')}"></div>
      <div class="row"><label>状態</label><select name="status">${['未調査', '所有者確認済み', '訪問予定', '交渉中'].map((s) => `<option ${p.status === s ? 'selected' : ''}>${s}</option>`).join('')}</select></div>
      <div class="row"><label>メモ</label><textarea name="memo">${esc(p.memo ?? '')}</textarea></div>
      <div class="row"><label>次回期限</label><input type="text" name="due" placeholder="2026-12-01" value="${esc(p.nextDue ?? '')}"></div>
      <div class="row"><button class="btn primary" data-m="ok">保存</button><button class="btn" data-m="cancel">やめる</button></div>`, {
            ok: async (r) => {
                closeModal();
                const f = { heatRaw: val(r, 'heat'), status: val(r, 'status'), memo: val(r, 'memo') };
                if (val(r, 'kind'))
                    f['kind'] = val(r, 'kind');
                if (val(r, 'caseNo'))
                    f['caseNo'] = val(r, 'caseNo');
                if (val(r, 'address') !== (p.address ?? ''))
                    f['address'] = val(r, 'address');
                if (val(r, 'due'))
                    f['nextDue'] = val(r, 'due');
                await commit([mk('property_upsert', { id: p.id, source: 'manual', fields: f })]);
                openPropSheet(p.id);
            }
        });
    });
}
// ================= 設定 =================
async function saveSettings() {
    await S.api.kvSet('settings', JSON.stringify(S.settings));
}
async function openSettings() {
    const p = $('panel');
    p.hidden = false;
    const sessions = S.sessions.length;
    const tokenSet = await S.api.secretExists('sync');
    const reinfoSet = await S.api.secretExists('reinfolib');
    p.innerHTML = `<button class="close" data-a="close">閉じる</button><h2>設定</h2>
    <h3>調査のしかた</h3>
    <div class="row"><label>見る側</label><select id="se-sides">${['fwd-left', 'fwd-right', 'both'].map((d) => `<option value="${d}" ${S.settings.declaredSides === d ? 'selected' : ''}>${sidesLabel(d)}</option>`).join('')}</select></div>
    <div class="muted">GPSだけでは、どちら側の建物を見たかは分かりません。ここで選んだ内容で、通った道を確認候補にします。住宅街の細い道なら「両側」(1回通れば両側を見る)がおすすめです。「左だけ」「右だけ」にすると、どの道も行きと帰りの2回走る計画になります。</div>
    <label class="chk"><input type="checkbox" id="se-skipridden" ${S.settings.skipRidden !== false ? 'checked' : ''}>一度走った道は、次の計画から外す(同じ道を何度も走らない)</label>
    <div class="row"><label>回る手段</label><select id="se-prof">${Object.keys(PROFILE_LABELS).map((k) => `<option value="${k}" ${(S.settings.profile ?? 'bicycle') === k ? 'selected' : ''}>${PROFILE_LABELS[k]}</option>`).join('')}</select></div>
    <div class="muted">V8 Proは自転車扱いで計画します(自転車が通れない道は避け、通れるか分からない道は「要確認」にして、勝手に通る前提にしません)。徒歩で入り直す場合は、計画の中で停車して歩く区間として扱います。</div>
    <h3>ナビ</h3>
    <label class="chk"><input type="checkbox" id="se-voice" ${S.settings.navVoice !== false ? 'checked' : ''}>声で案内する(曲がる 40〜60m 手前と直前)</label>
    <label class="chk"><input type="checkbox" id="se-precise" ${S.settings.navPrecise !== false ? 'checked' : ''}>ナビ中は位置をいちばん細かく取る(電池を多く使います)</label>
    <label class="chk"><input type="checkbox" id="se-learn" ${S.settings.learnSpeed ? 'checked' : ''}>実際の速さで計画を直す${S.settings.speedLearned ? `(いまの速さ 時速${kmh(S.settings.speedLearned)})` : ''}</label>
    <div class="muted">ナビを使って10分以上走った回の、走っている時の速さを少しずつ計画に入れます(自転車だけ)。</div>
    <h3>表示する日</h3>
    <div class="row"><select id="se-date"><option value="today" ${S.dateMode === 'today' ? 'selected' : ''}>今日</option><option value="all" ${S.dateMode === 'all' ? 'selected' : ''}>過去すべて</option><option value="date" ${S.dateMode === 'date' ? 'selected' : ''}>日付を指定</option></select><input type="text" id="se-datestr" placeholder="2026-11-22" value="${esc(S.dateStr)}" style="max-width:130px"></div>
    <h3>道路データ</h3>
    <div>${S.graph ? `取込済み: ${S.graph.edges.length}区間 / ${meters(S.graph.totalLength())}` : '未取込'}</div>
    <div class="row"><button class="btn" id="se-import">表示範囲の道路データを取り込む</button></div>
    <div class="row"><button class="btn" id="se-aux">地図にない道を追加</button></div>
    <div class="row"><button class="btn" id="se-area">「このあたりは見た」範囲を登録</button></div>
    <div class="muted">GPSの記録がない過去の調査(記憶・Googleマップのピンの跡)を、おおよその範囲として登録できます。GPSの確認とは区別して表示し、あとから取り消せます。</div>
    <div id="se-areas">${areaBatchesHtml()}</div>
    <div class="muted">私道や新しい道など、地図(OpenStreetMap)に無い道は、ここで手で追加できます(確認率の母数にも入ります)。</div>
    <h3>データの保存と同期</h3>
    <div class="muted">記録は、まず端末に保存されます(記録 ${sessions}回分)。同期先を設定すると、通信できる時に自動で送ります。同じ記録を再送しても増えません。</div>
    <div class="row"><label>同期先URL</label><input type="url" id="se-sync" placeholder="https://" value="${esc(S.settings.syncUrl)}"></div>
    <div class="row"><label>合言葉</label><input type="password" id="se-token" placeholder="${tokenSet ? '設定済み(変更する時だけ入力)' : '未設定'}" autocomplete="off"></div>
    <div class="row"><button class="btn" id="se-sync-now">いま同期する</button><button class="btn" id="se-backup">バックアップを書き出す</button></div>
    <h3>不動産情報ライブラリ(国交省)</h3>
    <div class="muted">案件の用途地域・建蔽率・容積率・地価を調べるのに使います。申請して届いたキーを入れてください(無料)。キーは iPhone の安全な保管場所(Keychain)にしまい、画面やバックアップには出しません。</div>
    <div class="row"><label>APIキー</label><input type="password" id="se-reinfo" placeholder="${reinfoSet ? '設定済み(変更する時だけ入力)' : '未設定'}" autocomplete="off"></div>
    <div class="row"><button class="btn primary" id="se-save">設定を保存</button></div>
    <h3>表示の説明</h3>${legendHtml()}`;
    bindPanel(p);
    $('se-save').addEventListener('click', async () => {
        S.settings.declaredSides = $('se-sides').value;
        const pv = $('se-prof').value;
        S.settings.profile = (pv || 'bicycle');
        S.settings.syncUrl = $('se-sync').value.trim();
        const tok = $('se-token').value;
        if (tok)
            await S.api.secretSet('sync', tok);
        const rk = $('se-reinfo').value.trim();
        if (rk)
            await S.api.secretSet('reinfolib', rk);
        S.settings.navVoice = $('se-voice').checked;
        S.settings.navPrecise = $('se-precise').checked;
        S.settings.learnSpeed = $('se-learn').checked;
        S.settings.skipRidden = $('se-skipridden').checked;
        if (S.navOn)
            void S.api.setNav(S.settings.navPrecise, true).catch(() => { });
        S.dateMode = $('se-date').value;
        S.dateStr = $('se-datestr').value;
        await saveSettings();
        if (S.status?.state === 'recording' && S.status.sessionId)
            await commit([mk('session_sides', { sessionId: S.status.sessionId, declaredSides: S.settings.declaredSides })]);
        await reloadAll();
        renderAll();
        p.hidden = true;
        toast('設定を保存しました');
    });
    $('se-sync-now').addEventListener('click', () => void doSync(true));
    $('se-backup').addEventListener('click', async () => {
        const r = await S.api.exportBackup();
        toast(r.ok ? 'バックアップを書き出しました(共有先を選んでください)' : 'バックアップに失敗しました');
    });
    $('se-import').addEventListener('click', () => importArea());
    $('se-aux').addEventListener('click', () => startAux());
    $('se-area').addEventListener('click', () => openAreaStart());
    p.querySelectorAll('[data-undo-batch]').forEach((b) => b.addEventListener('click', () => {
        const batch = b.dataset['undoBatch'];
        const targets = S.events.filter((e) => e.type === 'inspect_manual' && e.data['batch'] === batch && !S.cov.revoked.has(e.id));
        modal(`<h3>この範囲の登録を取り消しますか</h3><p>${targets.length}区間の「おおよそ見た」登録を取り消します。履歴には残り、GPSで確認した分は変わりません。</p>
        <div class="row"><button class="btn danger" data-m="ok">取り消す</button><button class="btn" data-m="cancel">やめる</button></div>`, {
            ok: async () => {
                closeModal();
                await commit(targets.map((t) => mk('revoke', { targetId: t.id, reason: '範囲の登録を取り消し' })));
                toast(`${targets.length}区間の登録を取り消しました`);
                void openSettings();
            }
        });
    }));
}
/** 登録した「見た範囲」を、登録の単位(batch)ごとに一覧にする */
function areaBatchesHtml() {
    const by = new Map();
    for (const e of S.events) {
        if (e.type !== 'inspect_manual' || !e.data['batch'] || S.cov.revoked.has(e.id))
            continue;
        const k = String(e.data['batch']);
        const cur = by.get(k) ?? { ts: e.ts, n: 0, acc: Number(e.data['accuracyM'] ?? 0), note: String(e.data['note'] ?? '') };
        cur.n++;
        by.set(k, cur);
    }
    if (!by.size)
        return '';
    return [...by.entries()]
        .map(([k, v]) => `<div class="item">登録した範囲: ${new Date(v.ts).toLocaleDateString('ja-JP')} / ${v.n}区間 / 誤差約${v.acc}m<div class="muted">${esc(v.note)}</div><button class="btn sm danger" data-undo-batch="${esc(k)}">この範囲を取り消す</button></div>`)
        .join('');
}
// ================= 背景の写真(最新・昔)と重ねる情報(ハザード)。選んだときだけ国土地理院から読む =================
/** 左上の切り替え:衛星・地図・昔の写真。昔の写真は棒の丸を左右に動かして年代を変える(右端は最新) */
function renderLayers() {
    const base = findLayer(S.layers.base);
    const isOld = !!base && base.id.startsWith('photo');
    renderCredit();
    const bar = $('layerbar');
    bar.hidden = false;
    const seg = (id, text, on) => `<button class="seg${on ? ' on' : ''}" data-b="${id}">${esc(text)}</button>`;
    const stops = sliderStops(S.oldAvail);
    const idx = sliderIndexOf(stops, isOld ? S.layers.base : null);
    bar.innerHTML = `<div class="segs">${seg('aerial', '衛星', S.layers.base === 'aerial')}${seg('std', '地図', S.layers.base === 'std')}${seg('old', '昔の写真', isOld)}</div>
    ${isOld ? `<div class="oldrow"><span class="yr" id="old-yr">${esc(base?.short ?? '')}</span><input type="range" id="old-range" min="0" max="${stops.length - 1}" step="1" value="${idx}"><span class="muted">最新</span></div>
    <div class="muted" style="padding:0 6px 2px">${S.oldAvail ? `この辺りの写真 ${stops.length - 1}年代` : 'この辺りにある年代を調べています…'}</div>` : ''}`;
    bar.querySelectorAll('[data-b]').forEach((b) => b.addEventListener('click', () => {
        const id = b.dataset['b'];
        void setBase(id === 'old' ? S.lastOld : id);
    }));
    const r = bar.querySelector('#old-range');
    if (r) {
        // 動かしている間は年の表示だけ変え、止めた所で写真を切り替える(読み込みを減らして滑らかに)
        r.addEventListener('input', () => {
            const l = stops[Number(r.value)] ?? stops[stops.length - 1];
            $('old-yr').textContent = l.id === 'aerial' ? '最新' : l.short;
        });
        r.addEventListener('change', () => void setBase((stops[Number(r.value)] ?? stops[stops.length - 1]).id));
    }
}
async function setBase(id) {
    const l = findLayer(id);
    if (!l)
        return;
    if (!S.proj)
        toast('先に道路データかピンを取り込んでください(写真の位置を合わせるのに使います)', 4000);
    S.layers.base = l.id;
    if (l.id.startsWith('photo')) {
        S.lastOld = l.id;
        void S.api.kvSet('layers.lastOld', l.id);
        // 昔の写真は拡大したときだけ出る(粗い段の写真が無い)
        const z = l.minZoom;
        if (z >= 15)
            toast(`${l.label}:拡大すると出ます。写っていない地域・年もあります`, 2500);
    }
    await S.api.kvSet('layers.base2', l.id);
    renderLayers();
    drawMap();
    if (l.id.startsWith('photo'))
        void probeOld();
}
/**
 * いま見ている場所(画面の真ん中)に、どの年代の写真があるかを調べる(各年代の画像を1枚ずつ読んでみる)。
 * 写真の無い年に棒が止まって白くならないようにするため。場所が大きく変わったときだけ調べ直す。
 */
async function probeOld() {
    if (!S.proj)
        return;
    const b = mapView.viewBounds();
    const c = S.proj.toLL({ x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 });
    const t = tileAt(c, 16);
    const key = `${t.x}/${t.y}`;
    if (key === S.oldProbeKey)
        return;
    S.oldProbeKey = key;
    const ok = await Promise.all(OLD_PHOTOS.map((l) => new Promise((res) => {
        const img = new Image();
        img.onload = () => res(true);
        img.onerror = () => res(false);
        img.src = l.url(t);
    })));
    if (S.oldProbeKey !== key)
        return;
    S.oldAvail = new Set(OLD_PHOTOS.filter((_, i) => ok[i]).map((l) => l.id));
    const cur = S.layers.base;
    // 選んでいた年がこの辺りに無ければ、一番近い年へ
    if (cur && cur.startsWith('photo') && !S.oldAvail.has(cur)) {
        const stops = sliderStops(S.oldAvail);
        const next = stops[sliderIndexOf(stops, cur)];
        if (next && next.id !== cur) {
            toast(`${findLayer(cur)?.short}年の写真はこの辺りに無いので、${next.id === 'aerial' ? '最新' : next.short}年にしました`, 3000);
            return setBase(next.id);
        }
    }
    renderLayers();
}
function legendHtml() {
    return `<div class="muted" style="line-height:1.9">
  <span class="sw" style="display:inline-block;width:34px;border-top:4px solid #1565c0;vertical-align:middle"></span>青い実線: GPSで通った道(調査中=太、移動だけ=細)<br>
  <span style="display:inline-block;width:34px;border-top:4px solid #1e8e3e;vertical-align:middle"></span>緑の実線+✓: 外観の確認が済んだ区間(左右別)<br>
  <span style="display:inline-block;width:34px;border-top:4px dotted #1e8e3e;vertical-align:middle"></span>緑の点線+≒: 記憶・おおよその範囲として登録(GPSの根拠なし)<br>
  <span style="display:inline-block;width:34px;border-top:4px dashed #81c995;vertical-align:middle"></span>薄い緑の破線: 調査中に通った・確認待ち<br>
  <span style="display:inline-block;width:34px;border-top:4px dotted #7b1fa2;vertical-align:middle"></span>紫の点線+▶: これから回る予定の道<br>
  <b style="color:#f57c00">◆!</b> オレンジ: あとで戻る / <b style="color:#f57c00">◆?</b> 位置が不確か<br>
  <b>✕</b> 通行不可・立入不可・対象外 / <b style="color:#b3261e">⚠</b> GPS欠測(線で結びません)</div>`;
}
// ================= 道路データの取込(第三者サービスへ送信するため確認) =================
function importArea() {
    const b = mapView.viewBounds();
    const proj = S.proj ?? (S.me ? null : null);
    if (!proj && !S.me) {
        return toast('位置がまだ取得できていません。屋外で現在地を取得してから取り込んでください。', 4500);
    }
    const pr = S.proj;
    const sw = pr.toLL({ x: Math.max(b.minX, (S.me?.x ?? 0) - 700), y: Math.max(b.minY, (S.me?.y ?? 0) - 700) });
    const ne = pr.toLL({ x: Math.min(b.maxX, (S.me?.x ?? 0) + 700), y: Math.min(b.maxY, (S.me?.y ?? 0) + 700) });
    const box = { south: Math.min(sw.lat, ne.lat), west: Math.min(sw.lon, ne.lon), north: Math.max(sw.lat, ne.lat), east: Math.max(sw.lon, ne.lon) };
    modal(`<h3>道路データを取り込みます</h3>
    <p>第三者のサービス(OpenStreetMapのデータを配信する Overpass API / overpass-api.de)へ、次の範囲だけを送信します。</p>
    <p><b>送る内容:</b> 範囲の緯度経度(南西 ${box.south.toFixed(4)}, ${box.west.toFixed(4)} / 北東 ${box.north.toFixed(4)}, ${box.east.toFixed(4)})のみ。<br><b>送らない内容:</b> GPSの記録・案件・写真・所有者情報。</p>
    <p class="muted">無料の公開サーバーです(費用はかかりません)。利用制限があるため、取り込んだデータは端末に保存して再利用します。データは ODbL ライセンスで、画面に出典を表示します。</p>
    <div class="row"><button class="btn primary" data-m="ok">送信して取り込む</button><button class="btn" data-m="cancel">やめる</button></div>`, {
        ok: async () => {
            closeModal();
            try {
                const q = buildOverpassQuery(box);
                const r = await S.api.httpPost('https://overpass-api.de/api/interpreter', `data=${encodeURIComponent(q)}`, { contentType: 'application/x-www-form-urlencoded' });
                if (r.status !== 200)
                    throw new Error(`サーバー応答 ${r.status}`);
                const j = JSON.parse(r.body);
                const origin = S.proj ? { lat: S.proj.lat0, lon: S.proj.lon0 } : { lat: (box.south + box.north) / 2, lon: (box.west + box.east) / 2 };
                await S.api.kvSet('graph.v1', JSON.stringify({ origin, overpass: j, importedAt: Date.now() }));
                await loadGraph();
                await reloadAll();
                renderAll();
                mapView.fit();
                toast(`道路データを取り込みました(${S.graph?.edges.length ?? 0}区間)`);
            }
            catch (e) {
                toast(`取り込めませんでした: ${e instanceof Error ? e.message : e}`, 5000);
            }
        }
    });
}
// ================= Googleマップのピンの取り込み =================
// 端末内で読み取るだけで、外部には何も送りません。ピンは案件として追加するだけで、道の確認状態は変えません。
function openPinImport() {
    modal(`<h3>Googleマップのピンを取り込む</h3>
    <p class="muted">書き出したファイル(GeoJSON / KML / CSV)を選ぶか、中身を貼り付けてください。<b>外部には送信しません。</b>ピンは「案件」として追加されるだけで、道を調査済みにはしません。</p>
    <div class="row"><input type="file" id="pi-file" accept=".json,.geojson,.kml,.csv,.txt,application/json,text/csv,text/plain,application/vnd.google-earth.kml+xml"></div>
    <div class="row"><textarea name="text" id="pi-text" rows="4" placeholder="ファイルが選べない場合は、ここに貼り付け" style="width:100%"></textarea></div>
    <div class="row"><button class="btn primary" data-m="read">内容を確認する</button><button class="btn" data-m="cancel">やめる</button></div>`, {
        read: (v) => {
            const text = val(v, 'text');
            if (!text.trim())
                return toast('ファイルを選ぶか、内容を貼り付けてください');
            showPinPreview(text);
        }
    });
    const f = $('pi-file');
    f.addEventListener('change', async () => {
        const file = f.files?.[0];
        if (!file)
            return;
        try {
            $('pi-text').value = await file.text();
            toast(`${file.name} を読み込みました。「内容を確認する」を押してください`);
        }
        catch {
            toast('ファイルを読み込めませんでした');
        }
    });
}
function showPinPreview(text) {
    const r = parsePins(text);
    const have = new Set([...S.props.keys()]);
    const evs = pinsToEvents(r.pins, { ts: Date.now(), dev: S.deviceId }, (a, b) => googleMapsLinks(a, b).search);
    const ids = evs.map((e) => String(e.data['id']));
    const fresh = ids.filter((i) => !have.has(i)).length;
    const existing = [...S.props.values()];
    let nearExisting = 0;
    for (const p of r.pins)
        if (nearby(existing, { lat: p.lat, lon: p.lon }, 15).some((x) => !ids.includes(x.p.id)))
            nearExisting++;
    const fmt = { geojson: 'GeoJSON(保存した場所)', kml: 'KML(マイマップ)', csv: 'CSV(保存リスト)', unknown: '不明' }[r.format];
    const sample = r.pins.slice(0, 3).map((p) => `<li>${esc(p.title)} <span class="muted">${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}</span></li>`).join('');
    const skipped = r.skipped.slice(0, 5).map((s) => `<li>${esc(s.title)}: ${esc(s.reason)}</li>`).join('');
    if (!r.pins.length) {
        modal(`<h3>取り込めるピンがありません</h3><p>形式: ${esc(fmt)}</p><ul class="muted">${skipped}</ul>
      <p class="muted">CSVに位置情報が入っていない場合は、GeoJSON(Googleテイクアウトの「保存した場所」)やマイマップのKMLなど、座標を含む形式で書き出してください。</p>
      <div class="row"><button class="btn" data-m="cancel">閉じる</button></div>`, {});
        return;
    }
    modal(`<h3>取り込み前の確認</h3>
    <div class="kv"><b>形式</b><span>${esc(fmt)}</span><b>読み取れたピン</b><span>${r.pins.length}件</span><b>新しく追加</b><span>${fresh}件</span><b>取り込み済み(再取込)</b><span>${r.pins.length - fresh}件(増えません)</span><b>近くに既存の案件</b><span>${nearExisting}件(統合しません)</span><b>読み取れなかった</b><span>${r.skipped.length}件</span></div>
    <p class="muted">最初の3件: </p><ul>${sample}</ul>
    ${skipped ? `<p class="muted">読み取れなかった例:</p><ul class="muted">${skipped}</ul>` : ''}
    <p class="muted">手入力した案件の内容は上書きしません。取り込んだピンは「未調査」の案件になり、道の確認状態は変わりません。まず1件だけ試して、地図上の位置を見てから全部を取り込むこともできます。</p>
    <div class="row"><button class="btn" data-m="one">まず1件だけ取り込む(試し)</button><button class="btn primary" data-m="all">${r.pins.length}件すべて取り込む</button><button class="btn" data-m="cancel">やめる</button></div>`, {
        one: async () => {
            await importPins(r.pins.slice(0, 1));
        },
        all: async () => {
            await importPins(r.pins);
        }
    });
}
async function importPins(pins) {
    closeModal();
    if (!S.proj) {
        // 道路データも記録もまだ無い場合は、最初のピンを地図の基準にする(位置の表示だけに使う)
        S.proj = new Projection(pins[0].lat, pins[0].lon);
    }
    const evs = pinsToEvents(pins, { ts: Date.now(), dev: S.deviceId }, (a, b) => googleMapsLinks(a, b).search).map((e) => {
        e.data['fields']['status'] = '未調査';
        return e;
    });
    const before = S.props.size;
    await commit(evs);
    const added = S.props.size - before;
    toast(`${pins.length}件を読み込み、新しく${added}件を追加しました。道の確認状態は変えていません`, 4500);
    const p0 = S.props.get(String(evs[0].data['id']));
    if (p0?.lat != null && p0.lon != null && S.proj) {
        const xy = S.proj.toXY({ lat: p0.lat, lon: p0.lon });
        mapView.centerOn(xy.x, xy.y, 2.5);
    }
}
// ================= 「このあたりは見た」範囲の登録 =================
function openAreaStart() {
    if (!S.graph || !S.proj)
        return toast('先に道路データを取り込んでください');
    $('panel').hidden = true;
    const n = suggestFromPins().length;
    modal(`<h3>「このあたりは見た」範囲の登録</h3>
    <p class="muted">GPSの記録が無い過去の調査を、<b>おおよその範囲</b>として登録します。範囲の中の道は「記憶・おおよそ」の確認済みとして、GPSの確認とは区別して表示します(あとから取り消せます)。ピンがある場所=調べた道、とは自動では扱いません。</p>
    <div class="row"><button class="btn primary" data-m="draw">自分で範囲を描く</button></div>
    <div class="row"><button class="btn" data-m="sug" ${n ? '' : 'disabled'}>ピンの集まりから候補を出す(${n}か所)</button></div>
    <div class="row"><button class="btn" data-m="cancel">やめる</button></div>`, {
        draw: () => {
            closeModal();
            beginArea([]);
        },
        sug: () => {
            closeModal();
            openAreaSuggestions();
        }
    });
}
function suggestFromPins() {
    if (!S.proj)
        return [];
    const pr = S.proj;
    const pts = [...S.props.values()].filter((p) => p.lat != null && p.lon != null).map((p) => pr.toXY({ lat: p.lat, lon: p.lon }));
    return suggestAreas(pts, { eps: 150, minPts: 3, buffer: 60 });
}
function openAreaSuggestions() {
    const g = S.graph;
    const list = suggestFromPins();
    const rows = list
        .map((a, i) => {
        const ed = edgesInPolygon(g, a.polygon);
        const len = ed.reduce((t, ei) => t + g.edges[ei].len, 0);
        return `<div class="item" data-i="${i}"><b>候補${i + 1}</b> ピン${a.pins.length}件 / 道路${ed.length}区間・${meters(len)}</div>`;
    })
        .join('');
    const p = $('panel');
    p.hidden = false;
    p.innerHTML = `<button class="close" data-a="close">閉じる</button><h2>見た範囲の候補</h2>
    <p class="muted">ピンが近くに固まっている場所を、範囲の候補にしました(各ピンから60m外まで)。選ぶと地図に範囲が表示されます。形は手で直せます。この時点では何も登録されません。</p>
    <div class="list">${rows || '<div class="item muted">候補がありません</div>'}</div>`;
    bindPanel(p);
    p.querySelectorAll('[data-i]').forEach((d) => d.addEventListener('click', () => {
        const a = list[Number(d.dataset['i'])];
        p.hidden = true;
        beginArea(a.polygon.map((q) => ({ x: q.x, y: q.y })));
        const xs = a.polygon.map((q) => q.x);
        const ys = a.polygon.map((q) => q.y);
        mapView.centerOn((Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2, 1.5);
    }));
}
/** 計画の範囲を地図で囲む(タップで角を置く/指でなぞる) */
function beginPlanArea() {
    $('panel').hidden = true;
    S.planAreaEdges = null;
    S.areaPurpose = 'plan';
    S.areaDraft = [];
    S.areaTrace = true;
    mapView.traceMode = true;
    renderAreaBar();
    drawMap();
}
function endAreaDraft() {
    S.areaDraft = null;
    S.areaPurpose = 'seen';
    S.areaTrace = false;
    mapView.traceMode = false;
    $('sheet').hidden = true;
    drawMap();
}
function renderPlanAreaBar() {
    const d = S.areaDraft;
    const g = S.graph;
    if (!d || !g)
        return;
    const sh = $('sheet');
    sh.hidden = false;
    const prev = S.planArea;
    S.planArea = d.length >= 3 ? d : null;
    const inside = S.planArea ? requiredEdges('area').required : [];
    S.planArea = prev;
    const len = inside.reduce((t, ei) => t + g.edges[ei].len, 0);
    sh.innerHTML = `<h3 style="margin:0 0 6px">回る範囲を囲む</h3>
    <div class="muted">${S.areaTrace ? '指で範囲のまわりをなぞってください(2本指で拡大・縮小)。' : '地図を順にタップして範囲の角を置いてください。'}いま ${d.length}点</div>
    <div class="kv"><b>範囲内のまだ回っていない道</b><span>${d.length >= 3 ? `${inside.length}区間・${meters(len)}` : '--'}</span></div>
    ${d.length >= 3 && inside.length === 0 ? '<div class="muted" style="color:#b3261e">この範囲には、まだ回っていない道がありません(走った道・確認した道・家の面していない道は外しています)。もう少し広く囲んでください。</div>' : ''}
    <div class="row"><button class="btn sm" data-a="pa-mode">${S.areaTrace ? 'タップで角を置く' : '指でなぞる'}</button><button class="btn sm" data-a="pa-undo" ${d.length ? '' : 'disabled'}>${S.areaTrace ? '描き直す' : '1点戻す'}</button></div>
    <div class="row"><button class="btn primary" data-a="pa-ok" ${inside.length ? '' : 'disabled'}>この範囲で道順を作る</button><button class="btn danger" data-a="pa-cancel">やめる</button></div>`;
    sh.querySelector('[data-a="pa-mode"]')?.addEventListener('click', () => {
        S.areaTrace = !S.areaTrace;
        mapView.traceMode = S.areaTrace;
        renderPlanAreaBar();
    });
    sh.querySelector('[data-a="pa-undo"]')?.addEventListener('click', () => {
        if (S.areaTrace)
            S.areaDraft = [];
        else
            S.areaDraft?.pop();
        drawMap();
        renderPlanAreaBar();
    });
    sh.querySelector('[data-a="pa-cancel"]')?.addEventListener('click', () => endAreaDraft());
    sh.querySelector('[data-a="pa-ok"]')?.addEventListener('click', async () => {
        S.planArea = [...d];
        S.planAreaEdges = null;
        S.planScope = 'area';
        endAreaDraft();
        if (await computePlan(reqFor('area', '囲んだ範囲')))
            openRouteConfirm();
        else
            setFlow('start');
    });
}
/** なぞった線を範囲の点にする(近すぎる点は間引く) */
function onTrace(phase, x, y) {
    if (!S.areaDraft)
        return;
    if (phase === 'start')
        S.areaDraft = [{ x, y }];
    else if (phase === 'move') {
        const last = S.areaDraft[S.areaDraft.length - 1];
        const minStep = 10 / Math.max(0.2, mapView.viewScale);
        if (!last || Math.hypot(x - last.x, y - last.y) >= minStep)
            S.areaDraft.push({ x, y });
        drawMap();
        return;
    }
    drawMap();
    renderAreaBar();
}
function beginArea(initial) {
    S.areaPurpose = 'seen';
    S.areaTrace = false;
    mapView.traceMode = false;
    S.areaDraft = initial;
    S.areaOpt = { accuracyM: 100, note: '', batch: `AREA-${uuid().slice(0, 8)}` };
    renderAreaBar();
    drawMap();
}
function renderAreaBar() {
    if (S.areaPurpose === 'plan')
        return renderPlanAreaBar();
    const d = S.areaDraft;
    const g = S.graph;
    if (!d || !g)
        return;
    const sh = $('sheet');
    sh.hidden = false;
    const inside = d.length >= 3 ? edgesInPolygon(g, d) : [];
    const len = inside.reduce((t, ei) => t + g.edges[ei].len, 0);
    const o = S.areaOpt;
    sh.innerHTML = `<h3 style="margin:0 0 6px">「このあたりは見た」範囲を登録</h3>
    <div class="muted">地図を順にタップして範囲の角を置いてください(いま ${d.length}点。3点以上で範囲になります)。</div>
    <div class="kv"><b>範囲内の道</b><span>${d.length >= 3 ? `${inside.length}区間・${meters(len)}` : '--'}</span></div>
    <div class="kv"><b>見た側</b><span>両側として登録</span></div>
    <div class="muted">過去にどちら向きに通ったか分からないため、両側として登録します。片側だけだった道は、あとで区間ごとに取り消せます。</div>
    <div class="row"><label>範囲の誤差(m)</label><input type="number" id="ar-acc" min="10" max="1000" step="10" value="${o.accuracyM}"></div>
    <div class="row"><label>メモ</label><input type="text" id="ar-note" placeholder="例: 2025年秋にこのあたりを回った(記憶)" value="${esc(o.note)}"></div>
    <div class="row"><button class="btn primary" data-a="ar-ok" ${inside.length ? '' : 'disabled'}>この範囲を登録</button><button class="btn" data-a="ar-undo" ${d.length ? '' : 'disabled'}>1点戻す</button><button class="btn danger" data-a="ar-cancel">やめる</button></div>`;
    const readOpts = () => {
        S.areaOpt.accuracyM = Math.max(10, Number($('ar-acc').value) || 100);
        S.areaOpt.note = $('ar-note').value;
    };
    sh.querySelector('[data-a="ar-undo"]')?.addEventListener('click', () => {
        readOpts();
        S.areaDraft?.pop();
        drawMap();
        renderAreaBar();
    });
    sh.querySelector('[data-a="ar-cancel"]')?.addEventListener('click', () => {
        S.areaDraft = null;
        sh.hidden = true;
        drawMap();
    });
    sh.querySelector('[data-a="ar-ok"]')?.addEventListener('click', () => {
        readOpts();
        modal(`<h3>この範囲を「おおよそ見た」として登録します</h3>
      <div class="kv"><b>対象</b><span>${inside.length}区間・${meters(len)}</span><b>見た側</b><span>両側</span><b>範囲の誤差</b><span>約${S.areaOpt.accuracyM}m</span></div>
      <p class="muted">これは記憶・おおよその範囲による登録で、GPSの根拠はありません。地図では緑の点線(≒)で、GPSで確認した道と区別して表示します。登録後も、区間ごと・まとめてのどちらでも取り消せます。</p>
      <div class="row"><button class="btn primary" data-m="ok">登録する</button><button class="btn" data-m="cancel">戻る</button></div>`, {
            ok: async () => {
                closeModal();
                const evs = areaEvents(g, inside, { sides: 'both', accuracyM: S.areaOpt.accuracyM, note: S.areaOpt.note || 'おおよその範囲として登録', batch: S.areaOpt.batch }, { ts: Date.now(), dev: S.deviceId, newId: uuid });
                S.areaDraft = null;
                sh.hidden = true;
                await commit(evs);
                toast(`${inside.length}区間をおおよその範囲として登録しました(取り消せます)`, 4500);
            }
        });
    });
}
// ================= 同期 =================
async function doSync(manual) {
    if (!S.settings.syncUrl) {
        if (manual)
            toast('同期先が未設定です(記録は端末に保存されています)');
        return;
    }
    const result = await syncOnce(S.deviceId, {
        pending: (n) => S.api.pendingSync(n),
        markSynced: (ids) => S.api.markSynced(ids)
    }, {
        async send(batch) {
            const r = await S.api.httpPost(`${S.settings.syncUrl.replace(/\/$/, '')}/sync`, JSON.stringify(batch), { secretKey: 'sync' });
            if (r.status !== 200)
                throw new Error(`同期先の応答 ${r.status}`);
            return JSON.parse(r.body);
        }
    });
    S.syncFail = result.failed ? S.syncFail + 1 : 0;
    S.status = await S.api.getStatus();
    renderStatus();
    if (manual)
        toast(result.failed ? `同期できませんでした(${result.error})。記録は端末に残っています。` : `同期しました(${result.sent}件)`, 4000);
}
let syncTimer = 0;
async function autoSync() {
    if (S.syncFail > 0) {
        const wait = backoffSec(S.syncFail) * 1000;
        if (Date.now() - syncTimer < wait)
            return;
    }
    syncTimer = Date.now();
    await doSync(false);
}
// ================= 配線 =================
function wire() {
    $('controls').addEventListener('click', (ev) => {
        const b = ev.target.closest('button');
        if (b?.dataset['act'])
            void onAct(b.dataset['act']);
    });
    $('tabs').addEventListener('click', (ev) => {
        const b = ev.target.closest('button');
        const t = b?.dataset['tab'];
        if (t === 'confirm')
            openConfirm();
        else if (t === 'plan')
            openPlan();
        else if (t === 'props')
            openProps();
        else if (t === 'settings')
            void openSettings();
    });
    $('btn-locate').addEventListener('click', () => {
        const on = !mapView.following;
        if (on && !S.me)
            return toast('現在地がまだ取得できていません');
        mapView.setFollow(on);
        $('btn-locate').classList.toggle('on', on);
        if (on && S.me)
            mapView.centerOn(S.me.x, S.me.y, Math.max(1.6, 1));
    });
    $('btn-fit').addEventListener('click', () => mapView.fit());
    $('btn-pin').addEventListener('click', () => setPinMode(!S.pinMode));
    $('btn-pin').classList.toggle('on', S.pinMode);
    $('btn-measure').addEventListener('click', startMeasure);
    $('btn-zin').addEventListener('click', () => {
        S.zoomHoldUntil = Date.now() + 15000;
        mapView.zoomBy(2);
    });
    $('btn-zout').addEventListener('click', () => {
        S.zoomHoldUntil = Date.now() + 15000;
        mapView.zoomBy(0.5);
    });
    renderLayers();
}
void boot();
export { haversine, buildGraph };
