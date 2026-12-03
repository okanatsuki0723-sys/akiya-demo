// 小さな二分ヒープ(最短経路探索用)
export class MinHeap {
    keys = [];
    vals = [];
    get size() {
        return this.keys.length;
    }
    push(key, val) {
        const k = this.keys;
        const v = this.vals;
        let i = k.length;
        k.push(key);
        v.push(val);
        while (i > 0) {
            const p = (i - 1) >> 1;
            if (k[p] <= key)
                break;
            k[i] = k[p];
            v[i] = v[p];
            i = p;
        }
        k[i] = key;
        v[i] = val;
    }
    /** 最小要素を取り出す。空なら undefined */
    pop() {
        const k = this.keys;
        const v = this.vals;
        if (k.length === 0)
            return undefined;
        const top = { key: k[0], val: v[0] };
        const lk = k.pop();
        const lv = v.pop();
        const n = k.length;
        if (n > 0) {
            let i = 0;
            for (;;) {
                let c = 2 * i + 1;
                if (c >= n)
                    break;
                if (c + 1 < n && k[c + 1] < k[c])
                    c++;
                if (k[c] >= lk)
                    break;
                k[i] = k[c];
                v[i] = v[c];
                i = c;
            }
            k[i] = lk;
            v[i] = lv;
        }
        return top;
    }
}
