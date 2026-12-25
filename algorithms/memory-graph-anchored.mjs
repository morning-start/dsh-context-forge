/**
 * algorithms/memory-graph-anchored.mjs —— 图锚定词面召回（GAR）。
 *
 * 在 LCR 的词面评分上，额外看 claim.support[].edgeId / nodeId 是否还在当前传入的图里：
 * 仍挂在当前图上的出处更可信，给一个可调 boost；没有图时退化为词面召回。
 */
import { CLAIM_KINDS } from "@morning-start/dsh-context-forge-sdk/contract/names.mjs";
import { estimateTokens } from "@morning-start/dsh-context-forge-sdk/contract/tokens.mjs";
import { isScopeVisible } from "@morning-start/dsh-context-forge-sdk/contract/scope.mjs";
import { tokenize } from "./memory-lexical.mjs";

export const name = "lexical-graph-recall";
export const version = 1;

export const SETTINGS = Object.freeze([
  Object.freeze({
    key: "maxTextChars", label: "每条命中最多字数", type: "number", integer: true, default: 200, min: 20, max: 2000, step: 10, unit: "字符",
    hint: "召回卡片里记忆正文最多保留的字符数（超出截断，不改写、也不影响引文 quote）。",
  }),
  Object.freeze({
    key: "graphBoost", label: "图锚定加权", type: "number", default: 0.5, min: 0, max: 5, step: 0.1,
    hint: "claim 的 edgeId/nodeId 仍在当前图里时，分数乘以 1 + graphBoost × 锚定出处数。0 = 只看词面。",
  }),
]);

const RECALLABLE_STATES = new Set(["observed", "candidate", "semantic"]);
const KIND_WEIGHT = { antipattern: 1.3, rule: 1.15, preference: 1.0, fact: 1.0, pattern: 1.0 };

function pickCount(...candidates) {
  for (const c of candidates) if (Number.isInteger(c) && c >= 0) return c;
  return undefined;
}

function clipChars(text, max) {
  const chars = [...String(text ?? "")];
  return chars.length <= max ? String(text ?? "") : chars.slice(0, Math.max(1, max)).join("");
}

export function createGraphIndex(graph) {
  const edges = graph && typeof graph === "object" && graph.edges && typeof graph.edges === "object" ? graph.edges : {};
  const nodes = graph && typeof graph === "object" && graph.nodes && typeof graph.nodes === "object" ? graph.nodes : {};
  return { edges: new Set(Object.keys(edges)), nodes: new Set(Object.keys(nodes)) };
}

function anchoredCount(claim, index) {
  let count = 0;
  for (const support of Array.isArray(claim?.support) ? claim.support : []) {
    if (!support || typeof support !== "object") continue;
    if (typeof support.edgeId === "string" && index.edges.has(support.edgeId)) count += 1;
    if (typeof support.nodeId === "string" && index.nodes.has(support.nodeId)) count += 1;
  }
  return count;
}

export function recallGraphAnchored({ claims = [], query = "", scopeKey = null, budgetTokens = 300, limit = 5, graph = null, graphIndex = null, settings = null } = {}) {
  const list = Array.isArray(claims) ? claims.filter((c) => c && typeof c === "object") : [];
  const configured = settings && typeof settings === "object" ? settings : {};
  const textChars = pickCount(configured.maxTextChars) ?? 200;
  const graphBoost = typeof configured.graphBoost === "number" && Number.isFinite(configured.graphBoost) && configured.graphBoost >= 0
    ? configured.graphBoost
    : 0.5;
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
  const index = graphIndex ?? createGraphIndex(graph);
  let graphAnchored = 0;

  const scored = [];
  for (const c of pool) {
    const toks = docTokens.get(c);
    let lexical = 0;
    for (const t of queryTokens) if (toks.has(t)) lexical += idf(t);
    const anchored = anchoredCount(c, index);
    if (anchored > 0) graphAnchored += 1;
    const base = lexical > 0 ? lexical : (anchored > 0 ? 0.2 * anchored : 0);
    if (base <= 0) continue;
    const score = base * (KIND_WEIGHT[c.kind] ?? 1.0) * (1 + graphBoost * anchored);
    scored.push({ claim: c, score: Math.round(score * 1000) / 1000, anchored });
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
    stats: { graphAnchored },
  };
}

/**
 * 对象会话形态：按 graph 对象身份缓存图索引；refresh / consolidate 清缓存。
 * 只在有图索引缓存需要时接 refresh / consolidate；不伪造 observe / inject。
 */
export function createGraphAnchoredSession() {
  let cache = new WeakMap();
  return {
    recall(input = {}) {
      const graph = input.graph;
      let index = null;
      let hit = false;
      if (graph && typeof graph === "object") {
        index = cache.get(graph) ?? null;
        if (index) hit = true;
        else {
          index = createGraphIndex(graph);
          cache.set(graph, index);
        }
      }
      const out = recallGraphAnchored({ ...input, graphIndex: index });
      return { ...out, stats: { ...(out.stats ?? {}), graphCache: hit ? "hit" : "miss" } };
    },
    refresh() {
      cache = new WeakMap();
      return { ok: true, refreshed: true };
    },
    consolidate() {
      cache = new WeakMap();
      return { ok: true, consolidated: true };
    },
    dispose() {
      cache = new WeakMap();
    },
  };
}

export default { recallGraphAnchored, createGraphAnchoredSession };
