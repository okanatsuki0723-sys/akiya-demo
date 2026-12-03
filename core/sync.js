export function makeBatchId(deviceId, ids) {
    // 先頭と末尾と件数で十分(厳密なハッシュではなく、ログ上の識別用)
    const a = ids[0] ?? '';
    const z = ids[ids.length - 1] ?? '';
    return `${deviceId}:${ids.length}:${a}:${z}`;
}
/**
 * 未送信分を最大 maxBatches 回まで送る。失敗したらそこで止め、未送信のまま残す(次回再試行)。
 * 送信済みの印は「サーバーが受理した」と返してきたIDにだけ付ける。
 */
export async function syncOnce(deviceId, q, t, opt = {}) {
    const batchSize = opt.batchSize ?? 500;
    const maxBatches = opt.maxBatches ?? 20;
    let sent = 0;
    for (let i = 0; i < maxBatches; i++) {
        const p = await q.pending(batchSize);
        const ids = [...p.fixes.map((f) => f.id), ...p.gaps.map((g) => g.id), ...p.events.map((e) => e.id)];
        if (ids.length === 0)
            return { sent, failed: false, remaining: 0 };
        try {
            const ack = await t.send({ batchId: makeBatchId(deviceId, ids), deviceId, ...p });
            const okIds = ack.acked.filter((x) => ids.includes(x));
            if (okIds.length === 0)
                return { sent, failed: true, error: 'サーバーが受理したIDがありません', remaining: ids.length };
            await q.markSynced(okIds);
            sent += okIds.length;
        }
        catch (err) {
            return { sent, failed: true, error: err instanceof Error ? err.message : String(err), remaining: ids.length };
        }
    }
    const rest = await q.pending(1);
    return { sent, failed: false, remaining: rest.fixes.length + rest.gaps.length + rest.events.length };
}
/** 失敗後の待ち時間(秒)。1,2,4,...最大10分 */
export function backoffSec(attempt) {
    return Math.min(600, 2 ** Math.max(0, attempt));
}
export function newServerStore() {
    return { fixes: new Map(), gaps: new Map(), events: new Map() };
}
export function acceptBatch(store, b) {
    let inserted = 0;
    let duplicates = 0;
    const acked = [];
    const put = (m, item) => {
        if (m.has(item.id))
            duplicates++;
        else {
            m.set(item.id, item);
            inserted++;
        }
        acked.push(item.id);
    };
    for (const f of b.fixes)
        put(store.fixes, f);
    for (const g of b.gaps)
        put(store.gaps, g);
    for (const e of b.events)
        put(store.events, e);
    return { acked, inserted, duplicates };
}
