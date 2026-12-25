/**
 * algorithms/memory-evidence-consensus.mjs —— 多证据共识召回（ECR）。
 *
 * 与 LCR / RPR 的区别：不只看「词面是否命中」，还看这条 claim 有几条 support、状态是否 semantic。
 * 多条出处 / 已被提升为 semantic 的记忆更可信，排序更靠前；仍要求词面命中（不跨域、不召回失效状态）。
 */
import { CLAIM_KINDS } from "@morning-start/dsh-context-forge-sdk/contract/names.mjs";
import { estimateTokens } from "@morning-start/dsh-context-forge-sdk/contract/tokens.mjs";
import { isScopeVisible } from "@morning-start/dsh-context-forge-sdk/contract/scope.mjs";
import { tokenize } from "./memory-lexical.mjs";

export const name = "multi-evidence-recall";
export const version = 1;

export const SETTINGS = Object.freeze([
  Object.freeze({
    key: "maxTextChars", label: "每条命中最多字数", type: "number", integer: true, default: 200, min: 20, max: 2000, step: 10, unit: "字符",
    hint: "召回卡片里记忆正文最多保留的字符数。",
  }),
  Object.freeze({
    key: "supportBoost", label: "多出处加权", type: "number", default: 0.25, min: 0, max: 2, step: 0.05,
    hint: "每条额外 support 让分数乘以 1 + supportBoost × 额外出处数。",
  }),
]);

const RECALLABLE_STATES = new Set(["observed", "candidate", "semantic"]);
const KIND_WEIGHT = { antipattern: 1.25, rule: 1.15, preference: 1.0, fact: 1.0, pattern: 1.0 };

function pickCount(...candidates) {
  for (const c of candidates) if (Number.isInteger(c) && c >= 0) return c;
  return undefined;
}

function clipChars(text, max) {
  const chars = [...String(text ?? "")];
  return chars.length <= max ? String(text ?? "") : chars.slice(0, Math.max(1, max)).join("");
}

export function recallEvidenceConsensus({ claims = [], query = "", scopeKey = null, budgetTokens = 300, limit = 5, settings = null } = {}) {
  const list = Array.isArray(claims) ? claims.filter((c) => c && typeof c === "object") : [];
  const configured = settings && typeof settings === "object" ? settings : {};
  const textChars = pickCount(configured.maxTextChars) ?? 200;
  const supportBoost = typeof configured.supportBoost === "number" && Number.isFinite(configured.supportBoost) && configured.supportBoost >= 0
    ? configured.supportBoost
    : 0.25;
  const queryTokens = [...new Set(tokenize(query))];
  const pool = list.filter((c) => {
    if (scopeKey && !isScopeVisible(c.scopeKey, scopeKey)) return false;
    if (typeof c.state === "string" && !RECALLABLE_STATES.has(c.state)) return false;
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

  const scored = [];
  for (const c of pool) {
    const toks = docTokens.get(c);
    let lexical = 0;
    for (const t of queryTokens) if (toks.has(t)) lexical += idf(t);
    if (lexical <= 0) continue;
    const supportCount = Array.isArray(c.support) ? c.support.length : 0;
    const extraSupport = Math.max(0, supportCount - 1);
    const semanticBoost = c.state === "semantic" ? 1.15 : 1.0;
    const score = lexical * (KIND_WEIGHT[c.kind] ?? 1.0) * (1 + supportBoost * extraSupport) * semanticBoost;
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
    const cost = estimateTokens(`- [${hit.kind}] ${hit.text} — (${hit.cite.episode} seq ${hit.cite.seq})`);
    if (used + cost > budgetTokens) {
      dropped += 1;
      continue;
    }
    used += cost;
    hits.push(hit);
  }

  return {
    algorithm: name,
    version,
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

export default { recallEvidenceConsensus };
