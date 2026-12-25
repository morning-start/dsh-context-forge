/**
 * plugin/context-restore.mjs —— 原文回溯（restore）：按 (episode, seq) 把被压缩掉的原始事件取回来。
 *
 * 压缩是可逆的：digest 里的每一项都带 (episode, seq)，原始会话日志仍在 <DSH_HOME>/sessions 下。
 * 这个模块只读日志、不调模型、不写盘：给定 episode（ep-<sid8>）与 seq，找到对应会话日志，
 * 返回该事件的归一化原文（tool/result 会带上同一次调用的 arguments，与 verifyDigest 的原文口径一致）。
 *
 * 工具：context_restore（注册在 host 工具面），供模型在需要原文时取回被压缩的内容。
 */
import os from "node:os";
import path from "node:path";

import { readSessionLog, eventTextsBySeq, eventText, normalizeText } from "@morning-start/dsh-context-forge-sdk/contract/session-log.mjs";
import { findSessionsByPrefix } from "./extract-once.mjs";

const EPISODE_RE = /^ep-([0-9a-z]{1,8})$/;

function clipChars(text, max) {
  const chars = [...String(text ?? "")];
  return chars.length <= max ? String(text ?? "") : chars.slice(0, Math.max(1, max)).join("");
}

/**
 * @param {{home?:string|null, episode?:string, seq?:number, maxChars?:number, now?:number}} input
 */
export function restoreEvent({ home = null, episode, seq, maxChars = 2000 } = {}) {
  const dshHome = path.resolve(home || process.env.DSH_HOME || path.join(os.homedir(), ".dsh"));
  const ep = typeof episode === "string" ? episode.trim() : "";
  const m = EPISODE_RE.exec(ep);
  if (!m) return { ok: false, error: { code: "restore/episode", message: "episode 必须是 ep-<sid8>（例：ep-02cd0466）" } };
  const n = Number(seq);
  if (!Number.isInteger(n) || n < 0) return { ok: false, error: { code: "restore/seq", message: "seq 必须是非负整数" } };
  const suffix = m[1];
  const found = findSessionsByPrefix(dshHome, suffix);
  if (!found.ok) return { ok: false, error: { code: "restore/sessions", message: found.error } };
  const exact = found.hits.filter((h) => h.sid.replace(/^session-/, "").startsWith(suffix));
  const hits = exact.length > 0 ? exact : found.hits;
  if (hits.length === 0) return { ok: false, error: { code: "restore/no-session", message: `没有匹配 ${ep} 的会话日志` } };
  if (hits.length > 1) {
    return {
      ok: false,
      error: {
        code: "restore/ambiguous-session",
        message: `${ep} 命中 ${hits.length} 个会话（${hits.slice(0, 3).map((h) => h.sid).join(", ")}），无法唯一确定原文`,
      },
    };
  }
  const hit = hits[0];
  const log = readSessionLog(hit.logFile);
  if (!log) return { ok: false, error: { code: "restore/log-missing", message: `日志读不出：${hit.logFile}` } };
  const event = log.events.find((ev) => ev && ev.seq === n);
  if (!event) return { ok: false, error: { code: "restore/not-found", message: `会话 ${hit.sid} 里没有 seq ${n}` } };
  const bySeq = eventTextsBySeq(log.events);
  const full = bySeq.get(n) ?? normalizeText(eventText(event));
  const max = Number.isInteger(maxChars) && maxChars > 0 ? Math.min(maxChars, 20000) : 2000;
  const text = clipChars(full, max);
  return {
    ok: true,
    episode: ep,
    seq: n,
    sessionId: hit.sid,
    scope: hit.scope ?? null,
    type: event.type ?? null,
    time: event.time ?? null,
    text,
    truncated: text.length < full.length,
    charCount: full.length,
    rawEvent: event,
  };
}

/** host 工具 `context_restore`。 */
export function createRestoreTool({ home = null } = {}) {
  const resolvedHome = home || process.env.DSH_HOME || path.join(os.homedir(), ".dsh");
  return {
    name: "context_restore",
    description: "按 (episode, seq) 把被压缩掉的原始会话事件取回来（只读日志，不调模型）。digest/记忆里的每条引用都带 episode 与 seq，可用来核对原话。",
    parameters: {
      type: "object",
      properties: {
        episode: { type: "string", description: "episode id（ep-<sid8>，来自 digest 的 episode 或记忆的 cite.episode）" },
        seq: { type: "integer", description: "事件 seq（来自 digest item 的 seq 或记忆的 cite.seq）" },
        maxChars: { type: "integer", description: "最多返回多少字符（默认 2000，最大 20000）" },
      },
      required: ["episode", "seq"],
      additionalProperties: false,
    },
    output: {
      schema: { type: "object" },
      render(_args, value) {
        if (!value || value.ok !== true) return [{ type: "text", text: JSON.stringify(value) }];
        const head = `[context_restore] ${value.episode} seq ${value.seq} · ${value.type ?? "event"}${value.truncated ? " · truncated" : ""}\n`;
        return [{ type: "text", text: `${head}${value.text}` }];
      },
    },
    isConcurrencySafe: () => true,
    async execute(args) {
      try {
        const out = restoreEvent({
          home: resolvedHome,
          episode: args?.episode,
          seq: args?.seq,
          maxChars: args?.maxChars,
        });
        if (!out.ok) return out;
        // rawEvent 对模型没有用，返回前去掉，避免把整条原始记录塞进上下文。
        const { rawEvent: _raw, ...clean } = out;
        return clean;
      } catch (error) {
        return { ok: false, error: { code: "restore/failed", message: String(error?.message ?? error) } };
      }
    },
  };
}

export default { restoreEvent, createRestoreTool };
