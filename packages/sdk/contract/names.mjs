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

/**
 * claim 的生命周期状态。来自对端数据契约（`longmemory:docs/数据契约.md:131`）：
 *   state:"observed"|"candidate"|"semantic"|"disputed"|"invalidated"|"stale"
 * 真实 8 条里只出现过 observed —— 其余五个是对端契约里写明的合法取值，不是发明。
 */
export const CLAIM_STATES = Object.freeze(["observed", "candidate", "semantic", "disputed", "invalidated", "stale"]);

/** claim 生命周期的三个显式动作（supersede / invalidate / adjudicate）。 */
export const CLAIM_LIFECYCLE_ACTIONS = Object.freeze(["supersede", "invalidate", "adjudicate"]);

/** claim 的有效性断言类型。`longmemory:src/rooms/claim.mjs:35`：none|file|commit|version。 */
export const VALIDITY_TYPES = Object.freeze(["none", "file", "commit", "version"]);

/** precondition 的检查类型。对端源码里出现过的三种（`claim.mjs` 的 check:'scope' / 'file-exists' / 'step-range'）。 */
export const PRECONDITION_CHECKS = Object.freeze(["scope", "file-exists", "step-range"]);

/** settled 标记由谁写下。`turn-stopping` = 会话收尾；`build` = 建库前兜底；`manual` = 人触发。 */
export const SETTLED_BY = Object.freeze(["turn-stopping", "build", "manual"]);

/** 注入预算的归属方。两侧各有一个今天互不相认的预算（`longmemory:plugin.mjs:158` = 500）。 */
export const BUDGET_OWNERS = Object.freeze(["compact", "memory"]);

/**
 * 跨算法协同协议（v2.2）：压缩 / 记忆实现之间可能需要共享的三种小协议。
 * 形状校验在 validate.mjs；生产/消费入口在 SessionContext.protocols（底层走 ProtocolPort）。
 */
export const PROTOCOL_KINDS = Object.freeze(["roots", "settled", "budget"]);

/**
 * digestItem 的角色（封闭集）。v1.6-b：由 failure|user 扩成六类（借 gokifu 的「重注入契约」：哪些东西该保）。
 *   goal       根目标（首条 user 消息）
 *   constraint 用户/系统声明的逐字约束
 *   failure    失败边 / 报错原文（带 seq / edge）
 *   unverified 跑了但无外部信号（未验证）
 *   decision   已确认的事实 / 已定的方案
 *   user       兜底：真人 user 原话
 */
export const DIGEST_ROLES = Object.freeze(["goal", "constraint", "failure", "unverified", "decision", "user"]);

/**
 * 压缩输出的两种形态（v1.6-c）。
 *   extractive（默认）：确定性、同步的纯函数；每一项都是事件原文的逐字子串（verifyDigest 全查）。
 *   generative：允许 async / 调模型；digest.mode 必须写 "generative"；只有标了 `quoted:true` 的项要逐字，其余是概括句（seq 仍须指向存在的真实事件）。
 */
export const DIGEST_MODES = Object.freeze(["extractive", "generative"]);

/** claim 的作用域层级（v1.8）：w:<工作区路径> 与 u:<用户>（会话 s: 不进长期 claim store）。 */
export const SCOPE_KINDS = Object.freeze(["workspace", "user"]);

/** 每算法可调参数的字段类型（v2.0）：描述符 settings schema 里的 type。 */
export const SETTING_TYPES = Object.freeze(["number", "boolean", "select"]);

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
  "scope/format",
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
  "claim/text",
  "claim/state",
  "claim/invalid-state",
  "claim/invalid-transition",
  "claim/already-superseded",
  "claim/supersedes",
  "claim/adjudicate",
  "claim/validity",
  "claim/preconditions",
  "claim/edge-unresolved",
  "claim/node-unresolved",
  "digest/episode",
  "digest/items",
  "digest/item",
  "digest/budget",
  "digest/quote",
  "digest/source",
  "digest/coverage",
  "digest/ref",
  "digest/retention",
  "digest/mode",
  "recall/query",
  "recall/hits",
  "recall/hit",
  "recall/cite",
  "recall/budget",
  "provider/invalid",
  "provider/duplicate",
  "provider/unknown-kind",
  "selection/compression",
  "selection/memory",
  "selection/extraction",
  "selection/unknown",
  "conformance/throw",
  "conformance/nondeterministic",
  "conformance/scope-leak",
  "conformance/cite-unknown",
  "conformance/covers-out-of-range",
  "conformance/retention-missing",
  "conformance/async-unsupported",
  "conformance/mode-mismatch",
  "extract/claims",
  "extract/quote",
  "extract/source",
  "extract/scope-leak",
  "extract/duplicate-id",
  "extract/limit",
  "auto/policy",
  "injection/invalid",
  "provider/pair-unresolved",
  "storage/write-failed",
  "api/unknown-action",
  "api/method-not-allowed",
  "api/bad-content-type",
  "api/bad-json",
  "api/internal",
  // v1.9（A2/B1/B2）：运行策略与记忆管理面的错误码
  "memory/policy",
  "recall/policy",
  "policy/unknown",
  "memory/no-scope",
  "memory/not-found",
  "memory/not-visible",
  "memory/invalid-state",
  "memory/write-failed",
  "memory/store-unavailable",
  "store/busy",
  "session/not-found",
  // v2.0：每算法可调参数（描述符 settings schema / 用户值校验）
  "settings/invalid",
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
  digest: ["episode", "items", "budgetTokens", "tokensEstimate", "dropped"],
  digestItem: ["seq", "role", "text", "reason"],
  recall: ["query", "hits", "budgetTokens", "tokensEstimate", "dropped"],
  recallHit: ["claimId", "kind", "score", "text", "cite"],
  cite: ["episode", "seq", "quote"],
  selection: ["compression", "memory"],
});

/**
 * 把封闭集摊平成可序列化的形状。`closed-set.json` 就是它的 JSON 形式。
 * @returns {{generatedFrom:string, graphVersion:number, enums:object, required:object, errorCodes:string[]}}
 */
export function closedSet() {
  return {
    generatedFrom: "contract/names.mjs",
    graphVersion: GRAPH_VERSION,
    enums: {
      edgeResults: [...EDGE_RESULTS],
      nodeKinds: [...NODE_KINDS],
      danglingKinds: [...DANGLING_KINDS],
      claimKinds: [...CLAIM_KINDS],
      claimStates: [...CLAIM_STATES],
      claimLifecycleActions: [...CLAIM_LIFECYCLE_ACTIONS],
      validityTypes: [...VALIDITY_TYPES],
      preconditionChecks: [...PRECONDITION_CHECKS],
      settledBy: [...SETTLED_BY],
      budgetOwners: [...BUDGET_OWNERS],
      protocolKinds: [...PROTOCOL_KINDS],
      scopeKinds: [...SCOPE_KINDS],
      digestRoles: [...DIGEST_ROLES],
      digestModes: [...DIGEST_MODES],
      settingTypes: [...SETTING_TYPES],
    },
    required: Object.fromEntries(
      Object.entries(REQUIRED).map(([shape, fields]) => [shape, [...fields]]),
    ),
    errorCodes: [...ERROR_CODES],
  };
}
