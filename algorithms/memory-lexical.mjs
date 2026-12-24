/**
 * algorithms/memory-lexical.mjs —— 内置记忆算法：**词面召回的 claim 检索**
 * （Lexical Claim Recall，LCR）。
 *
 * 为什么选它：记忆侧自己的第一道门就是词面（`longmemory` 合并判据里的 A 词面 Jaccard / B 中文 2-gram）；
 * 它零依赖、确定性、可解释（每个命中都能说出是哪几个词对上的），而且天生不跨作用域串味。
 * 不做向量、不调模型 —— 那些要模型或索引，不属于"内置、拿来即用"。
 *
 * 规则（机械）：
 *   · 分词：ASCII 词（长度 ≥2）+ 中文 2-gram（单字成词时保留单字）；
 *   · 打分：对查询里出现过的每个词，`idf = ln(1 + N/(1+df))` 求和；再乘 kind 权重
 *     （antipattern ×1.3、rule ×1.15，其余 ×1.0 —— 失败教训优先是这套记忆的第一验收面）；
 *   · 作用域：给了 scopeKey 就只允许 `claim.scopeKey === scopeKey`（跨作用域泄漏必须为 0）；
 *   · 活性：`invalidated` / `stale` / `disputed` 默认不召回（被遮蔽的记忆不该再递出去）；
 *   · 预算：按分数从高到低装，装不下就停并记 `dropped.count`，不静默截断。
 */
import { CLAIM_KINDS } from "@morning-start/dsh-context-forge-sdk/contract/names.mjs";
import { estimateTokens } from "@morning-start/dsh-context-forge-sdk/contract/tokens.mjs";
import { isScopeVisible } from "@morning-start/dsh-context-forge-sdk/contract/scope.mjs";

export const name = "lexical-claim-recall";
export const version = 1;

/** v1.10：每算法可调参数（宿主把有效值放进 run 的 input.settings）。 */
export const SETTINGS = Object.freeze([
  Object.freeze({
    key: "maxTextChars", label: "每条命中最多字数", type: "number", integer: true, default: 200, min: 20, max: 2000, step: 10, unit: "字符",
    hint: "召回卡片里记忆正文最多保留的字符数（超出截断，不改写、也不影响引文 quote）。",
  }),
]);

function pickCount(...candidates) {
  for (const c of candidates) if (Number.isInteger(c) && c >= 0) return c;
  return undefined;
}

/** 可被召回的状态（其余视为被遮蔽）。缺 state 的旧 claim 按 observed 处理。 */
const RECALLABLE_STATES = new Set(["observed", "candidate", "semantic"]);
const KIND_WEIGHT = { antipattern: 1.3, rule: 1.15, preference: 1.0, fact: 1.0, pattern: 1.0 };

/** @param {unknown} text @returns {string[]} */
export function tokenize(text) {
  const s = String(text ?? "").toLowerCase();
  /** @type {string[]} */
  const out = [];
  for (const m of s.matchAll(/[a-z0-9_]+/g)) {
    if (m[0].length >= 2) out.push(m[0]);
  }
  for (const m of s.matchAll(/[\u4e00-\u9fff]+/g)) {
    const run = m[0];
    if (run.length === 1) out.push(run);
    for (let i = 0; i + 1 < run.length; i += 1) out.push(run.slice(i, i + 2));
  }
  return out;
}

function clipChars(text, max) {
  const chars = [...String(text ?? "")];
  return chars.length <= max ? String(text ?? "") : chars.slice(0, Math.max(1, max)).join("");
}

/**
 * @param {{claims:any[], query:string, scopeKey?:string|null, budgetTokens?:number, limit?:number, settings?:any, now?:number}} input
 * @returns {{algorithm:string, version:number, query:string, scopeKey:string|null, totalClaims:number, matched:number,
 *            hits:{rank:number, claimId:string, kind:string, score:number, text:string, cite:{episode:string, seq:number, quote:string}}[],
 *            budgetTokens:number, tokensEstimate:number, dropped:{count:number}}}
 */
export function recall({ claims = [], query = "", scopeKey = null, budgetTokens = 300, limit = 5, settings = null } = {}) {
  const list = Array.isArray(claims) ? claims.filter((c) => c && typeof c === "object") : [];
  const configured = settings && typeof settings === "object" ? settings : {};
  const textChars = pickCount(configured.maxTextChars) ?? 200;
  const queryTokens = [...new Set(tokenize(query))];

  // 先按作用域 + 活性过滤（宁可少给，不许跨域）。
  const pool = list.filter((c) => {
    if (scopeKey && !isScopeVisible(c.scopeKey, scopeKey)) return false; // v1.8 可见性（u: 全局 / w: 祖先）
    if (typeof c.state === "string" && !RECALLABLE_STATES.has(c.state)) return false;
    return true;
  });

  // df（在 pool 上算，N = pool 大小）。
  const docTokens = new Map();
  const df = new Map();
  for (const c of pool) {
    const toks = new Set([...tokenize(c.text ?? ""), ...(Array.isArray(c.support) ? c.support : []).flatMap((s) => tokenize(s?.quote ?? ""))]);
    docTokens.set(c, toks);
    for (const t of toks) df.set(t, (df.get(t) ?? 0) + 1);
  }
  const N = Math.max(1, pool.length);
  const idf = (t) => Math.log(1 + N / (1 + (df.get(t) ?? 0)));

  /** @type {{claim:any, score:number}[]} */
  const scored = [];
  for (const c of pool) {
    const toks = docTokens.get(c);
    let score = 0;
    for (const t of queryTokens) if (toks.has(t)) score += idf(t);
    if (score <= 0) continue;
    score *= KIND_WEIGHT[c.kind] ?? 1.0;
    scored.push({ claim: c, score: Math.round(score * 1000) / 1000 });
  }
  scored.sort((a, b) => b.score - a.score || String(a.claim.id ?? "").localeCompare(String(b.claim.id ?? "")));

  /** @type {any[]} */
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
    const line = renderHit(hit);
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

/** 一行记忆卡：`- [kind] text — (episode seq N)`。@param {any} hit */
export function renderHit(hit) {
  return `- [${hit.kind}] ${hit.text} — (${hit.cite.episode} seq ${hit.cite.seq})`;
}