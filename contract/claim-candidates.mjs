/**
 * contract/claim-candidates.mjs —— 图 → claim 候选（纯函数，不读盘、不写盘）。
 *
 * 这一层只做"把图里已有的东西搬成信封"，不做判断、不做归纳：
 *   · 选边：`classifyDangling` ∈ {residue, candidate}（待搬运的两类）
 *   · quote：`errorSnippet` → `verify.summary` → `action`，取第一个非空，**逐字**
 *   · seq：边 `from` 节点的 seq；`from=null`（根边）退到 `to` 节点
 *   · scopeKey：`w:<unknown>` —— 图里的 `cwd` 是 profile 目录，不是工作区（见台账条目 1），不伪造
 *
 * 跳过一律"如实计数"，不静默丢：调用方必须能把"少了几条、为什么"说出来。
 */
import { classifyDangling } from "./classify.mjs";

/**
 * @typedef {{claim: any} | {skipped: {edgeId: string, reason: string}} | {duplicate: string}} Candidate
 */

/**
 * @param {any} graph
 * @param {{sessionId?: string, now?: number, includeSettled?: boolean, scopeKey?: string}} [opts]
 * @returns {{claims: any[], skipped: {edgeId:string, reason:string}[], droppedDuplicates: number, candidates: number}}
 */
export function candidatesFromGraph(graph, { sessionId, now = Date.now(), includeSettled = false, scopeKey = "w:<unknown>" } = {}) {
  const sid = String(sessionId ?? graph?.sessionId ?? "").trim();
  const episode = toEpisode(sid);
  const claims = [];
  const skipped = [];
  const seen = new Set();
  let droppedDuplicates = 0;
  let candidates = 0;

  const edges = Object.entries(graph?.edges ?? {});
  for (const [edgeId, edge] of edges) {
    const kind = classifyDangling(edge, { graph, now });
    const selected = kind === "residue" || kind === "candidate" || (includeSettled && kind === "none");
    if (!selected) continue;
    candidates += 1;

    const quote = pickQuote(edge);
    if (!quote) {
      skipped.push({ edgeId, reason: "no-quote（errorSnippet / verify.summary / action 全为空）" });
      continue;
    }
    const seq = pickSeq(edge, graph);
    if (seq === null) {
      skipped.push({ edgeId, reason: "no-seq（from 与 to 都没有节点 seq）" });
      continue;
    }
    const key = `${episode}\u0000${seq}\u0000${quote}`;
    if (seen.has(key)) {
      droppedDuplicates += 1;
      continue;
    }
    seen.add(key);

    claims.push({
      id: `c-${episode.slice(3)}-${edgeId}`,
      kind: "antipattern",
      scopeKey,
      support: [{ episode, seq, quote }],
    });
  }

  return { claims, skipped, droppedDuplicates, candidates };
}

/** 会话 id → `ep-<sid8>`（与 `longmemory:src/rooms/cli.mjs:174-177` 同规则）。 */
export function toEpisode(sessionId) {
  const raw = String(sessionId ?? "").replace(/^session-/, "");
  return `ep-${raw.slice(0, 8)}`;
}

/**
 * @param {any} edge
 * @returns {string}
 */
function pickQuote(edge) {
  for (const value of [edge?.errorSnippet, edge?.verify?.summary, edge?.action]) {
    if (typeof value === "string" && value.trim() !== "") return value;
  }
  return "";
}

/**
 * 源节点 seq；根边（from=null）退到 to 节点。
 * @param {any} edge
 * @param {any} graph
 * @returns {number|null}
 */
function pickSeq(edge, graph) {
  const candidates = [edge?.from, edge?.to];
  for (const nodeId of candidates) {
    if (nodeId == null) continue;
    const node = graph?.nodes?.[nodeId];
    if (Number.isInteger(node?.seq)) return node.seq;
  }
  return null;
}