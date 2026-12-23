/**
 * contract/claims.mjs —— claim 侧对账的四类判据。纯函数（只读盘），不写任何东西。
 *
 * 判据（每条都能红）——**以真实 claim 为准，不是以棋谱为准**：
 *   1. 结构    复用 `validateClaim`；JSON 坏行单独一码 `claim/json`
 *   2. episode `ep-<sid8>` → `sessions/<sid>` 唯一目录（`longmemory:src/rooms/cli.mjs:174-177`）
 *   3. 回指     `seq` 必须是**会话事件** seq；`quote` 归一化后必须是该事件消息文本的子串
 *              归一化 = 去 ANSI + `\s+` 折单空格 + trim（`longmemory:src/rooms/claim.mjs:155-159`）
 *   4. 重复     同一 `(episode, seq, quote)` 出现两次 = 同一事实重复入馆
 *
 * 为什么不再拿棋谱当裁判：真实 claim 的 seq 是事件 seq（tool/result 等），图的节点只覆盖 user/agent 轮；
 * 拿图判会把 6/8 条真实 claim 误判失败。日志路径两处：夹具原地 `<graphRoot>/sessions/<sid>/`，
 * 真机 `<DSH_HOME>/sessions/<scope>/<sid>/`。
 */
import fs from "node:fs";
import path from "node:path";

import { validateClaim } from "./validate.mjs";
import { findSessionLog, logTextBySeq, normalizeText } from "./session-log.mjs";

/**
 * @typedef {{line:number, id:string|null, code:string, path:string, message:string}} ClaimFailure
 * @typedef {{
 *   claims:number, ok:number,
 *   counts:{schema:number, "episode-unresolved":number, "log-missing":number, "seq-unresolved":number, "quote-unresolved":number, duplicate:number, json:number},
 *   failures:ClaimFailure[], episodes:string[]
 * }} ClaimReport
 */

/**
 * @param {string} text jsonl 文本（一行一个 claim）
 * @param {{graphRoot:string}} opts
 * @returns {ClaimReport}
 */
export function checkClaims(text, { graphRoot }) {
  /** @type {ClaimFailure[]} */
  const failures = [];
  const counts = { schema: 0, "episode-unresolved": 0, "log-missing": 0, "seq-unresolved": 0, "quote-unresolved": 0, "edge-unresolved": 0, "node-unresolved": 0, duplicate: 0, json: 0 };
  const episodes = [];
  const seen = new Map();
  const index = buildSessionIndex(graphRoot);
  /** @type {Map<string, Map<number,string>|null>} */
  const logCache = new Map();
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
      failures.push({ line, id, code: "claim/episode-unresolved", path: "support.0.episode", message: resolved.reason });
      return;
    }
    if (!episodes.includes(episode)) episodes.push(episode);

    if (!logCache.has(resolved.dir)) {
      const file = findSessionLog(graphRoot, resolved.sid);
      logCache.set(resolved.dir, file ? logTextBySeq(file) : null);
    }
    const seqText = logCache.get(resolved.dir);
    if (!seqText) {
      counts["log-missing"] += 1;
      failures.push({
        line,
        id,
        code: "claim/log-missing",
        path: "support.0.episode",
        message: `找不到或解不开 ${resolved.sid} 的会话日志（session.v4.jsonl.zstd）`,
      });
      return;
    }

    // 可选出处：support.edgeId / nodeId 必须真的长在这一局的图里（claim ↔ 图的交叉核对）。
    if (!graphCache.has(resolved.dir)) graphCache.set(resolved.dir, readGraph(resolved.dir));
    const graph = graphCache.get(resolved.dir);

    let clean = true;
    for (const [si, support] of claim.support.entries()) {
      if (!seqText.has(support.seq)) {
        counts["seq-unresolved"] += 1;
        clean = false;
        failures.push({
          line,
          id,
          code: "claim/seq-unresolved",
          path: `support.${si}.seq`,
          message: `seq ${support.seq} 不是 ${episode} 的会话事件 seq（共 ${seqText.size} 个事件）`,
        });
      } else {
        const want = normalizeText(support.quote);
        const have = seqText.get(support.seq) ?? "";
        if (!have.includes(want)) {
          counts["quote-unresolved"] += 1;
          clean = false;
          failures.push({
            line,
            id,
            code: "claim/quote-unresolved",
            path: `support.${si}.quote`,
            message: `引文不是 seq ${support.seq} 原文的逐字子串（归一化后）：${JSON.stringify(support.quote.slice(0, 60))}`,
          });
        }
      }
      if (support.edgeId && graph && !graph.edges?.[support.edgeId]) {
        counts["edge-unresolved"] += 1;
        clean = false;
        failures.push({
          line,
          id,
          code: "claim/edge-unresolved",
          path: `support.${si}.edgeId`,
          message: `support.edgeId=${support.edgeId} 不在 ${episode} 的棋谱边里`,
        });
      }
      if (support.nodeId && graph && !graph.nodes?.[support.nodeId]) {
        counts["node-unresolved"] += 1;
        clean = false;
        failures.push({
          line,
          id,
          code: "claim/node-unresolved",
          path: `support.${si}.nodeId`,
          message: `support.nodeId=${support.nodeId} 不在 ${episode} 的棋谱节点里`,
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

/** 读一局的 graph.json（读不到返回 null：那会落到 episode 级，不会抛）。 @param {string} dir */
function readGraph(dir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, "graph.json"), "utf8"));
  } catch {
    return null;
  }
}

/** @param {string} sid */
function normalizeSid(sid) {
  return String(sid).replace(/^session-/, "");
}

/**
 * `ep-<sid8>` → 唯一目录。0 个 = 未知，>1 = 歧义（都算失败，不猜）。
 * @param {string} episode
 * @param {{sid:string, dir:string}[]} index
 * @returns {{ok:true, dir:string, sid:string} | {ok:false, reason:string}}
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
  const dir = path.basename(hits[0].dir);
  return { ok: true, dir: hits[0].dir, sid: dir };
}