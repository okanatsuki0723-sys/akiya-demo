import { planRoute } from './planner.js';
import { proposeAreasEach } from './proposals.js';
import { withAuxLines } from './roadgraph.js';
import { graphFromOverpass } from './osm.js';
function fnOpts(o) {
    const { status, needDirs, ...rest } = o;
    const nd = new Map(needDirs);
    return {
        ...rest,
        statusOf: (i) => status[i] ?? undefined,
        needDirs: (i) => nd.get(i) ?? null
    };
}
export function runPlan(g, job) {
    return planRoute(g, job.required, { ...fnOpts(job.opts), startNode: job.startNode, endNode: job.endNode, budgetSec: job.budgetSec });
}
/** 案を1つずつ返す(できた案から画面に出すため) */
export function* runPropose(g, job) {
    const o = { ...fnOpts(job.opts), budgetSec: job.budgetSec, count: job.count };
    yield* proposeAreasEach(g, job.required, job.at, o);
}
/** 材料から地図を作る(画面の loadGraph + rebuildGraphWithAux と同じ手順) */
export function graphFromSource(src) {
    const j = JSON.parse(src.raw);
    return withAuxLines(graphFromOverpass(j.overpass, j.origin), src.aux);
}
