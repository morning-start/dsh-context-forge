/**
 * algorithms/memory-rule-recency.mjs —— 内置记忆算法之二：**规则·偏好优先 + 时间衰减召回**（RPR）。
 *
 * 与 LCR 互补：LCR 不给 kind 设门槛、antipattern 加权最高（找"踩过的坑"）；
 * RPR **只看** `rule / preference / fact / pattern`，antipattern 不召回（找"定过的规矩与偏好"），
 * 并在宿主传入 `now` 时按 `occurredAt` 做半衰期 14 天的时间衰减（新近的决定更靠前）。
 *
 * 规则（机械）：
 *   · 作用域：给了 scopeKey 就只允许 `claim.scopeKey === scopeKey`；
 *   · 活性：`invalidated / stale / disputed` 不召回；
 *   · 类型：只召回 rule / preference / fact / pattern（antipattern 交给 LCR）；
 *   · 打分：词面 IDF 求和 × kind 权重（rule 1.3、preference 1.2、fact 1.0、pattern 1.0）
 *           × 时间因子（给了 now 且 claim 的时间是数字：0.5 + 0.5·e^(−ageDays/14)；否则 1）；
 *           时间戳（v1.9.7 修）：契约把 occurredAt 定义在 **support[] 项**上（schema.json），
 *           旧代码只读顶层 `claim.occurredAt` → 真库/内置 UCE 的 claim 从来没衰减过。
 *           现在先看顶层，没有就取 support[] 里最大的（最新的）occurredAt。
 *   · 预算：按分数装，装不下记 dropped.count。
 *
 * 确定性：`now` 必须由宿主经 input 传入（不给就不衰减）——不读系统时钟，两次调用结果一致。
 */
import { CLAIM_KINDS } from "@morning-start/dsh-context-forge-sdk/contract/names.mjs";
import { estimateTokens } from "@morning-start/dsh-context-forge-sdk/contract/tokens.mjs";
import { isScopeVisible } from "@morning-start/dsh-context-forge-sdk/contract/scope.mjs";
import { tokenize } from "./memory-lexical.mjs";

export const name = "rule-recency-recall";
export const version = 1;

/** v1.10：每算法可调参数（宿主把有效值放进 run 的 input.settings）。 */
export const SETTINGS = Object.freeze([
  Object.freeze({
    key: "maxTextChars", label: "每条命中最多字数", type: "number", integer: true, default: 200, min: 20, max: 2000, step: 10, unit: "字符",
    hint: "召回卡片里记忆正文最多保留的字符数（超出截断，不改写、也不影响引文 quote）。",
  }),
  Object.freeze({
    key: "halfLifeDays", label: "时间半衰期", type: "number", default: 14, min: 1, max: 365, step: 1, unit: "天",
    hint: "新近度因子 = 0.5 + 0.5·e^(−ageDays / 半衰期)；越大衰减越慢、越重视新近的决定。",
  }),
]);

function pickCount(...candidates) {
  for (const c of candidates) if (Number.isInteger(c) && c >= 0) return c;
  return undefined;
}

const RECALLABLE_STATES = new Set(["observed", "candidate", "semantic"]);
const ALLOWED_KINDS = new Set(["rule", "preference", "fact", "pattern"]);
const KIND_WEIGHT = { rule: 1.3, preference: 1.2, fact: 1.0, pattern: 1.0 };
const HALF_LIFE_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;

function clipChars(text, max) {
  const chars = [...String(text ?? "")];
  return chars.length <= max ? String(text ?? "") : chars.slice(0, Math.max(1, max)).join("");
}

/**
 * claim 的时间戳（v1.9.7）：顶层 `claim.occurredAt` 优先；没有就取 `support[].occurredAt` 的最大值
 * （契约 schema 把 occurredAt 定义在 support 项上；多条出处取最新的一条）。
 * 都没有/不是数字 → null（不衰减）。
 * @param {any} claim
 * @returns {number|null}
 */
export function claimOccurredAt(claim) {
  const top = claim?.occurredAt;
  if (top !== undefined && top !== null && top !== "" && Number.isFinite(Number(top))) return Number(top);
  let latest = null;
  for (const s of Array.isArray(claim?.support) ? claim.support : []) {
    const v = s?.occurredAt;
    if (v === undefined || v === null || v === "") continue;
    const n = Number(v);
    if (!Number.isFinite(n)) continue;
    latest = latest === null ? n : Math.max(latest, n);
  }
  return latest;
}

/**
 * @param {{claims:any[], query:string, scopeKey?:string|null, budgetTokens?:number, limit?:number, settings?:any, now?:number|null}} input
 */
export function recallRuleRecency({ claims = [], query = "", scopeKey = null, budgetTokens = 300, limit = 5, settings = null, now = null } = {}) {
  const list = Array.isArray(claims) ? claims.filter((c) => c && typeof c === "object") : [];
  const configured = settings && typeof settings === "object" ? settings : {};
  const textChars = pickCount(configured.maxTextChars) ?? 200;
  const halfLifeDays = typeof configured.halfLifeDays === "number" && Number.isFinite(configured.halfLifeDays) && configured.halfLifeDays > 0
    ? configured.halfLifeDays
    : HALF_LIFE_DAYS;
  const queryTokens = [...new Set(tokenize(query))];
  const pool = list.filter((c) => {
    if (scopeKey && !isScopeVisible(c.scopeKey, scopeKey)) return false; // v1.8 可见性（u: 全局 / w: 祖先）
    if (typeof c.state === "string" && !RECALLABLE_STATES.has(c.state)) return false;
    if (!ALLOWED_KINDS.has(c.kind)) return false;
    return true;
  });

  const docTokens = new Map();
  const df = new Map();
  for (const c of pool) {
    const toks = new Set([...tokenize(c.text ?? ""), ...(Array.isArray(c.support) ? c.support : []).flatMap((s) => tokenize(s?.quote ?? ""))]);
    docTokens.set(c, toks);
    for (const t of toks) df.set(t, (df.get(t) ?? 0) + 1);
  }
  const N = Math.max(1, pool.length);
  const idf = (t) => Math.log(1 + N / (1 + (df.get(t) ?? 0)));
  const recency = (claim) => {
    if (now === null || now === undefined || !Number.isFinite(Number(now))) return 1;
    const at = claimOccurredAt(claim);
    if (at === null) return 1;
    const ageDays = Math.max(0, (Number(now) - at) / DAY_MS);
    return 0.5 + 0.5 * Math.exp(-ageDays / halfLifeDays);
  };

  const scored = [];
  for (const c of pool) {
    const toks = docTokens.get(c);
    let score = 0;
    for (const t of queryTokens) if (toks.has(t)) score += idf(t);
    if (score <= 0) continue;
    score *= (KIND_WEIGHT[c.kind] ?? 1.0) * recency(c);
    scored.push({ claim: c, score: Math.round(score * 1000) / 1000 });
  }
  scored.sort((a, b) => b.score - a.score || String(a.claim.id ?? "").localeCompare(String(b.claim.id ?? "")));

  const hits = [];
  let used = 0;
  let dropped = 0;
  for (const { claim, score } of scored) {
    if (hits.length >= limit) {
      dropped += 1;
      continue;
    }
    const support = Array.isArray(claim.support) ? claim.support[0] : null;
    if (!support) continue;
    const text = clipChars(claim.text || support.quote || "", textChars);
    const hit = {
      rank: hits.length + 1,
      claimId: String(claim.id ?? ""),
      kind: CLAIM_KINDS.includes(claim.kind) ? claim.kind : String(claim.kind ?? ""),
      score,
      text,
      cite: { episode: support.episode, seq: support.seq, quote: support.quote },
    };
    const line = `- [${hit.kind}] ${hit.text} — (${hit.cite.episode} seq ${hit.cite.seq})`;
    const cost = estimateTokens(line);
    if (used + cost > budgetTokens) {
      dropped += 1;
      continue;
    }
    used += cost;
    hits.push(hit);
  }

  return {
    algorithm: name,
    version: 1,
    query: String(query ?? ""),
    scopeKey: scopeKey ?? null,
    totalClaims: list.length,
    matched: scored.length,
    hits,
    budgetTokens,
    tokensEstimate: used,
    dropped: { count: dropped },
  };
}
