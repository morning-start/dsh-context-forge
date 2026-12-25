/**
 * algorithms/memory-hybrid-recall.mjs —— 混合召回（Hybrid Recall，HR）。
 *
 * 单个信号都不够稳：词面召回要求字面重叠（换个说法就丢了）；向量召回需要 embedding 端口；
 * 只按新近会丢掉老但重要的规则；只按多出处会抬高重复得多的噪声。
 * 这里把可用的信号归一化后加权融合：
 *   词面（IDF × kind 权重）
 *   + 向量相似度（可选：宿主传入 embedding 端口时）
 *   + 证据（多出处、semantic 状态）
 *   + 新近度（occurredAt 时间衰减）
 *   + 图锚定（support 的 edgeId/nodeId 仍在当前图里）
 *   + 重要度（claim.importance 可选）
 *   + 实体（路径/包名/点分标识等；query 与 claim 共享实体时加分）
 *   + 链接（_store.links 的 1~maxHops 跳传播：邻居的分数按 hopWeight 衰减传给下一跳）
 * 最后可选调用 rerank 端口重排。
 *
 * 没有 embedding / rerank 端口时退化为「词面 + 证据 + 新近 + 图锚定 + 链接」，仍是确定性的，
 * 所以这个算法现在就能接入；将来宿主补齐 Retriever 端口不需要改算法。
 *
 * 不变式：只召回可见 scope 内的 observed/candidate/semantic；cite 来自 claim.support[k]；
 * 预算超了记 dropped.count；输出过 validateRecall。
 */
import { CLAIM_KINDS } from "@morning-start/dsh-context-forge-sdk/contract/names.mjs";
import { estimateTokens } from "@morning-start/dsh-context-forge-sdk/contract/tokens.mjs";
import { isScopeVisible } from "@morning-start/dsh-context-forge-sdk/contract/scope.mjs";
import { tokenize } from "./memory-lexical.mjs";
import { claimOccurredAt } from "./memory-rule-recency.mjs";

export const name = "semantic-hybrid-recall";
export const version = 2;

export const SETTINGS = Object.freeze([
  Object.freeze({
    key: "maxTextChars", label: "每条命中最多字数", type: "number", integer: true, default: 200, min: 20, max: 2000, step: 10, unit: "字符",
    hint: "召回卡片里记忆正文最多保留的字符数（超出截断，不改写、也不影响引文 quote）。",
  }),
  Object.freeze({
    key: "embeddingWeight", label: "向量相似度权重", type: "number", default: 1, min: 0, max: 5, step: 0.1,
    hint: "宿主提供 embedding 端口时，向量余弦相似度占的权重；没有向量端口或调用失败时自动忽略。",
  }),
  Object.freeze({
    key: "evidenceWeight", label: "证据权重", type: "number", default: 0.3, min: 0, max: 2, step: 0.05,
    hint: "多出处与 semantic 状态的加权：出处每多一条 +0.15，semantic +0.2，再乘这个权重。",
  }),
  Object.freeze({
    key: "recencyWeight", label: "新近度权重", type: "number", default: 0.3, min: 0, max: 2, step: 0.05,
    hint: "按 occurredAt 的半衰期 14 天衰减（0.5~1），再乘这个权重；没有时间戳按 1 算。",
  }),
  Object.freeze({
    key: "halfLifeDays", label: "时间半衰期", type: "number", default: 14, min: 1, max: 365, step: 1, unit: "天",
    hint: "新近度因子 = 0.5 + 0.5·e^(−ageDays / 半衰期)。",
  }),
  Object.freeze({
    key: "graphWeight", label: "图锚定权重", type: "number", default: 0.3, min: 0, max: 2, step: 0.05,
    hint: "support 的 edgeId/nodeId 仍在当前图里时加分（每个锚点 0.5，最多 1）。",
  }),
  Object.freeze({
    key: "importanceWeight", label: "重要度权重", type: "number", default: 0.2, min: 0, max: 2, step: 0.05,
    hint: "claim.importance（0~1，可选）的权重；没有这个字段的记忆不加此项。",
  }),
  Object.freeze({
    key: "linkWeight", label: "笔记链接权重", type: "number", default: 0.15, min: 0, max: 2, step: 0.05,
    hint: "_store.links 的多跳传播命中时额外加的分；没有链接时无影响。",
  }),
  Object.freeze({
    key: "entityWeight", label: "实体重合权重", type: "number", default: 0.2, min: 0, max: 2, step: 0.05,
    hint: "query 与 claim 共享实体（文件路径、@scope/包名、foo.bar / snake_case 标识等）时加分；没有实体时无影响。",
  }),
  Object.freeze({
    key: "hopWeight", label: "链接跳传播衰减", type: "number", default: 0.1, min: 0, max: 1, step: 0.05,
    hint: "沿 _store.links 每多跳一步，邻居分数乘的衰减系数（0=不传播多跳）。",
  }),
  Object.freeze({
    key: "maxHops", label: "链接最多几跳", type: "number", integer: true, default: 2, min: 0, max: 3, step: 1, unit: "跳",
    hint: "0=不做链接传播；1=只做直接邻居；2=邻居的邻居也能进入候选。",
  }),
  Object.freeze({
    key: "minEmbeddingSimilarity", label: "向量命中阈值", type: "number", default: 0.2, min: 0, max: 1, step: 0.05,
    hint: "只有余弦相似度达到这个值的 claim 才能单靠向量进入候选；0 = 所有向量非负的都可进入。",
  }),
]);

const RECALLABLE_STATES = new Set(["observed", "candidate", "semantic"]);
const KIND_WEIGHT = { antipattern: 1.3, rule: 1.15, preference: 1.0, fact: 1.0, pattern: 1.0 };
const DAY_MS = 24 * 60 * 60 * 1000;

function num(value, fallback) {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function clamp01(value) {
  return Math.max(0, Math.min(1, value));
}

function clipChars(text, max) {
  const chars = [...String(text ?? "")];
  return chars.length <= max ? String(text ?? "") : chars.slice(0, Math.max(1, max)).join("");
}

function cosine(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length === 0 || b.length === 0) return null;
  const n = Math.min(a.length, b.length);
  let dot = 0;
  let aa = 0;
  let bb = 0;
  for (let i = 0; i < n; i += 1) {
    const x = Number(a[i]);
    const y = Number(b[i]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    dot += x * y;
    aa += x * x;
    bb += y * y;
  }
  if (aa <= 0 || bb <= 0) return null;
  return dot / (Math.sqrt(aa) * Math.sqrt(bb));
}

function graphIndex(graph) {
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

/** 从 _store.links 读出另一端的 claimId（兼容字符串与对象两种写法）。 */
function linkedIds(claim) {
  const raw = claim?._store && Array.isArray(claim._store.links) ? claim._store.links : [];
  const ids = [];
  for (const link of raw) {
    if (typeof link === "string" && link !== "") ids.push(link);
    else if (link && typeof link === "object" && typeof link.claimId === "string" && link.claimId !== "") ids.push(link.claimId);
  }
  return ids;
}

/**
 * 抽「实体」：路径、@scope/包名、带 . _ - 的标识、反引号里的代码片段。
 * 目的不是做完整 NER，而是让「提到同一个文件/包/函数名」在改写措辞后仍能被识别为强信号。
 * @param {unknown} text
 * @returns {Set<string>}
 */
export function extractEntities(text) {
  const s = String(text ?? "");
  const out = new Set();
  const patterns = [
    /@[a-z0-9_.-]+\/[a-z0-9_.-]+/gi,
    /[a-z]:[\\/][^\s`"'()[\]{}<>]+/gi,
    /(?:[a-z0-9_.-]+[\\/])+[a-z0-9_.-]+/gi,
    /[a-z0-9][a-z0-9_.-]*[._-][a-z0-9_.-]+/gi,
    /`([^`]{2,80})`/g,
  ];
  for (const pattern of patterns) {
    for (const match of s.matchAll(pattern)) {
      const raw = String(match[1] ?? match[0] ?? "").trim().replace(/^[\\/]+|[.,;:]+$/g, "").toLowerCase();
      if (raw.length >= 2 && raw.length <= 160) out.add(raw);
    }
  }
  return out;
}

async function embeddingScores({ embedding, query, claims }) {
  const scores = new Map();
  if (!embedding || typeof embedding.embed !== "function" || claims.length === 0) return { scores, used: false };
  const texts = [String(query ?? ""), ...claims.map((c) => String(c.text || c?.support?.[0]?.quote || ""))];
  let result;
  try {
    result = await embedding.embed(texts, { purpose: "recall" });
  } catch {
    return { scores, used: false };
  }
  const vectors = Array.isArray(result) ? result : Array.isArray(result?.vectors) ? result.vectors : null;
  if (!Array.isArray(vectors) || vectors.length !== texts.length) return { scores, used: false };
  const queryVector = vectors[0];
  if (!Array.isArray(queryVector)) return { scores, used: false };
  for (let i = 0; i < claims.length; i += 1) {
    const similarity = cosine(queryVector, vectors[i + 1]);
    if (similarity !== null) scores.set(String(claims[i]?.id ?? ""), clamp01(similarity));
  }
  return { scores, used: scores.size > 0 };
}

/** rerank 端口可能返回 {results:[{index,score}]} 或数组；统一成 index → score。 */
function parseRerank(result) {
  const rows = Array.isArray(result) ? result : Array.isArray(result?.results) ? result.results : null;
  if (!rows) return null;
  const out = new Map();
  rows.forEach((row, position) => {
    if (typeof row === "number" && Number.isFinite(row)) {
      out.set(position, row);
      return;
    }
    if (!row || typeof row !== "object") return;
    const index = Number(row.index ?? row.id ?? position);
    const score = Number(row.score ?? row.relevance ?? 0);
    if (Number.isInteger(index) && Number.isFinite(score)) out.set(index, score);
  });
  return out.size > 0 ? out : null;
}

/**
 * @param {{claims?:any[], query?:string, scopeKey?:string|null, budgetTokens?:number, limit?:number,
 *          settings?:any, now?:number|null, graph?:any|null, embedding?:any, rerank?:any}} input
 */
export async function recallHybrid({ claims = [], query = "", scopeKey = null, budgetTokens = 300, limit = 5, settings = null, now = null, graph = null, embedding = null, rerank = null } = {}) {
  const list = Array.isArray(claims) ? claims.filter((c) => c && typeof c === "object") : [];
  const configured = settings && typeof settings === "object" ? settings : {};
  const textChars = Number.isInteger(configured.maxTextChars) && configured.maxTextChars >= 0 ? configured.maxTextChars : 200;
  const embeddingWeight = num(configured.embeddingWeight, 1);
  const evidenceWeight = num(configured.evidenceWeight, 0.3);
  const recencyWeight = num(configured.recencyWeight, 0.3);
  const halfLifeDays = num(configured.halfLifeDays, 14) > 0 ? num(configured.halfLifeDays, 14) : 14;
  const graphWeight = num(configured.graphWeight, 0.3);
  const importanceWeight = num(configured.importanceWeight, 0.2);
  const linkWeight = num(configured.linkWeight, 0.15);
  const entityWeight = num(configured.entityWeight, 0.2);
  const hopWeight = clamp01(num(configured.hopWeight, 0.1));
  const maxHops = Number.isInteger(configured.maxHops) && configured.maxHops >= 0 ? Math.min(3, configured.maxHops) : 2;
  const minEmbedding = clamp01(num(configured.minEmbeddingSimilarity, 0.2));
  const queryTokens = [...new Set(tokenize(query))];
  const queryEntities = extractEntities(query);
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

  const { scores: embScores, used: embeddingUsed } = await embeddingScores({ embedding, query, claims: pool });
  const index = graphIndex(graph);
  const nowValue = now !== null && now !== undefined && Number.isFinite(Number(now)) ? Number(now) : null;
  const recency = (claim) => {
    if (nowValue === null) return 1;
    const at = claimOccurredAt(claim);
    if (at === null) return 1;
    const ageDays = Math.max(0, (nowValue - at) / DAY_MS);
    return 0.5 + 0.5 * Math.exp(-ageDays / halfLifeDays);
  };

  /** 第一遍：算可用信号，并确定哪些 claim 是「强命中」。 */
  /** @type {Map<any, {lexical:number, embedding:number, evidence:number, recency:number, anchored:number, importance:number|null, entity:number}>} */
  const signals = new Map();
  let maxLexical = 0;
  const strongIds = new Set();
  for (const c of pool) {
    const toks = docTokens.get(c);
    let lexical = 0;
    for (const t of queryTokens) if (toks.has(t)) lexical += idf(t);
    lexical *= KIND_WEIGHT[c.kind] ?? 1.0;
    const id = String(c.id ?? "");
    const embeddingScore = embScores.get(id) ?? 0;
    const anchored = anchoredCount(c, index);
    const supportCount = Array.isArray(c.support) ? c.support.length : 0;
    const evidence = Math.max(0, supportCount - 1) * 0.15 + (c.state === "semantic" ? 0.2 : 0);
    const impRaw = c.importance ?? c?._store?.importance;
    const importance = impRaw !== undefined && impRaw !== null && Number.isFinite(Number(impRaw)) ? clamp01(Number(impRaw)) : null;
    const claimText = [c.text ?? "", ...(Array.isArray(c.support) ? c.support : []).map((s) => s?.quote ?? "")].join("\n");
    const claimEntities = extractEntities(claimText);
    let matchedEntities = 0;
    for (const entity of queryEntities) if (claimEntities.has(entity)) matchedEntities += 1;
    const entity = queryEntities.size > 0 ? matchedEntities / queryEntities.size : 0;
    signals.set(c, { lexical, embedding: embeddingScore, evidence, recency: recency(c), anchored, importance, entity });
    if (lexical > 0 || embeddingScore >= minEmbedding || anchored > 0 || entity > 0) strongIds.add(id);
    if (lexical > maxLexical) maxLexical = lexical;
  }

  // 链接邻接（双向）：供 maxHops 跳的分数传播使用。
  const linkAdj = new Map();
  for (const c of pool) {
    const id = String(c.id ?? "");
    const ids = linkedIds(c);
    if (ids.length === 0) continue;
    for (const other of ids) {
      if (!linkAdj.has(id)) linkAdj.set(id, new Set());
      linkAdj.get(id).add(other);
      if (!linkAdj.has(other)) linkAdj.set(other, new Set());
      linkAdj.get(other).add(id);
    }
  }

  // 基分只给强命中；其他 claim 靠链接传播（1~maxHops 跳）进入候选。
  const baseScores = new Map();
  for (const c of pool) {
    const id = String(c.id ?? "");
    if (!strongIds.has(id)) continue;
    const sig = signals.get(c);
    const lexicalNorm = maxLexical > 0 ? sig.lexical / maxLexical : 0;
    const graphSignal = Math.min(1, sig.anchored * 0.5);
    const rawScore =
      lexicalNorm +
      embeddingWeight * sig.embedding +
      evidenceWeight * sig.evidence +
      recencyWeight * sig.recency +
      graphWeight * graphSignal +
      importanceWeight * (sig.importance ?? 0) +
      entityWeight * sig.entity;
    baseScores.set(id, rawScore);
  }
  const propagated = new Map(baseScores);
  let frontier = new Map(baseScores);
  for (let hop = 1; hop <= maxHops; hop += 1) {
    const next = new Map();
    for (const [id, score] of frontier) {
      const neighbors = linkAdj.get(id);
      if (!neighbors) continue;
      for (const other of neighbors) {
        if (other === id) continue;
        const value = score * hopWeight;
        if (value > (next.get(other) ?? 0)) next.set(other, value);
      }
    }
    if (next.size === 0) break;
    for (const [id, value] of next) {
      if (value > (propagated.get(id) ?? 0)) propagated.set(id, value);
    }
    frontier = next;
  }

  const scored = [];
  for (const c of pool) {
    const sig = signals.get(c);
    const id = String(c.id ?? "");
    const base = baseScores.get(id) ?? 0;
    const prop = propagated.get(id) ?? 0;
    if (base <= 0 && prop <= 0) continue;
    const linkSignal = prop > base ? 1 : 0;
    const rawScore = Math.max(base, prop) + linkWeight * linkSignal;
    const score = Math.max(1e-6, Math.round(rawScore * 1000) / 1000 || 0.001);
    scored.push({ claim: c, score, signals: sig, linkSignal });
  }
  scored.sort((a, b) => b.score - a.score || String(a.claim.id ?? "").localeCompare(String(b.claim.id ?? "")));

  // 可选重排：只在宿主提供 rerank 端口时走这一步；失败或无结果忽略。
  let reranked = false;
  if (rerank && typeof rerank.rerank === "function" && scored.length > 1) {
    try {
      const result = await rerank.rerank({
        query: String(query ?? ""),
        documents: scored.map((row) => String(row.claim.text || row.claim?.support?.[0]?.quote || "")),
        topK: Math.max(1, Math.min(limit * 2, scored.length)),
      });
      const rerankScores = parseRerank(result);
      if (rerankScores) {
        let maxAbs = 0;
        for (const v of rerankScores.values()) maxAbs = Math.max(maxAbs, Math.abs(v));
        if (maxAbs > 0) {
          for (const [index, value] of rerankScores.entries()) {
            const row = scored[index];
            if (!row) continue;
            const normalized = clamp01(value / maxAbs);
            row.score = Math.max(1e-6, Math.round((row.score + 0.5 * normalized) * 1000) / 1000 || 0.001);
          }
          scored.sort((a, b) => b.score - a.score || String(a.claim.id ?? "").localeCompare(String(b.claim.id ?? "")));
          reranked = true;
        }
      }
    } catch {
      /* 重排端口失败不影响召回 */
    }
  }

  const hits = [];
  let used = 0;
  let dropped = 0;
  for (const { claim, score, signals: sig, linkSignal } of scored) {
    if (hits.length >= limit) {
      dropped += 1;
      continue;
    }
    const support = Array.isArray(claim.support) ? claim.support[0] : null;
    if (!support) continue;
    const text = clipChars(claim.text || support.quote || "", textChars);
    const shape = {
      rank: hits.length + 1,
      claimId: String(claim.id ?? ""),
      kind: CLAIM_KINDS.includes(claim.kind) ? claim.kind : String(claim.kind ?? ""),
      score,
      text,
      cite: { episode: support.episode, seq: support.seq, quote: support.quote },
      signals: {
        lexical: Math.round(sig.lexical * 1000) / 1000,
        embedding: Math.round(sig.embedding * 1000) / 1000,
        evidence: Math.round(sig.evidence * 1000) / 1000,
        recency: Math.round(sig.recency * 1000) / 1000,
        graphAnchored: sig.anchored,
        importance: sig.importance,
        entity: Math.round(sig.entity * 1000) / 1000,
        link: linkSignal === 1,
      },
    };
    const cost = estimateTokens(`- [${shape.kind}] ${shape.text} — (${shape.cite.episode} seq ${shape.cite.seq})`);
    if (used + cost > budgetTokens) {
      dropped += 1;
      continue;
    }
    used += cost;
    hits.push(shape);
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
    stats: {
      embeddingUsed,
      reranked,
      graphAnchored: pool.filter((c) => (signals.get(c)?.anchored ?? 0) > 0).length,
      candidates: scored.length,
      linkBoosted: scored.filter((row) => row.linkSignal === 1).length,
      entityQuery: queryEntities.size,
    },
  };
}

export default { recallHybrid, name, version };
