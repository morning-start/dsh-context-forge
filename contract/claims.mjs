/**
 * contract/claims.mjs —— claim 侧对账的四类判据。纯函数（只读盘上的棋谱），不写任何东西。
 *
 * 判据（每条都能红）：
 *   1. 结构    复用 `validateClaim`；JSON 坏行单独一码 `claim/json`
 *   2. episode `ep-<sid8>` → `sessions/<sid>` 唯一目录（规则取自 `longmemory:src/rooms/cli.mjs:174-177`）
 *   3. 回指     `seq` 必须在该图的节点 seq 集合里；`quote` 必须是图内某段文本的逐字子串
 *   4. 重复     同一 `(episode, seq, quote)` 出现两次 = 同一事实重复入馆
 *
 * 边界：`quote` 只与**图里已有的文本**比对（节点 text、边 action / errorSnippet / verify.summary）。
 * 会话消息正文在 zstd 日志里，本仓不读——所以"quote 是真的说过"这件事，本模块只证明到"图里有这句"。
 */
import fs from "node:fs";
import path from "node:path";

import { validateClaim } from "./validate.mjs";

/**
 * @typedef {{line:number, id:string|null, code:string, path:string, message:string}} ClaimFailure
 * @typedef {{
 *   claims:number, ok:number,
 *   counts:{schema:number, "episode-unresolved":number, "seq-unresolved":number, "quote-unresolved":number, duplicate:number, json:number},
 *   failures:ClaimFailure[], episodes:string[]
 * }} ClaimReport
 */

/**
 * @param {string} text jsonl 文本（一行一个 claim）
 * @param {{graphRoot:string, now?:number}} opts
 * @returns {ClaimReport}
 */
export function checkClaims(text, { graphRoot }) {
  /** @type {ClaimFailure[]} */
  const failures = [];
  const counts = { schema: 0, "episode-unresolved": 0, "seq-unresolved": 0, "quote-unresolved": 0, duplicate: 0, json: 0 };
  const episodes = [];
  const seen = new Map();
  const index = buildSessionIndex(graphRoot);
  /** @type {Map<string, any>} */
  const graphCache = new Map();
  let claims = 0;
  let ok = 0;

  const lines = String(text).split(/\r?\n/);
  lines.forEach((raw, i) => {
    if (raw.trim() === "") return;
    const line = i + 1;
    let claim;
    try {
      claim = JSON.parse(raw);
    } catch (error) {
      counts.json += 1;
      failures.push({ line, id: null, code: "claim/json", path: "", message: `第 ${line} 行不是 JSON：${error.message}` });
      return;
    }
    claims += 1;
    const id = typeof claim?.id === "string" ? claim.id : null;

    const structural = validateClaim(claim);
    if (!structural.ok) {
      counts.schema += 1;
      for (const error of structural.errors) {
        failures.push({ line, id, code: error.code, path: error.path, message: error.message });
      }
      return;
    }

    const episode = claim.support[0]?.episode;
    const resolved = resolveEpisode(episode, index);
    if (!resolved.ok) {
      counts["episode-unresolved"] += 1;
      failures.push({
        line,
        id,
        code: "claim/episode-unresolved",
        path: "support.0.episode",
        message: resolved.reason,
      });
      return;
    }
    if (!episodes.includes(episode)) episodes.push(episode);

    const graph = loadGraph(resolved.file, graphCache);
    if (!graph) {
      counts["episode-unresolved"] += 1;
      failures.push({ line, id, code: "claim/episode-unresolved", path: "support.0.episode", message: `棋谱不可解析：${resolved.file}` });
      return;
    }

    const seqs = new Set(Object.values(graph.nodes ?? {}).map((node) => node.seq));
    const corpus = textCorpus(graph);
    let clean = true;
    for (const [si, support] of claim.support.entries()) {
      if (!seqs.has(support.seq)) {
        counts["seq-unresolved"] += 1;
        clean = false;
        failures.push({
          line,
          id,
          code: "claim/seq-unresolved",
          path: `support.${si}.seq`,
          message: `seq ${support.seq} 不在 ${episode} 的节点 seq 集合里（共 ${seqs.size} 个）`,
        });
      }
      if (!corpus.some((body) => body.includes(support.quote))) {
        counts["quote-unresolved"] += 1;
        clean = false;
        failures.push({
          line,
          id,
          code: "claim/quote-unresolved",
          path: `support.${si}.quote`,
          message: `引文在图里找不到逐字匹配：${JSON.stringify(support.quote.slice(0, 40))}`,
        });
      }
      const key = `${support.episode}\u0000${support.seq}\u0000${support.quote}`;
      if (seen.has(key)) {
        counts.duplicate += 1;
        clean = false;
        failures.push({
          line,
          id,
          code: "claim/duplicate",
          path: `support.${si}`,
          message: `同一 (episode, seq, quote) 已出现在第 ${seen.get(key)} 行`,
        });
      } else {
        seen.set(key, line);
      }
    }
    if (clean) ok += 1;
  });

  return { claims, ok, counts, failures, episodes };
}

/**
 * 会话目录索引：归一化 sid（去 `session-` 前缀）→ 目录名。
 * @param {string} graphRoot
 */
function buildSessionIndex(graphRoot) {
  const dir = path.join(graphRoot, "sessions");
  /** @type {{sid:string, dir:string}[]} */
  const out = [];
  try {
    for (const sid of fs.readdirSync(dir)) {
      if (fs.existsSync(path.join(dir, sid, "graph.json"))) out.push({ sid: normalizeSid(sid), dir: path.join(dir, sid) });
    }
  } catch {
    /* 根不存在：所有 claim 都会落到 episode-unresolved，这是对的 */
  }
  return out;
}

/** @param {string} sid */
function normalizeSid(sid) {
  return String(sid).replace(/^session-/, "");
}

/**
 * `ep-<sid8>` → 唯一目录。0 个 = 未知，>1 = 歧义（都算失败，不猜）。
 * @param {string} episode
 * @param {{sid:string, dir:string}[]} index
 * @returns {{ok:true, file:string} | {ok:false, reason:string}}
 */
function resolveEpisode(episode, index) {
  if (typeof episode !== "string" || !episode.startsWith("ep-")) {
    return { ok: false, reason: `episode 必须是 ep-<sid8>，拿到 ${JSON.stringify(episode)}` };
  }
  const key = episode.slice(3);
  if (key === "") return { ok: false, reason: "episode 的 sid8 为空" };
  const hits = index.filter((item) => item.sid.startsWith(key));
  if (hits.length === 0) return { ok: false, reason: `没有以 ${key} 开头的会话目录` };
  if (hits.length > 1) return { ok: false, reason: `${key} 命中 ${hits.length} 个会话目录，无法判唯一` };
  return { ok: true, file: path.join(hits[0].dir, "graph.json") };
}

/**
 * @param {string} file
 * @param {Map<string, any>} cache
 */
function loadGraph(file, cache) {
  if (cache.has(file)) return cache.get(file);
  let graph = null;
  try {
    graph = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    graph = null;
  }
  cache.set(file, graph);
  return graph;
}

/**
 * 图里可回指的文本：节点 text、边 action / errorSnippet / verify.summary。
 * @param {any} graph
 * @returns {string[]}
 */
function textCorpus(graph) {
  const out = [];
  for (const node of Object.values(graph?.nodes ?? {})) {
    if (typeof node?.text === "string" && node.text) out.push(node.text);
  }
  for (const edge of Object.values(graph?.edges ?? {})) {
    for (const key of ["action", "errorSnippet"]) {
      const value = edge?.[key];
      if (typeof value === "string" && value) out.push(value);
    }
    const summary = edge?.verify?.summary;
    if (typeof summary === "string" && summary) out.push(summary);
  }
  return out;
}