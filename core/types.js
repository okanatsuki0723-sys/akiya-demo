// 共通データ型。生のGPS(Fix)・欠測(GapRec)・業務イベント(AppEvent)を混ぜない。
export function uuid() {
    const c = globalThis.crypto;
    if (c?.randomUUID)
        return c.randomUUID();
    // フォールバック(テスト・古い環境用)
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
        const r = (Math.random() * 16) | 0;
        return (ch === 'x' ? r : (r & 0x3) | 0x8).toString(16);
    });
}
