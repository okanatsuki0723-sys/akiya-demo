export class Api {
    raw;
    constructor(raw) {
        this.raw = raw;
    }
    c(m, a) {
        return this.raw.call(m, a);
    }
    get kind() {
        return this.raw.kind;
    }
    getStatus = () => this.c('getStatus');
    startSession = (sessionId, mode) => this.c('startSession', { sessionId, mode });
    setMode = (mode) => this.c('setMode', { mode });
    pause = () => this.c('pause');
    resume = () => this.c('resume');
    end = () => this.c('end');
    requestAlways = () => this.c('requestAlways');
    getFixes = (a) => this.c('getFixes', a);
    getGaps = (a) => this.c('getGaps', a);
    getSessions = () => this.c('getSessions');
    appendEvents = (events) => this.c('appendEvents', { events });
    getEvents = () => this.c('getEvents');
    pendingSync = (limit) => this.c('pendingSync', { limit });
    markSynced = (ids) => this.c('markSynced', { ids });
    kvGet = (key) => this.c('kvGet', { key });
    kvSet = (key, value) => this.c('kvSet', { key, value });
    secretSet = (key, value) => this.c('secretSet', { key, value });
    secretExists = (key) => this.c('secretExists', { key });
    /** 不動産情報ライブラリ(国交省)の API。キーはネイティブ側の Keychain から付ける */
    reinfoGet = (api, t) => this.c('reinfoGet', { api, ...t });
    /** 国土地理院の住所検索(ピンの位置 → 市区町村コードと町丁目)と市区町村表。宛先は固定の2つだけ */
    gsiGet = (what, at) => this.c('gsiGet', { what, ...(at ?? {}) });
    httpPost = (url, body, opt = {}) => this.c('httpPost', { url, body, secretKey: opt.secretKey, contentType: opt.contentType });
    capturePhoto = () => this.c('capturePhoto');
    openExternal = (url) => this.c('openExternal', { url });
    /** ナビ中だけ位置をいちばん細かく取る・方位磁針を使う */
    setNav = (accuracy, heading) => this.c('setNav', { accuracy, heading });
    /** ナビの声(端末の読み上げ。ほかの音を小さくして話す) */
    speak = (text) => this.c('speak', { text });
    /** 振動(turn: 1回 / near: 2回 / warn: 注意) */
    haptic = (kind) => this.c('haptic', { kind });
    exportBackup = () => this.c('exportBackup');
    /** 下に敷いた端末の衛星写真(Apple)を、画面の地図と同じ所に合わせる。on=false で隠す。返事は待たない */
    mapCam = (c) => this.raw.post('cam', c);
    on = (cb) => this.raw.on(cb);
}
class IosNative {
    kind = 'ios';
    listeners = [];
    constructor() {
        window.__nativeEmit = (type, payload) => this.listeners.forEach((l) => l(type, payload));
    }
    call(method, args) {
        const h = window.webkit?.messageHandlers?.native;
        if (!h)
            return Promise.reject(new Error('ネイティブ機能に接続できません'));
        return h.postMessage({ method, args: args ?? {} });
    }
    on(cb) {
        this.listeners.push(cb);
    }
    post(name, body) {
        window.webkit?.messageHandlers?.[name]?.postMessage(body);
    }
}
/** ブラウザ用の代替。端末のSQLite・GPS・カメラの代わりにメモリ上で動く */
export class MockNative {
    kind = 'mock';
    fixes = [];
    gaps = [];
    events = [];
    synced = new Set();
    kv = new Map();
    secrets = new Set();
    /** ブラウザ試験用:不動産情報ライブラリの応答(キーは "XKT002/15/x/y" や "XPT002/14/x/y/2026") */
    reinfo = new Map();
    seq = 0;
    pendingGap = null;
    listeners = [];
    status = {
        state: 'idle',
        mode: null,
        sessionId: null,
        lastFixT: null,
        lastHAcc: null,
        auth: 'always',
        fullAccuracy: true,
        fixCount: 0,
        unsyncedFixes: 0,
        unsyncedEvents: 0,
        lowPowerMode: false,
        notificationsOk: true
    };
    /** ブラウザ試験用: 国土地理院の応答を作る(null なら「接続できません」) */
    gsi = null;
    /** 試験用: 国土地理院に問い合わせた回数 */
    gsiCalls = [];
    /** 試験用: 直近の外部リンク */
    opened = [];
    /** 試験用: ナビの設定・話した言葉・振動 */
    nav = { accuracy: false, heading: false };
    spoken = [];
    haptics = [];
    /** ブラウザ試験用:最後に送られた地図の映し方(端末の衛星写真) */
    cams = [];
    /** ブラウザで本当に声を出すか(デモ画面だけ) */
    voiceInBrowser = false;
    /** 試験用: 次の写真撮影の結果 */
    nextPhoto = null;
    on(cb) {
        this.listeners.push(cb);
    }
    post(name, body) {
        if (name === 'cam') {
            this.cams.push(body);
            if (this.cams.length > 50)
                this.cams.shift();
        }
    }
    emit(type, payload) {
        this.listeners.forEach((l) => l(type, payload));
    }
    refresh() {
        this.status.unsyncedFixes = this.fixes.filter((f) => !this.synced.has(f.id)).length;
        this.status.unsyncedEvents = this.events.filter((e) => !this.synced.has(e.id)).length + this.gaps.filter((g) => !this.synced.has(g.id)).length;
        this.status.fixCount = this.fixes.length;
        return { ...this.status };
    }
    /** 試験・デモ用: 方位磁針の値が届いたことにする(ナビ中だけ) */
    pushHeading(deg, acc = 10, t = Date.now()) {
        if (this.nav.heading)
            this.emit('heading', { deg, acc, t });
    }
    /** 試験・デモ用: GPSが1点届いたことにする */
    pushFix(p) {
        if (this.status.state !== 'recording' || !this.status.sessionId)
            return;
        const t = p.t ?? Date.now();
        const prevT = this.status.lastFixT;
        const reason = this.pendingGap ?? (prevT != null && t - prevT > 20000 ? 'no_fix' : null);
        if (reason && prevT != null) {
            this.gaps.push({ id: `gap:${this.status.sessionId}:${prevT}:${reason}`, sessionId: this.status.sessionId, t0: prevT, t1: t, reason });
        }
        this.pendingGap = null;
        const f = {
            id: `${this.status.sessionId}:${this.seq}`,
            sessionId: this.status.sessionId,
            seq: this.seq++,
            t,
            lat: p.lat,
            lon: p.lon,
            hAcc: p.hAcc ?? 6,
            speed: p.speed ?? null,
            course: p.course ?? null,
            mode: this.status.mode ?? 'survey'
        };
        this.fixes.push(f);
        this.status.lastFixT = t;
        this.status.lastHAcc = f.hAcc;
        // 向きの誤差は表示のなめらか化だけに使う(保存しない)
        this.emit('fix', p.courseAcc != null ? { ...f, courseAcc: p.courseAcc } : f);
        this.emit('status', this.refresh());
    }
    async call(method, args) {
        const a = (args ?? {});
        switch (method) {
            case 'getStatus':
                return this.refresh();
            case 'startSession':
                this.status = { ...this.status, state: 'recording', mode: a['mode'], sessionId: String(a['sessionId']), lastFixT: null };
                this.seq = 0;
                this.pendingGap = null;
                return this.refresh();
            case 'setMode':
                this.status.mode = a['mode'];
                return this.refresh();
            case 'pause': {
                // 実機(Swift側)と同じ: 欠測は「再開後の最初の位置が届いた時」に、直前の位置との間として1件記録する
                this.status.state = 'paused';
                this.pendingGap = 'user_paused';
                return this.refresh();
            }
            case 'resume':
                this.status.state = 'recording';
                return this.refresh();
            case 'end':
                this.status.state = 'idle';
                this.status.mode = null;
                return this.refresh();
            case 'requestAlways':
                this.status.auth = 'always';
                return this.refresh();
            case 'getFixes': {
                let r = this.fixes;
                if (a['sessionId'])
                    r = r.filter((f) => f.sessionId === a['sessionId']);
                if (a['fromT'] != null)
                    r = r.filter((f) => f.t >= a['fromT']);
                if (a['toT'] != null)
                    r = r.filter((f) => f.t <= a['toT']);
                return r.slice(0, a['limit'] ?? 200000);
            }
            case 'getGaps':
                return this.gaps.filter((g) => (a['fromT'] == null || g.t1 >= a['fromT']) && (a['toT'] == null || g.t0 <= a['toT']));
            case 'getSessions': {
                const m = new Map();
                for (const f of this.fixes) {
                    const s = m.get(f.sessionId) ?? { sessionId: f.sessionId, t0: f.t, t1: f.t, fixCount: 0 };
                    s.t0 = Math.min(s.t0, f.t);
                    s.t1 = Math.max(s.t1 ?? f.t, f.t);
                    s.fixCount++;
                    m.set(f.sessionId, s);
                }
                return [...m.values()].sort((x, y) => x.t0 - y.t0);
            }
            case 'appendEvents': {
                let n = 0;
                for (const e of a['events'] ?? []) {
                    if (!this.events.some((x) => x.id === e.id)) {
                        this.events.push(e);
                        n++;
                    }
                }
                return n;
            }
            case 'getEvents':
                return [...this.events];
            case 'pendingSync': {
                const lim = a['limit'] ?? 500;
                const f = this.fixes.filter((x) => !this.synced.has(x.id)).slice(0, lim);
                const g = this.gaps.filter((x) => !this.synced.has(x.id)).slice(0, lim);
                const e = this.events.filter((x) => !this.synced.has(x.id)).slice(0, lim);
                return { fixes: f, gaps: g, events: e };
            }
            case 'markSynced':
                for (const id of a['ids'] ?? [])
                    this.synced.add(id);
                return null;
            case 'kvGet':
                return this.kv.get(String(a['key'])) ?? null;
            case 'kvSet':
                this.kv.set(String(a['key']), String(a['value']));
                return null;
            case 'secretSet':
                this.secrets.add(String(a['key']));
                return null;
            case 'secretExists':
                return this.secrets.has(String(a['key']));
            case 'httpPost':
                throw new Error('ブラウザ試験では同期先に接続できません');
            case 'reinfoGet': {
                if (!this.secrets.has('reinfolib'))
                    throw new Error('不動産情報ライブラリのキーが設定されていません(設定画面で入れてください)');
                const k = [a['api'], a['z'], a['x'], a['y'], a['year']].filter((v) => v != null).join('/');
                return { status: 200, body: this.reinfo.get(k) ?? '{"type":"FeatureCollection","features":[]}' };
            }
            case 'gsiGet': {
                const what = a['what'];
                if (what !== 'reverse' && what !== 'muni')
                    throw new Error('引数が不正です');
                this.gsiCalls.push(what === 'reverse' ? `reverse/${a['lat']}/${a['lon']}` : 'muni');
                if (!this.gsi)
                    throw new Error('ブラウザ試験では住所検索に接続できません');
                return { status: 200, body: this.gsi(what, a['lat'], a['lon']) };
            }
            case 'capturePhoto':
                return this.nextPhoto ?? { photoId: `photo-${Date.now()}`, lat: null, lon: null };
            case 'openExternal':
                this.opened.push(String(a['url']));
                return null;
            case 'setNav':
                this.nav = { accuracy: !!a['accuracy'], heading: !!a['heading'] };
                return null;
            case 'speak': {
                const text = String(a['text'] ?? '');
                this.spoken.push(text);
                const ss = globalThis.speechSynthesis;
                const U = globalThis.SpeechSynthesisUtterance;
                if (this.voiceInBrowser && ss && U) {
                    const u = new U(text);
                    u.lang = 'ja-JP';
                    ss.speak(u);
                }
                return null;
            }
            case 'haptic':
                this.haptics.push(String(a['kind']));
                return null;
            case 'exportBackup':
                return { ok: true };
            default:
                throw new Error(`未対応のメソッド: ${method}`);
        }
    }
}
export function createApi() {
    const w = window;
    if (w.webkit?.messageHandlers?.native)
        return { api: new Api(new IosNative()), mock: null };
    const mock = new MockNative();
    return { api: new Api(mock), mock };
}
