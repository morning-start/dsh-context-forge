/**
 * contract/validate.mjs —— 六种形状的校验器。纯函数，零依赖，不读盘。
 *
 * 设计约束：
 *   · 枚举**只**从 `contract/names.mjs` 来（这里有名字字面量就是漂移源）；
 *   · 输入可以是任何东西（garbage in 不抛异常，返回 errors）；
 *   · 每个错误都带 `path`（如 `edges.e39.result`），因为"哪条边坏了"是修复的唯一线索；
 *   · 不认识 shape 时返回 `contract/unknown-shape`，而不是默默通过。
 */
import {
  GRAPH_VERSION,
  EDGE_RESULTS,
  NODE_KINDS,
  CLAIM_KINDS,
  CLAIM_STATES,
  VALIDITY_TYPES,
  PRECONDITION_CHECKS,
  SETTLED_BY,
  BUDGET_OWNERS,
  DIGEST_ROLES,
  DIGEST_MODES,
  REQUIRED,
} from "./names.mjs";
import { eventTextsBySeq, normalizeText } from "./session-log.mjs";
import { parseScopeKey } from "./scope.mjs";
import { ID_PATTERN } from "./provider.mjs";

/** @typedef {{path:string, code:string, message:string}} ValidationError */
/** @typedef {{ok:boolean, errors:ValidationError[]}} ValidationResult */

const ABSOLUTE = /^(?:[A-Za-z]:[\\/]|\/)/;

/**
 * @param {unknown} value
 * @param {string} kind graph|claim|roots|settled|budget
 * @returns {ValidationResult}
 */
export function validate(kind, value) {
  switch (kind) {
    case "graph":
      return validateGraph(value);
    case "claim":
      return validateClaim(value);
    case "roots":
      return validateRoots(value);
    case "settled":
      return validateSettled(value);
    case "budget":
      return validateBudget(value);
    case "digest":
      return validateDigest(value);
    case "recall":
      return validateRecall(value);
    case "selection":
      return validateSelection(value);
    default:
      return result([{ path: "", code: "contract/unknown-shape", message: `unknown shape: ${String(kind)}` }]);
  }
}

/** @param {unknown} graph @returns {ValidationResult} */
export function validateGraph(graph) {
  /** @type {ValidationError[]} */
  const errors = [];
  if (!isObject(graph)) {
    return result([{ path: "", code: "graph/nodes", message: "graph must be an object" }]);
  }
  required(errors, graph, "graph", "");
  if (graph.version !== GRAPH_VERSION) {
    errors.push({
      path: "version",
      code: "graph/version",
      message: `graph.version must be ${GRAPH_VERSION}, got ${JSON.stringify(graph.version)}`,
    });
  }
  if (!isObject(graph.nodes)) {
    errors.push({ path: "nodes", code: "graph/nodes", message: "graph.nodes must be an object keyed by node id" });
  } else {
    for (const [key, node] of Object.entries(graph.nodes)) {
      const at = `nodes.${key}`;
      if (!isObject(node)) {
        errors.push({ path: at, code: "graph/nodes", message: "node must be an object" });
        continue;
      }
      requiredFields(errors, node, "node", at);
      if (node.id !== key) {
        errors.push({ path: `${at}.id`, code: "node/kind", message: `node.id must equal its key (${key})` });
      }
      if (!NODE_KINDS.includes(node.kind)) {
        errors.push({
          path: `${at}.kind`,
          code: "node/kind",
          message: `node.kind must be one of ${NODE_KINDS.join("|")}, got ${JSON.stringify(node.kind)}`,
        });
      }
    }
  }
  if (!isObject(graph.edges)) {
    errors.push({ path: "edges", code: "graph/edges", message: "graph.edges must be an object keyed by edge id" });
  } else {
    for (const [key, edge] of Object.entries(graph.edges)) {
      const at = `edges.${key}`;
      if (!isObject(edge)) {
        errors.push({ path: at, code: "graph/edges", message: "edge must be an object" });
        continue;
      }
      requiredFields(errors, edge, "edge", at);
      if (edge.id !== key) {
        errors.push({ path: `${at}.id`, code: "edge/id", message: `edge.id must equal its key (${key})` });
      }
      // 真实数据里根边（连到首个用户节点）的 from 是 null —— 25 条真实边推翻了"必为字符串"的假设。
      if (edge.from !== null && (typeof edge.from !== "string" || edge.from === "")) {
        errors.push({
          path: `${at}.from`,
          code: "edge/from",
          message: "edge.from must be null (root edge) or a non-empty node id",
        });
      }
      if (!EDGE_RESULTS.includes(edge.result)) {
        errors.push({
          path: `${at}.result`,
          code: "edge/result",
          message: `edge.result must be one of ${EDGE_RESULTS.join("|")}, got ${JSON.stringify(edge.result)}`,
        });
      }
      if (!Number.isFinite(Number(edge.ts))) {
        errors.push({ path: `${at}.ts`, code: "edge/id", message: "edge.ts must be a finite timestamp" });
      }
    }
  }
  return result(errors);
}

/** @param {unknown} claim @returns {ValidationResult} */
export function validateClaim(claim) {
  /** @type {ValidationError[]} */
  const errors = [];
  if (!isObject(claim)) return result([{ path: "", code: "claim/id", message: "claim must be an object" }]);
  requiredFields(errors, claim, "claim", "");
  if (typeof claim.id !== "string" || claim.id === "") {
    errors.push({ path: "id", code: "claim/id", message: "claim.id must be a non-empty string" });
  }
  if (!CLAIM_KINDS.includes(claim.kind)) {
    errors.push({
      path: "kind",
      code: "claim/kind",
      message: `claim.kind must be one of ${CLAIM_KINDS.join("|")}, got ${JSON.stringify(claim.kind)}`,
    });
  }
  if (typeof claim.scopeKey !== "string" || claim.scopeKey === "") {
    errors.push({ path: "scopeKey", code: "claim/scopeKey", message: "claim.scopeKey must be a non-empty string" });
  } else if (!parseScopeKey(claim.scopeKey).ok) {
    // v1.8 scope 契约：长期 claim 的 scopeKey 只能是 w:<工作区路径> 或 u:<用户>
    errors.push({ path: "scopeKey", code: "scope/format", message: `claim.scopeKey must be w:<workspace> or u:<user>, got ${JSON.stringify(claim.scopeKey)}` });
  }
  if (!Array.isArray(claim.support) || claim.support.length === 0) {
    errors.push({ path: "support", code: "claim/support", message: "claim.support must be a non-empty array" });
  } else {
    claim.support.forEach((item, index) => {
      const at = `support.${index}`;
      if (!isObject(item)) {
        errors.push({ path: at, code: "claim/support", message: "support entry must be an object" });
        return;
      }
      requiredFields(errors, item, "support", at);
      if (typeof item.episode !== "string" || item.episode === "") {
        errors.push({ path: `${at}.episode`, code: "claim/support", message: "support.episode must be an episode id" });
      }
      if (!Number.isInteger(item.seq) || item.seq < 0) {
        errors.push({ path: `${at}.seq`, code: "claim/support", message: "support.seq must be a non-negative integer" });
      }
      if (typeof item.quote !== "string" || item.quote.trim() === "") {
        errors.push({ path: `${at}.quote`, code: "claim/support", message: "support.quote must be verbatim text" });
      }
      // —— 可选出处字段（真实记录里有；缺了不报错，给了就必须合形）——
      for (const key of ["edgeId", "nodeId", "threadId"]) {
        if (item[key] !== undefined && item[key] !== null && typeof item[key] !== "string") {
          errors.push({ path: `${at}.${key}`, code: "claim/support", message: `support.${key} must be a string or null` });
        }
      }
      if (item.occurredAt !== undefined && item.occurredAt !== null && !Number.isFinite(Number(item.occurredAt))) {
        errors.push({ path: `${at}.occurredAt`, code: "claim/support", message: "support.occurredAt must be a finite timestamp" });
      }
    });
  }

  // —— 可选顶层字段（v1 只有四字段；真实 claim 还带这些，契约现在把它们收进来）——
  if (claim.text !== undefined && (typeof claim.text !== "string" || claim.text.trim() === "")) {
    errors.push({ path: "text", code: "claim/text", message: "claim.text must be a non-empty string when present" });
  }
  if (claim.state !== undefined && !CLAIM_STATES.includes(claim.state)) {
    errors.push({
      path: "state",
      code: "claim/state",
      message: `claim.state must be one of ${CLAIM_STATES.join("|")}, got ${JSON.stringify(claim.state)}`,
    });
  }
  // 双时态（v2.3）：validFrom / validTo 是可选的语义有效期（毫秒时间戳）；recordedAt 见 _store.recordedBy.at。
  if (claim.validFrom !== undefined && claim.validFrom !== null && !Number.isFinite(Number(claim.validFrom))) {
    errors.push({ path: "validFrom", code: "claim/validity", message: "claim.validFrom must be a finite timestamp when present" });
  }
  if (claim.validTo !== undefined && claim.validTo !== null && !Number.isFinite(Number(claim.validTo))) {
    errors.push({ path: "validTo", code: "claim/validity", message: "claim.validTo must be a finite timestamp when present" });
  }
  if (
    claim.validFrom !== undefined && claim.validFrom !== null && Number.isFinite(Number(claim.validFrom))
    && claim.validTo !== undefined && claim.validTo !== null && Number.isFinite(Number(claim.validTo))
    && Number(claim.validFrom) > Number(claim.validTo)
  ) {
    errors.push({ path: "validTo", code: "claim/validity", message: "claim.validTo must be >= claim.validFrom" });
  }
  if (claim.pinned !== undefined && typeof claim.pinned !== "boolean") {
    errors.push({ path: "pinned", code: "claim/validity", message: "claim.pinned must be a boolean when present" });
  }
  if (claim.preconditions !== undefined) {
    if (!Array.isArray(claim.preconditions)) {
      errors.push({ path: "preconditions", code: "claim/preconditions", message: "claim.preconditions must be an array" });
    } else {
      claim.preconditions.forEach((pre, index) => {
        const at = `preconditions.${index}`;
        if (!isObject(pre)) {
          errors.push({ path: at, code: "claim/preconditions", message: "precondition must be an object" });
          return;
        }
        if (!PRECONDITION_CHECKS.includes(pre.check)) {
          errors.push({
            path: `${at}.check`,
            code: "claim/preconditions",
            message: `precondition.check must be one of ${PRECONDITION_CHECKS.join("|")}, got ${JSON.stringify(pre.check)}`,
          });
        }
        if (typeof pre.value !== "string" || pre.value === "") {
          errors.push({ path: `${at}.value`, code: "claim/preconditions", message: "precondition.value must be a non-empty string" });
        }
        if (pre.why !== undefined && typeof pre.why !== "string") {
          errors.push({ path: `${at}.why`, code: "claim/preconditions", message: "precondition.why must be a string when present" });
        }
      });
    }
  }
  if (claim.validity !== undefined) {
    if (!isObject(claim.validity)) {
      errors.push({ path: "validity", code: "claim/validity", message: "claim.validity must be an object" });
    } else {
      if (!VALIDITY_TYPES.includes(claim.validity.type)) {
        errors.push({
          path: "validity.type",
          code: "claim/validity",
          message: `validity.type must be one of ${VALIDITY_TYPES.join("|")}, got ${JSON.stringify(claim.validity.type)}`,
        });
      }
      if (claim.validity.value !== undefined && claim.validity.value !== null && typeof claim.validity.value !== "string") {
        errors.push({ path: "validity.value", code: "claim/validity", message: "validity.value must be a string or null" });
      }
    }
  }
  return result(errors);
}

/** @param {unknown} roots @returns {ValidationResult} */
export function validateRoots(roots) {
  /** @type {ValidationError[]} */
  const errors = [];
  if (!isObject(roots)) return result([{ path: "", code: "roots/graphRoot", message: "roots must be an object" }]);
  requiredFields(errors, roots, "roots", "");
  for (const key of ["graphRoot", "dshHome"]) {
    if (typeof roots[key] !== "string" || !ABSOLUTE.test(roots[key])) {
      errors.push({
        path: key,
        code: key === "graphRoot" ? "roots/graphRoot" : "roots/dshHome",
        message: `${key} must be an absolute path, got ${JSON.stringify(roots[key])}`,
      });
    }
  }
  if (!Number.isFinite(Number(roots.writtenAt))) {
    errors.push({ path: "writtenAt", code: "roots/graphRoot", message: "writtenAt must be a finite timestamp" });
  }
  return result(errors);
}

/** @param {unknown} settled @returns {ValidationResult} */
export function validateSettled(settled) {
  /** @type {ValidationError[]} */
  const errors = [];
  if (!isObject(settled)) return result([{ path: "", code: "settled/edgeId", message: "settled must be an object" }]);
  requiredFields(errors, settled, "settled", "");
  if (typeof settled.edgeId !== "string" || settled.edgeId === "") {
    errors.push({ path: "edgeId", code: "settled/edgeId", message: "settled.edgeId must be a non-empty string" });
  }
  if (!SETTLED_BY.includes(settled.by)) {
    errors.push({
      path: "by",
      code: "settled/by",
      message: `settled.by must be one of ${SETTLED_BY.join("|")}, got ${JSON.stringify(settled.by)}`,
    });
  }
  if (typeof settled.episode !== "string" || settled.episode === "") {
    errors.push({ path: "episode", code: "settled/edgeId", message: "settled.episode must be an episode id" });
  }
  if (!Number.isFinite(Number(settled.settledAt))) {
    errors.push({ path: "settledAt", code: "settled/edgeId", message: "settledAt must be a finite timestamp" });
  }
  return result(errors);
}

/** @param {unknown} budget @returns {ValidationResult} */
export function validateBudget(budget) {
  /** @type {ValidationError[]} */
  const errors = [];
  if (!isObject(budget)) return result([{ path: "", code: "budget/stepCapTokens", message: "budget must be an object" }]);
  requiredFields(errors, budget, "budget", "");
  if (!Number.isInteger(budget.stepCapTokens) || budget.stepCapTokens <= 0) {
    errors.push({
      path: "stepCapTokens",
      code: "budget/stepCapTokens",
      message: "budget.stepCapTokens must be a positive integer",
    });
  }
  if (!BUDGET_OWNERS.includes(budget.owner)) {
    errors.push({
      path: "owner",
      code: "budget/owner",
      message: `budget.owner must be one of ${BUDGET_OWNERS.join("|")}, got ${JSON.stringify(budget.owner)}`,
    });
  }
  if (!Number.isFinite(Number(budget.updatedAt))) {
    errors.push({ path: "updatedAt", code: "budget/stepCapTokens", message: "updatedAt must be a finite timestamp" });
  }
  return result(errors);
}

/**
 * 压缩输出（digest）的形状。逐字不变式另见 verifyDigest。
 *
 * v1.6（可选字段，只加不改）：
 *   · digest.covers = { startSeq, endSeq } —— 这次替换掉的 surface 区间（首尾 event seq，含端点）。
 *     给了 covers：要 startSeq <= endSeq，且每个 item.seq 必须落在 [startSeq, endSeq] 内（digest/coverage）。
 *     不给：照旧通过（旧提供方兼容；宿主会按自己将要替换的区间补上）。
 *   · digestItem.ref = { edgeId?, nodeId? } —— 图上的出处（可选，至少一个非空字符串；digest/ref）。
 * @param {unknown} digest @returns {ValidationResult}
 */
export function validateDigest(digest) {
  /** @type {ValidationError[]} */
  const errors = [];
  if (!isObject(digest)) return result([{ path: "", code: "digest/items", message: "digest must be an object" }]);
  required(errors, digest, "digest", "");
  if (typeof digest.episode !== "string" || !digest.episode.startsWith("ep-")) {
    errors.push({ path: "episode", code: "digest/episode", message: "digest.episode must be ep-<sid8>" });
  }
  // v1.6-c：digest.mode 可选（缺省 extractive）。
  const generativeDigest = digest.mode === "generative";
  if (digest.mode !== undefined && !DIGEST_MODES.includes(digest.mode)) {
    errors.push({ path: "mode", code: "digest/mode", message: `digest.mode must be one of ${DIGEST_MODES.join("|")} when present` });
  }
  if (!Number.isInteger(digest.budgetTokens) || digest.budgetTokens <= 0) {
    errors.push({ path: "budgetTokens", code: "digest/budget", message: "digest.budgetTokens must be a positive integer" });
  }
  if (!Number.isInteger(digest.tokensEstimate) || digest.tokensEstimate < 0) {
    errors.push({ path: "tokensEstimate", code: "digest/budget", message: "digest.tokensEstimate must be a non-negative integer" });
  } else if (Number.isInteger(digest.budgetTokens) && digest.tokensEstimate > digest.budgetTokens) {
    errors.push({ path: "tokensEstimate", code: "digest/budget", message: "tokensEstimate exceeds budgetTokens" });
  }
  if (!isObject(digest.dropped) || !Array.isArray(digest.dropped.failures) || !Array.isArray(digest.dropped.users)) {
    errors.push({ path: "dropped", code: "digest/items", message: "digest.dropped must have failures[] and users[]" });
  }
  let covers = null;
  if (digest.covers !== undefined) {
    const c = digest.covers;
    if (!isObject(c) || !Number.isInteger(c.startSeq) || !Number.isInteger(c.endSeq) || c.startSeq < 0 || c.endSeq < c.startSeq) {
      errors.push({ path: "covers", code: "digest/coverage", message: "digest.covers must be {startSeq,endSeq}: non-negative integers with startSeq <= endSeq" });
    } else {
      covers = c;
    }
  }
  if (!Array.isArray(digest.items)) {
    errors.push({ path: "items", code: "digest/items", message: "digest.items must be an array" });
  } else {
    digest.items.forEach((item, index) => {
      const at = `items.${index}`;
      if (!isObject(item)) {
        errors.push({ path: at, code: "digest/item", message: "digest item must be an object" });
        return;
      }
      requiredFields(errors, item, "digestItem", at);
      if (!Number.isInteger(item.seq) || item.seq < 0) errors.push({ path: `${at}.seq`, code: "digest/item", message: "item.seq must be a non-negative integer" });
      else if (covers && (item.seq < covers.startSeq || item.seq > covers.endSeq)) errors.push({ path: `${at}.seq`, code: "digest/coverage", message: `item.seq ${item.seq} is outside digest.covers [${covers.startSeq}, ${covers.endSeq}]` });
      if (typeof item.role !== "string" || !DIGEST_ROLES.includes(item.role)) errors.push({ path: `${at}.role`, code: "digest/item", message: `item.role must be one of ${DIGEST_ROLES.join("|")}` });
      if (item.quoted !== undefined) {
        if (typeof item.quoted !== "boolean") errors.push({ path: `${at}.quoted`, code: "digest/item", message: "item.quoted must be a boolean when present" });
        else if (item.quoted === false && !generativeDigest) errors.push({ path: `${at}.quoted`, code: "digest/item", message: "item.quoted:false is only valid on generative digests (extractive items are always verbatim quotes)" });
      }
      if (typeof item.text !== "string" || item.text.trim() === "") errors.push({ path: `${at}.text`, code: "digest/item", message: "item.text must be non-empty" });
      if (typeof item.reason !== "string" || item.reason.trim() === "") errors.push({ path: `${at}.reason`, code: "digest/item", message: "item.reason must be non-empty" });
      if (item.ref !== undefined) {
        const ref = item.ref;
        const okRef = isObject(ref)
          && Object.keys(ref).every((k) => k === "edgeId" || k === "nodeId")
          && (ref.edgeId !== undefined || ref.nodeId !== undefined)
          && (ref.edgeId === undefined || (typeof ref.edgeId === "string" && ref.edgeId.trim() !== ""))
          && (ref.nodeId === undefined || (typeof ref.nodeId === "string" && ref.nodeId.trim() !== ""));
        if (!okRef) errors.push({ path: `${at}.ref`, code: "digest/ref", message: "item.ref must be {edgeId?,nodeId?} with non-empty string ids (at least one)" });
      }
    });
  }
  // v1.6-b retention（可选）：这次声明「必须保留哪些类」+ 一份和 items 对得上的计数账。
  if (digest.retention !== undefined) {
    const ret = digest.retention;
    const isRole = (x) => typeof x === "string" && DIGEST_ROLES.includes(x);
    const reqOk = isObject(ret) && Array.isArray(ret.required) && ret.required.every(isRole) && new Set(ret.required).size === ret.required.length;
    if (!reqOk) errors.push({ path: "retention.required", code: "digest/retention", message: `retention.required must be an array of distinct roles from ${DIGEST_ROLES.join("|")}` });
    const countsOk = isObject(ret) && isObject(ret.counts) && Object.keys(ret.counts).every(isRole) && Object.values(ret.counts).every((v) => Number.isInteger(v) && v >= 0);
    if (!countsOk) {
      errors.push({ path: "retention.counts", code: "digest/retention", message: "retention.counts must be an object mapping roles to non-negative integers" });
    } else if (Array.isArray(digest.items)) {
      const actual = {};
      for (const it of digest.items) if (isObject(it) && typeof it.role === "string" && DIGEST_ROLES.includes(it.role)) actual[it.role] = (actual[it.role] ?? 0) + 1;
      for (const role of DIGEST_ROLES) {
        const claimed = ret.counts[role] ?? 0;
        const got = actual[role] ?? 0;
        if (claimed !== got) errors.push({ path: `retention.counts.${role}`, code: "digest/retention", message: `retention.counts.${role}=${claimed} does not match the actual items count ${got}` });
      }
      if (reqOk) for (const role of ret.required) {
        if ((ret.counts[role] ?? 0) < 1) errors.push({ path: "retention.required", code: "digest/retention", message: `required role "${role}" has count 0` });
      }
    }
  }
  return result(errors);
}

/**
 * 记忆召回输出（recall）的形状。
 * @param {unknown} recall @returns {ValidationResult}
 */
export function validateRecall(recall) {
  /** @type {ValidationError[]} */
  const errors = [];
  if (!isObject(recall)) return result([{ path: "", code: "recall/hits", message: "recall must be an object" }]);
  required(errors, recall, "recall", "");
  if (typeof recall.query !== "string") errors.push({ path: "query", code: "recall/query", message: "recall.query must be a string" });
  if (!Number.isInteger(recall.budgetTokens) || recall.budgetTokens <= 0) errors.push({ path: "budgetTokens", code: "recall/budget", message: "recall.budgetTokens must be a positive integer" });
  if (!Number.isInteger(recall.tokensEstimate) || recall.tokensEstimate < 0) errors.push({ path: "tokensEstimate", code: "recall/budget", message: "recall.tokensEstimate must be a non-negative integer" });
  else if (Number.isInteger(recall.budgetTokens) && recall.tokensEstimate > recall.budgetTokens) errors.push({ path: "tokensEstimate", code: "recall/budget", message: "tokensEstimate exceeds budgetTokens" });
  if (!Array.isArray(recall.hits)) {
    errors.push({ path: "hits", code: "recall/hits", message: "recall.hits must be an array" });
  } else {
    recall.hits.forEach((hit, index) => {
      const at = `hits.${index}`;
      if (!isObject(hit)) {
        errors.push({ path: at, code: "recall/hit", message: "hit must be an object" });
        return;
      }
      requiredFields(errors, hit, "recallHit", at);
      if (typeof hit.claimId !== "string" || hit.claimId === "") errors.push({ path: `${at}.claimId`, code: "recall/hit", message: "hit.claimId must be non-empty" });
      if (!CLAIM_KINDS.includes(hit.kind)) errors.push({ path: `${at}.kind`, code: "recall/hit", message: `hit.kind must be one of ${CLAIM_KINDS.join("|")}` });
      if (!Number.isFinite(Number(hit.score)) || Number(hit.score) <= 0) errors.push({ path: `${at}.score`, code: "recall/hit", message: "hit.score must be a positive number" });
      if (typeof hit.text !== "string" || hit.text.trim() === "") errors.push({ path: `${at}.text`, code: "recall/hit", message: "hit.text must be non-empty" });
      if (!isObject(hit.cite)) {
        errors.push({ path: `${at}.cite`, code: "recall/cite", message: "hit.cite must be an object" });
        return;
      }
      requiredFields(errors, hit.cite, "cite", `${at}.cite`);
      if (typeof hit.cite.episode !== "string" || !hit.cite.episode.startsWith("ep-")) errors.push({ path: `${at}.cite.episode`, code: "recall/cite", message: "cite.episode must be ep-<sid8>" });
      if (!Number.isInteger(hit.cite.seq) || hit.cite.seq < 0) errors.push({ path: `${at}.cite.seq`, code: "recall/cite", message: "cite.seq must be a non-negative integer" });
      if (typeof hit.cite.quote !== "string" || hit.cite.quote.trim() === "") errors.push({ path: `${at}.cite.quote`, code: "recall/cite", message: "cite.quote must be non-empty" });
    });
  }
  return result(errors);
}

/**
 * digest 的逐字不变式（v1.6-c 起按 digest.mode 分轨）：seq 必须存在；extractive 每一项 text 都必须是该 seq 事件文本
 * （normalizeText 后）的子串；generative 只有 `item.quoted === true` 的项要逐字（概括句只查 seq 存在）。
 * @param {any} digest
 * @param {{events:any[]}} opts
 * @returns {ValidationResult}
 */
export function verifyDigest(digest, { events = [] } = {}) {
  /** @type {ValidationError[]} */
  const errors = [];
  const bySeq = eventTextsBySeq(events);
  const items = Array.isArray(digest?.items) ? digest.items : [];
  const generative = digest?.mode === "generative";
  items.forEach((item, index) => {
    const at = `items.${index}`;
    if (!Number.isInteger(item?.seq) || !bySeq.has(item.seq)) {
      errors.push({ path: `${at}.seq`, code: "digest/source", message: `item.seq=${item?.seq} 不是该会话的事件 seq` });
      return;
    }
    // generative 的概括句（没标 quoted:true）不要求逐字；extractive 全部要求逐字。
    if (generative && item.quoted !== true) return;
    const want = normalizeText(item.text);
    if (want === "" || !bySeq.get(item.seq).includes(want)) {
      errors.push({ path: `${at}.text`, code: "digest/quote", message: `item.text 不是 seq ${item.seq} 原文的逐字子串：${JSON.stringify(String(item.text).slice(0, 50))}` });
    }
  });
  return result(errors);
}

/**
 * 算法选择（用户选哪个压缩、哪个记忆）：两个字段都是 kebab-case 的算法 id。
 * 这里只验形状；"id 是否真的注册过"由 resolveSelection(selection, registry) 判（selection/unknown）。
 * @param {unknown} selection @returns {ValidationResult}
 */
export function validateSelection(selection) {
  /** @type {ValidationError[]} */
  const errors = [];
  if (!isObject(selection)) return result([{ path: "", code: "selection/compression", message: "selection must be an object" }]);
  for (const kind of ["compression", "memory"]) {
    const id = selection[kind];
    if (typeof id !== "string" || !ID_PATTERN.test(id)) {
      errors.push({ path: kind, code: `selection/${kind}`, message: `selection.${kind} must be a kebab-case algorithm id, got ${JSON.stringify(id)}` });
    }
  }
  // v1.7-b：extraction 可选；缺省 / null / 空串 = 不提取（旧 {compression,memory} 仍合法）。
  const extraction = selection.extraction;
  if (extraction !== undefined && extraction !== null && extraction !== "") {
    if (typeof extraction !== "string" || !ID_PATTERN.test(extraction)) {
      errors.push({ path: "extraction", code: "selection/extraction", message: `selection.extraction must be a kebab-case algorithm id when present, got ${JSON.stringify(extraction)}` });
    }
  }
  return result(errors);
}

/** @param {ValidationError[]} errors @returns {ValidationResult} */
function result(errors) {
  return { ok: errors.length === 0, errors };
}

/** @param {unknown} value @returns {value is Record<string, any>} */
function isObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 按 REQUIRED 表补"字段缺失"错误。缺字段时报 `kind/<field>`，与字段类型错用同一个码族。
 * @param {ValidationError[]} errors
 * @param {Record<string, any>} value
 * @param {keyof REQUIRED} shape
 * @param {string} at
 */
function requiredFields(errors, value, shape, at) {
  required(errors, value, shape, at);
}

/**
 * @param {ValidationError[]} errors
 * @param {Record<string, any>} value
 * @param {keyof REQUIRED} shape
 * @param {string} at
 */
function required(errors, value, shape, at) {
  for (const field of REQUIRED[shape] ?? []) {
    if (value[field] === undefined) {
      errors.push({
        path: at ? `${at}.${field}` : field,
        code: missingCode(shape, field),
        message: `${shape}.${field} is required`,
      });
    }
  }
}

/**
 * 缺字段用哪个码：能归到已有码族的就归，归不了就用 `contract/unknown-shape` 兜底，
 * 不允许出现"没有码"的错误 —— 没有码的错误在台账里没法被引用。
 * @param {string} shape
 * @param {string} field
 */
function missingCode(shape, field) {
  const table = {
    graph: { version: "graph/version", nodes: "graph/nodes", edges: "graph/edges" },
    edge: { id: "edge/id", from: "edge/from", result: "edge/result", ts: "edge/id" },
    node: { id: "node/kind", kind: "node/kind" },
    claim: { id: "claim/id", kind: "claim/kind", scopeKey: "claim/scopeKey", support: "claim/support" },
    support: { episode: "claim/support", seq: "claim/support", quote: "claim/support" },
    roots: { graphRoot: "roots/graphRoot", dshHome: "roots/dshHome", writtenAt: "roots/graphRoot", version: "roots/graphRoot" },
    settled: { edgeId: "settled/edgeId", settledAt: "settled/edgeId", by: "settled/by", episode: "settled/edgeId" },
    budget: { stepCapTokens: "budget/stepCapTokens", owner: "budget/owner", updatedAt: "budget/stepCapTokens" },
  };
  return table[shape]?.[field] ?? "contract/unknown-shape";
}

