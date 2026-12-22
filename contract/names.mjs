/**
 * contract/names.mjs —— 封闭集的**唯一来源**。
 *
 * 为什么要有这个文件：`03-修复方案.md` 的 Batch 0 要求"封闭集交叉校验"。
 * 只要枚举在 schema、校验器、脚本里各写一份，就一定会漂移；所以这里定义、别处只引用，
 * `closed-set.json` 由 `scripts/gen-closed-set.mjs` 从本文件生成，漂移由门禁抓。
 *
 * 每个枚举都必须来自**观察到的真实数据或对端源码**，不是发明：
 *   · EDGE_RESULTS / NODE_KINDS —— 扫 535 局真实棋谱得到的实际取值（2026-12-20）。
 *   · DANGLING_KINDS —— `compact:src/rooms/ledger.mjs:55-70` 的 classifyDangling 返回值。
 *   · CLAIM_KINDS —— `longmemory:src/rooms/gates.mjs:203` 的 CLAIM_KINDS。
 *   · GRAPH_VERSION —— 535 局全部为 1；schemaVersion 在真实数据里不存在，故不进契约。
 * 新增一个名字时，先改这里，再跑 `npm run names:write`，否则门禁红 —— 这是设计而非约定。
 */

export const CONTRACT_VERSION = 1;

/** 棋谱基线格式版本（`graph.json.version`）。真实数据里 535/535 = 1。 */
export const GRAPH_VERSION = 1;

/** 边的结果取值。真实数据实际取值，全量扫描得到。 */
export const EDGE_RESULTS = Object.freeze(["success", "failure", "unverified", "untested"]);

/** 节点类型。真实数据只有这两种。 */
export const NODE_KINDS = Object.freeze(["user", "agent"]);

/** 悬空边四态 + none。与 compact 的 classifyDangling 同源。 */
export const DANGLING_KINDS = Object.freeze([
  "none",
  "residue",
  "candidate",
  "live-unsettled",
  "from-broken",
]);

/** 记忆 claim 的类型。与 longmemory 的 CLAIM_KINDS 同源。 */
export const CLAIM_KINDS = Object.freeze(["fact", "rule", "antipattern", "preference", "pattern"]);

/** settled 标记由谁写下。`turn-stopping` = 会话收尾；`build` = 建库前兜底；`manual` = 人触发。 */
export const SETTLED_BY = Object.freeze(["turn-stopping", "build", "manual"]);

/** 注入预算的归属方。两侧各有一个今天互不相认的预算（`longmemory:plugin.mjs:158` = 500）。 */
export const BUDGET_OWNERS = Object.freeze(["compact", "memory"]);

/** 校验错误码。每个都对应一条能红的用例。 */
export const ERROR_CODES = Object.freeze([
  "graph/version",
  "graph/nodes",
  "graph/edges",
  "edge/id",
  "edge/from",
  "edge/result",
  "node/kind",
  "claim/id",
  "claim/kind",
  "claim/scopeKey",
  "claim/support",
  "roots/graphRoot",
  "roots/dshHome",
  "settled/edgeId",
  "settled/by",
  "budget/stepCapTokens",
  "budget/owner",
  "contract/unknown-shape",
  "claim/json",
  "claim/episode-unresolved",
  "claim/seq-unresolved",
  "claim/quote-unresolved",
  "claim/duplicate",
  "claim/log-missing",
]);

/** 每种形状的必填字段。校验器按这张表走，schema.json 也从这里生成。 */
export const REQUIRED = Object.freeze({
  graph: ["version", "nodes", "edges"],
  edge: ["id", "from", "result", "ts"],
  node: ["id", "kind"],
  claim: ["id", "kind", "scopeKey", "support"],
  support: ["episode", "seq", "quote"],
  roots: ["graphRoot", "dshHome", "writtenAt", "version"],
  settled: ["edgeId", "settledAt", "by", "episode"],
  budget: ["stepCapTokens", "owner", "updatedAt"],
});

/**
 * 把封闭集摊平成可序列化的形状。`closed-set.json` 就是它的 JSON 形式。
 * @returns {{version:number, generatedFrom:string, graphVersion:number, enums:object, required:object, errorCodes:string[]}}
 */
export function closedSet() {
  return {
    version: CONTRACT_VERSION,
    generatedFrom: "contract/names.mjs",
    graphVersion: GRAPH_VERSION,
    enums: {
      edgeResults: [...EDGE_RESULTS],
      nodeKinds: [...NODE_KINDS],
      danglingKinds: [...DANGLING_KINDS],
      claimKinds: [...CLAIM_KINDS],
      settledBy: [...SETTLED_BY],
      budgetOwners: [...BUDGET_OWNERS],
    },
    required: Object.fromEntries(
      Object.entries(REQUIRED).map(([shape, fields]) => [shape, [...fields]]),
    ),
    errorCodes: [...ERROR_CODES],
  };
}