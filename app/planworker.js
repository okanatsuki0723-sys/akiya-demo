// 計画・範囲の提案を、画面とは別の作業場所(Web Worker)で計算する。計算のあいだも画面は固まらない。
// 地図は画面から材料(端末に保存した道路データと補助線)を受け取り、同じ手順で作る(区間の番号が画面と同じになる)。
import { graphFromSource, runPlan, runPropose } from '../core/computejob.js';
const ctx = self;
let graph = null;
let graphKey = '';
ctx.onmessage = (ev) => {
    const m = ev.data;
    try {
        if (m.type === 'graph') {
            graph = graphFromSource(m.src);
            graphKey = m.key;
            ctx.postMessage({ type: 'ready', key: m.key, edges: graph.edges.length });
            return;
        }
        if (!graph || m.key !== graphKey) {
            ctx.postMessage({ type: 'error', id: m.id, message: '地図の準備ができていません' });
            return;
        }
        const t0 = performance.now();
        if (m.job.kind === 'plan') {
            const plan = runPlan(graph, m.job);
            ctx.postMessage({ type: 'plan', id: m.id, plan, ms: performance.now() - t0 });
            return;
        }
        let i = 0;
        for (const p of runPropose(graph, m.job))
            ctx.postMessage({ type: 'proposal', id: m.id, index: i++, proposal: p });
        ctx.postMessage({ type: 'done', id: m.id, ms: performance.now() - t0 });
    }
    catch (e) {
        ctx.postMessage({ type: 'error', id: m.type === 'job' ? m.id : null, message: e instanceof Error ? e.message : String(e) });
    }
};
