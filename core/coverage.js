// ---------- 区間(Interval)演算 ----------
export function addInterval(list, s, e) {
    const lo = Math.max(0, Math.min(s, e));
    const hi = Math.min(1, Math.max(s, e));
    if (hi - lo < 1e-9)
        return list;
    const out = [];
    let cur = { s: lo, e: hi };
    let placed = false;
    for (const it of list) {
        if (it.e < cur.s - 1e-9)
            out.push(it);
        else if (it.s > cur.e + 1e-9) {
            if (!placed) {
                out.push(cur);
                placed = true;
            }
            out.push(it);
        }
        else
            cur = { s: Math.min(cur.s, it.s), e: Math.max(cur.e, it.e) };
    }
    if (!placed)
        out.push(cur);
    return out;
}
export function coveredFraction(list) {
    return list.reduce((t, i) => t + (i.e - i.s), 0);
}
/** 未カバーの範囲 */
export function uncovered(list) {
    const out = [];
    let pos = 0;
    for (const it of list) {
        if (it.s > pos + 1e-9)
            out.push({ s: pos, e: it.s });
        pos = Math.max(pos, it.e);
    }
    if (pos < 1 - 1e-9)
        out.push({ s: pos, e: 1 });
    return out;
}
/** a のうち b に含まれない部分(例: 「おおよそ」だけで、GPSの確認がない範囲を求める) */
export function subtractIntervals(a, b) {
    let rest = a.map((x) => ({ ...x }));
    for (const h of b) {
        const next = [];
        for (const r of rest) {
            if (h.e <= r.s || h.s >= r.e)
                next.push(r);
            else {
                if (h.s > r.s)
                    next.push({ s: r.s, e: h.s });
                if (h.e < r.e)
                    next.push({ s: h.e, e: r.e });
            }
        }
        rest = next;
    }
    return rest;
}
export const END_TOL_M = 10; // 交差点付近のGPS誤差で端が少し欠けるのは許容する
export const INNER_TOL_M = 3;
/** 区間全体を見終えたとみなせるか(端の欠けは最大10mまたは区間長の25%、途中の隙間は3mまで) */
export function isComplete(list, lenM) {
    if (lenM <= 0)
        return list.length > 0;
    const gaps = uncovered(list);
    const endTol = Math.min(END_TOL_M, 0.25 * lenM) / lenM;
    const innerTol = INNER_TOL_M / lenM;
    for (const g of gaps) {
        const atStart = g.s <= 1e-9;
        const atEnd = g.e >= 1 - 1e-9;
        const w = g.e - g.s;
        if (atStart && atEnd)
            return false;
        if ((atStart || atEnd) && w <= endTol + 1e-9)
            continue;
        if (!atStart && !atEnd && w <= innerTol + 1e-9)
            continue;
        return false;
    }
    return true;
}
// ---------- 通過(step)から確認候補へ ----------
export function sidesFor(dir, declared) {
    if (declared === 'both')
        return ['L', 'R'];
    const fwdLeft = declared === 'fwd-left';
    // 進行方向の左 = 区間の向き(a→b)に進んでいれば L、逆向きなら R
    if (dir === 1)
        return [fwdLeft ? 'L' : 'R'];
    return [fwdLeft ? 'R' : 'L'];
}
export function candidatesFromMatch(g, match, sidesAt, minConf = 0.75) {
    const byKey = new Map();
    const ambiguous = [];
    const travelled = new Map();
    for (const c of match.chains) {
        for (const st of c.steps) {
            const lo = Math.min(st.s0, st.s1);
            const hi = Math.max(st.s0, st.s1);
            travelled.set(st.edge, addInterval(travelled.get(st.edge) ?? [], lo, hi));
            if (st.mode !== 'survey')
                continue;
            if (st.conf < minConf || st.confMin < 0.3) {
                ambiguous.push({ edge: st.edge, s: lo, e: hi });
                continue;
            }
            for (const side of sidesFor(st.dir, sidesAt(st.t0))) {
                const k = `${st.edge}|${side}`;
                const cur = byKey.get(k) ?? { edge: st.edge, side, ivs: [], passes: 0 };
                cur.ivs = addInterval(cur.ivs, lo, hi);
                cur.passes++;
                byKey.set(k, cur);
            }
        }
    }
    const items = [];
    for (const v of byKey.values())
        for (const iv of v.ivs)
            items.push({ edge: v.edge, side: v.side, s: iv.s, e: iv.e, passes: v.passes });
    return { items, ambiguous, travelled };
}
function emptyCov() {
    return { inspected: { L: [], R: [] }, verified: { L: [], R: [] }, approx: { L: [], R: [] }, manualBasis: [], revisits: [], lastInspectTs: { L: 0, R: 0 } };
}
export const COVERAGE_EVENT_TYPES = new Set(['inspect_confirm', 'inspect_manual', 'edge_status', 'revisit', 'revisit_resolve', 'revoke']);
export function effectiveRevokes(events) {
    const revs = events.filter((e) => e.type === 'revoke');
    const revokedRevokes = new Set();
    for (const r of revs)
        revokedRevokes.add(String(r.data['targetId']));
    const out = new Set();
    for (const r of revs)
        if (!revokedRevokes.has(r.id))
            out.add(String(r.data['targetId']));
    return out;
}
export function reduceCoverage(eventsIn) {
    const seen = new Set();
    const events = [...eventsIn].filter((e) => (seen.has(e.id) ? false : (seen.add(e.id), true))).sort((a, b) => a.ts - b.ts || (a.id < b.id ? -1 : 1));
    const revoked = effectiveRevokes(events);
    const edges = new Map();
    const get = (id) => {
        let c = edges.get(id);
        if (!c) {
            c = emptyCov();
            edges.set(id, c);
        }
        return c;
    };
    const resolved = new Set();
    for (const ev of events) {
        if (ev.type === 'revisit_resolve')
            resolved.add(String(ev.data['revisitId']));
    }
    for (const ev of events) {
        if (revoked.has(ev.id))
            continue;
        const d = ev.data;
        switch (ev.type) {
            case 'inspect_confirm': {
                for (const it of d['items'] ?? []) {
                    const c = get(it.edge);
                    c.inspected[it.side] = addInterval(c.inspected[it.side], it.s, it.e);
                    c.verified[it.side] = addInterval(c.verified[it.side], it.s, it.e);
                    c.lastInspectTs[it.side] = ev.ts;
                }
                break;
            }
            case 'inspect_manual': {
                const c = get(String(d['edge']));
                const side = d['side'];
                const sides = side === 'both' ? ['L', 'R'] : [side];
                const isApprox = ['approx_area', 'memory'].includes(String(d['basis'] ?? 'memory'));
                for (const sd of sides) {
                    c.inspected[sd] = addInterval(c.inspected[sd], Number(d['s'] ?? 0), Number(d['e'] ?? 1));
                    const tgt = isApprox ? c.approx : c.verified;
                    tgt[sd] = addInterval(tgt[sd], Number(d['s'] ?? 0), Number(d['e'] ?? 1));
                    c.lastInspectTs[sd] = ev.ts;
                }
                c.manualBasis.push({
                    id: ev.id,
                    basis: String(d['basis'] ?? 'memory'),
                    side,
                    accuracyM: d['accuracyM'] == null ? undefined : Number(d['accuracyM']),
                    note: d['note'] == null ? undefined : String(d['note'])
                });
                break;
            }
            case 'edge_status': {
                const c = get(String(d['edge']));
                const st = String(d['status']);
                if (st === 'clear')
                    c.status = undefined;
                else
                    c.status = { status: st, reason: String(d['reason'] ?? ''), ts: ev.ts };
                break;
            }
            case 'revisit': {
                const c = get(String(d['edge']));
                if (resolved.has(ev.id))
                    break;
                c.revisits.push({
                    id: ev.id,
                    ts: ev.ts,
                    side: d['side'] ?? 'both',
                    reason: String(d['reason'] ?? 'later'),
                    s: Number(d['s'] ?? 0),
                    e: Number(d['e'] ?? 1),
                    note: d['note'] == null ? undefined : String(d['note'])
                });
                break;
            }
            default:
                break;
        }
    }
    return { edges, revoked };
}
/** 確認待ち(要確認)の一覧。後からその側・範囲が確認済みになっていれば自動的に解消扱い */
export function openRevisits(g, st) {
    const out = [];
    for (const [id, c] of st.edges) {
        const idx = g.edgeIndexById.get(id);
        const len = idx == null ? 0 : g.edges[idx].len;
        for (const r of c.revisits) {
            const sides = r.side === 'both' ? ['L', 'R'] : [r.side];
            const solved = sides.every((sd) => {
                if (c.lastInspectTs[sd] <= r.ts)
                    return false;
                const need = uncoveredWithin(c.inspected[sd], r.s, r.e);
                return need * len <= INNER_TOL_M + 1e-9;
            });
            if (!solved)
                out.push({ edgeId: id, revisit: r });
        }
    }
    return out;
}
function uncoveredWithin(list, s, e) {
    let miss = e - s;
    for (const it of list) {
        const lo = Math.max(s, it.s);
        const hi = Math.min(e, it.e);
        if (hi > lo)
            miss -= hi - lo;
    }
    return Math.max(0, miss);
}
export function edgeView(g, st, e, cand) {
    const c = st.edges.get(e.id);
    const sideRatio = { L: c ? coveredFraction(c.inspected.L) : 0, R: c ? coveredFraction(c.inspected.R) : 0 };
    if (c?.status) {
        return { visual: 'excluded', sideRatio, excludedReason: c.status.reason, excludedStatus: c.status.status, hasRevisit: false };
    }
    const open = openRevisits(g, { edges: new Map([[e.id, c ?? emptyCov()]]), revoked: st.revoked });
    const hasRevisit = open.length > 0;
    const doneL = c ? isComplete(c.inspected.L, e.len) : false;
    const doneR = c ? isComplete(c.inspected.R, e.len) : false;
    let visual = 'untouched';
    if (hasRevisit)
        visual = 'revisit';
    else if (doneL && doneR)
        visual = 'done';
    else if (sideRatio.L > 0 || sideRatio.R > 0)
        visual = 'partial';
    else if (cand?.items.some((x) => x.edge === e.idx) || cand?.ambiguous.some((x) => x.edge === e.idx))
        visual = 'candidate';
    return { visual, sideRatio, hasRevisit };
}
export function coverageSummary(g, st, scope) {
    const idxs = scope ? [...scope] : g.edges.map((e) => e.idx);
    let scopeLen = 0;
    let excluded = 0;
    let done = 0;
    let weighted = 0;
    let weightedV = 0;
    for (const i of idxs) {
        const e = g.edges[i];
        const c = st.edges.get(e.id);
        if (c?.status) {
            excluded += e.len;
            continue;
        }
        scopeLen += e.len;
        const l = c ? coveredFraction(c.inspected.L) : 0;
        const r = c ? coveredFraction(c.inspected.R) : 0;
        weighted += e.len * ((l + r) / 2);
        weightedV += e.len * (((c ? coveredFraction(c.verified.L) : 0) + (c ? coveredFraction(c.verified.R) : 0)) / 2);
        if (c && isComplete(c.inspected.L, e.len) && isComplete(c.inspected.R, e.len))
            done += e.len;
    }
    return { scopeLenM: scopeLen, excludedLenM: excluded, doneLenM: done, ratio: scopeLen > 0 ? weighted / scopeLen : 0, ratioVerified: scopeLen > 0 ? weightedV / scopeLen : 0 };
}
export function makeConfirmEvent(g, cand, base, opt = {}) {
    const items = cand.items
        .filter((c) => !(opt.exceptEdges?.has(c.edge) ?? false) && (!opt.onlyEdges || opt.onlyEdges.has(c.edge)))
        .map((c) => ({ edge: g.edges[c.edge].id, side: c.side, s: round(c.s), e: round(c.e) }));
    return { id: base.id, ts: base.ts, dev: base.dev, type: 'inspect_confirm', data: { sessionId: base.sessionId, basis: 'gps_pass', items } };
}
function round(v) {
    return Math.round(v * 10000) / 10000;
}
/** 区間ごとの修正履歴(誰がいつ何をしたか)を時系列で返す */
export function edgeHistory(events, edgeId) {
    const revoked = effectiveRevokes(events);
    const out = [];
    for (const ev of events) {
        const d = ev.data;
        let hit = false;
        let summary = '';
        if (ev.type === 'inspect_confirm') {
            const items = (d['items'] ?? []).filter((x) => x.edge === edgeId);
            if (items.length) {
                hit = true;
                summary = `確認済みにした(${items.map((i) => `${i.side}側 ${Math.round(i.s * 100)}-${Math.round(i.e * 100)}%`).join(', ')})`;
            }
        }
        else if (['inspect_manual', 'edge_status', 'revisit'].includes(ev.type) && d['edge'] === edgeId) {
            hit = true;
            summary = ev.type === 'inspect_manual' ? `手動登録(${d['basis']})` : ev.type === 'edge_status' ? `状態を「${d['status']}」にした(${d['reason'] ?? ''})` : `あとで戻る(${d['reason']})`;
        }
        else if (ev.type === 'revoke') {
            const target = events.find((x) => x.id === d['targetId']);
            if (target && (target.data['edge'] === edgeId || (target.data['items'] ?? []).some((x) => x.edge === edgeId))) {
                hit = true;
                summary = `取り消し(${d['reason'] ?? ''})`;
            }
        }
        if (hit)
            out.push({ ts: ev.ts, id: ev.id, type: ev.type, summary, revoked: revoked.has(ev.id) });
    }
    return out.sort((a, b) => a.ts - b.ts);
}
/** 確認候補のうち、すでに確認済みの範囲を除いた「まだ確認していない分」だけを返す */
export function pendingCandidates(g, cand, st) {
    const items = [];
    for (const c of cand.items) {
        const cov = st.edges.get(g.edges[c.edge].id);
        const have = cov ? cov.inspected[c.side] : [];
        let rest = [{ s: c.s, e: c.e }];
        for (const h of have) {
            const next = [];
            for (const r of rest) {
                if (h.e <= r.s || h.s >= r.e)
                    next.push(r);
                else {
                    if (h.s > r.s)
                        next.push({ s: r.s, e: h.s });
                    if (h.e < r.e)
                        next.push({ s: h.e, e: r.e });
                }
            }
            rest = next;
        }
        for (const r of rest)
            if ((r.e - r.s) * g.edges[c.edge].len >= 1)
                items.push({ ...c, s: r.s, e: r.e });
    }
    return { items, ambiguous: cand.ambiguous, travelled: cand.travelled };
}
