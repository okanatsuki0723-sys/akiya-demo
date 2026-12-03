// 計画・範囲の提案の計算を、作業場所(Web Worker)に頼む。作業場所が使えない端末では、画面の側で計算する
// (そのときは計算のあいだ画面が止まるが、先に「計算中」を出してから計算する)。
import { runPlan, runPropose } from '../core/computejob.js';
export class Cancelled extends Error {
    constructor() {
        super('やめました');
    }
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
export class Computer {
    w = null;
    /** 作業場所が使えない(作れない・読み込めない)と分かった */
    broken = false;
    readyKey = '';
    readyWaiters = [];
    key = '';
    src = null;
    local = null;
    nextId = 1;
    cur = null;
    /** 画面の側で計算しているときに「やめる」が押された */
    mainCancel = false;
    /** 最後の計算をどこでしたか(試験・表示用) */
    where = null;
    url;
    constructor(url) {
        this.url = url;
    }
    /** 地図が変わったら呼ぶ(作業場所にも同じ地図を作らせる) */
    setGraph(key, src, local) {
        this.local = local;
        if (key === this.key)
            return;
        this.key = key;
        this.src = src;
        this.readyKey = '';
        if (this.w && src)
            this.post({ type: 'graph', key, src });
    }
    get busy() {
        return this.cur != null;
    }
    post(m) {
        this.w?.postMessage(m);
    }
    ensureWorker() {
        if (this.broken || !this.url || typeof Worker === 'undefined')
            return null;
        if (this.w)
            return this.w;
        try {
            const w = new Worker(this.url, { type: 'module' });
            w.onmessage = (ev) => this.onMsg(ev.data);
            w.onerror = (ev) => {
                ev.preventDefault?.();
                this.fail('作業場所を読み込めませんでした');
            };
            this.w = w;
            if (this.src)
                this.post({ type: 'graph', key: this.key, src: this.src });
            return w;
        }
        catch {
            this.broken = true;
            return null;
        }
    }
    /** 作業場所が壊れた:いま頼んでいる計算は画面の側でやり直す */
    fail(msg) {
        this.broken = true;
        this.w?.terminate();
        this.w = null;
        const p = this.cur;
        if (p) {
            this.cur = null;
            p.reject(new Error(`worker:${msg}`));
        }
        this.readyWaiters.splice(0).forEach((f) => f());
    }
    onMsg(m) {
        if (m.type === 'ready') {
            if (m.key === this.key) {
                this.readyKey = m.key;
                this.readyWaiters.splice(0).forEach((f) => f());
            }
            return;
        }
        const p = this.cur;
        if (!p || (m.id != null && m.id !== p.id))
            return;
        if (m.type === 'plan') {
            this.cur = null;
            p.resolve(m.plan);
        }
        else if (m.type === 'proposal') {
            p.list.push(m.proposal);
            p.onProposal?.(m.proposal, m.index);
        }
        else if (m.type === 'done') {
            this.cur = null;
            p.resolve(p.list);
        }
        else if (m.type === 'error') {
            this.cur = null;
            p.reject(new Error(`worker:${m.message}`));
        }
    }
    /** 作業場所の地図ができるまで待つ(待てなければ false) */
    async whenReady(ms) {
        if (this.readyKey === this.key)
            return true;
        await Promise.race([new Promise((r) => this.readyWaiters.push(r)), wait(ms)]);
        return this.readyKey === this.key && !this.broken;
    }
    /** いまの計算をやめる(作業場所は止めて、次に使うときに作り直す) */
    cancel() {
        this.mainCancel = true;
        const p = this.cur;
        if (!p)
            return;
        this.cur = null;
        this.w?.terminate();
        this.w = null;
        this.readyKey = '';
        p.reject(new Cancelled());
    }
    async viaWorker(job, onProposal) {
        if (!this.src || !this.ensureWorker())
            return null;
        // 大きな地図は作るのに時間がかかる。待てなければ画面の側で計算する
        if (!(await this.whenReady(15000)))
            return null;
        const id = this.nextId++;
        try {
            return await new Promise((resolve, reject) => {
                this.cur = { id, resolve: resolve, reject, onProposal, list: [] };
                this.post({ type: 'job', id, key: this.key, job });
            });
        }
        catch (e) {
            if (e instanceof Cancelled)
                throw e;
            return null; // 作業場所での失敗は、画面の側でやり直す
        }
    }
    async plan(job) {
        this.mainCancel = false;
        const r = await this.viaWorker(job);
        if (r) {
            this.where = 'worker';
            return r;
        }
        if (!this.local)
            throw new Error('道路データがありません');
        this.where = 'main';
        await wait(60); // 「計算中」を先に描く
        if (this.mainCancel)
            throw new Cancelled();
        return runPlan(this.local, job);
    }
    async propose(job, onProposal) {
        this.mainCancel = false;
        const r = await this.viaWorker(job, onProposal);
        if (r) {
            this.where = 'worker';
            return r;
        }
        if (!this.local)
            throw new Error('道路データがありません');
        this.where = 'main';
        const out = [];
        const it = runPropose(this.local, job);
        for (let i = 0;; i++) {
            await wait(60);
            if (this.mainCancel)
                throw new Cancelled();
            const n = it.next();
            if (n.done)
                break;
            out.push(n.value);
            onProposal(n.value, i);
        }
        return out;
    }
}
