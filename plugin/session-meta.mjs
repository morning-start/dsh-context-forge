/**
 * plugin/session-meta.mjs —— 会话 → 工作区 scope 的解析（只读）。
 *
 * 给会话视图 / 记忆管理 API 用：前端只传 sessionId，服务端自己从会话日志的 header.cwd 推
 * `w:<规范化 cwd>`（与自动写入 / 召回同一规则，`workspaceScopeKey`）；不信任前端传来的 scope。
 * 优先读每会话状态里已有的 scopeKey（recall.last / memory-auto.lastResult，零成本），没有再读会话日志**头部**
 * （只解到 session 行，不把整局事件全解出来）。
 */
import fs from "node:fs";
import zlib from "node:zlib";

import { workspaceScopeKey } from "@morning-start/dsh-context-forge-sdk/contract/scope.mjs";
import { scanFrames } from "@morning-start/dsh-context-forge-sdk/contract/session-log.mjs";
import { readStateText } from "./paths.mjs";
import { findSessionsByPrefix } from "./extract-once.mjs";

function safeSessionName(sessionId) {
  return String(sessionId ?? "unknown").replace(/[^0-9a-zA-Z._-]/g, "_").slice(0, 120) || "unknown";
}

/** 只解出日志第一行 `type:"session"` 的头部（按帧读，找到就停）。 @param {string} file */
export function readSessionHeader(file) {
  let buf;
  try {
    buf = fs.readFileSync(file);
  } catch {
    return null;
  }
  let ranges;
  try {
    ranges = scanFrames(buf);
  } catch {
    return null;
  }
  for (const { start, end } of ranges.frames ?? []) {
    let text;
    try {
      text = zlib.zstdDecompressSync(buf.subarray(start, end)).toString("utf8");
    } catch {
      return null;
    }
    for (const line of text.split(/\r?\n/)) {
      if (line.trim() === "") continue;
      let obj;
      try {
        obj = JSON.parse(line);
      } catch {
        continue;
      }
      if (obj && obj.type === "session") return obj;
    }
  }
  return null;
}

function scopeFromStateFiles(home, sessionId) {
  const stem = safeSessionName(sessionId);
  for (const kind of ["recall", "memory-auto"]) {
    const raw = readStateText(home, kind, `${stem}.json`);
    if (raw === null) continue;
    try {
      const obj = JSON.parse(raw);
      const key = kind === "recall" ? obj?.last?.scopeKey : obj?.lastResult?.scopeKey;
      if (typeof key === "string" && key.startsWith("w:")) return key;
    } catch {
      /* 坏状态文件当没有 */
    }
  }
  return null;
}

/**
 * 会话 → workspace scopeKey（`w:<cwd>`）；拿不到 → null。
 * @param {string} home
 * @param {string} sessionId
 */
export function resolveSessionScopeKey(home, sessionId) {
  const sid = String(sessionId ?? "").trim();
  if (!sid) return null;
  const fromState = scopeFromStateFiles(home, sid);
  if (fromState) return fromState;
  try {
    const found = findSessionsByPrefix(home, sid);
    if (!found.ok) return null;
    const hit = found.hits.find((h) => h.sid === sid) ?? (found.hits.length === 1 ? found.hits[0] : null);
    if (!hit) return null;
    const header = readSessionHeader(hit.logFile);
    return workspaceScopeKey(header?.cwd) || null;
  } catch {
    return null;
  }
}

export { safeSessionName };
export default { readSessionHeader, resolveSessionScopeKey, safeSessionName };
