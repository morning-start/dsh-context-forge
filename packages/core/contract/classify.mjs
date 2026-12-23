/**
 * contract/classify.mjs —— 悬空边四态。**从 `compact:src/rooms/ledger.mjs:55-70` 逐条移植**。
 *
 * 为什么移植而不是 import：本仓不许依赖另一个仓的路径（那会让门禁在别人机器上装不起来）。
 * 代价是两处逻辑必须同步 —— 所以这里只许做"搬运"，改语义必须同时在 compact 侧改，并写进台账。
 *
 * 原实现的三条判据，逐条对应：
 *   1. `to != null`            → none（已闭合）
 *   2. `from` 指向不存在的节点   → from-broken
 *   3. 10 分钟内                 → live-unsettled（宁可多显示）
 *   4. `result === 'untested'`  → candidate（还没落地，可以继续或放弃）
 *   5. 其余                     → residue（已结算但无终点 = 历史残留）
 */

/** 与 compact 的 `DANGLING_STALE_MS` 同值：10 分钟。 */
export const DANGLING_STALE_MS = 10 * 60 * 1000;

/**
 * @param {any} edge
 * @param {{graph?: any, now?: number}} [opts]
 * @returns {"none"|"residue"|"candidate"|"live-unsettled"|"from-broken"}
 */
export function classifyDangling(edge, { graph = null, now = Date.now() } = {}) {
  if (!edge) return "none";
  if (edge.from != null && graph && !graph.nodes?.[edge.from]) return "from-broken";
  if (edge.to != null) return "none";
  const ts = Number(edge.ts);
  if (Number.isFinite(ts) && now - ts <= DANGLING_STALE_MS) return "live-unsettled";
  if (edge.result === "untested") return "candidate";
  return "residue";
}

/**
 * 全图悬空统计。只读，不改图。
 * @param {any} graph
 * @param {{now?: number}} [opts]
 * @returns {{residue:number, candidate:number, "live-unsettled":number, "from-broken":number, none:number}}
 */
export function danglingStats(graph, { now = Date.now() } = {}) {
  const counts = { none: 0, residue: 0, candidate: 0, "live-unsettled": 0, "from-broken": 0 };
  for (const edge of Object.values(graph?.edges ?? {})) {
    counts[classifyDangling(edge, { graph, now })] += 1;
  }
  return counts;
}