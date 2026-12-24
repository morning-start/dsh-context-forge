/**
 * flows/lifecycle.mjs —— 会话状态生命周期的通用流程（SDK 独立半，不 import DSH / Cordis）：
 *
 *   · STATE_KINDS = ["auto", "recall", "memory-auto"]（三类每会话状态）
 *   · sessionStateFiles(home, sessionId) —— 本会话三类状态文件（新路径 + 旧名目录里可能存在的同名文件）
 *   · resetSessionState({home, sessionId, now}) —— 改名备份（.bak-<now>），不动 claim store / 配置 / 其它会话
 *   · pruneSessionStates({home, now, maxAgeDays}) —— 删超过 maxAgeDays 没更新的 `*.json`（不碰 .bak / claims）
 *
 * 这些是纯 Node 文件操作，宿主适配层（plugin/lifecycle.mjs）保留 probeHost / probeStore / `/forge` 命令壳；
 * 第三方用 SDK 独立管理自己的会话状态时可以直接用同一套流程。
 */
import fs from "node:fs";
import path from "node:path";

import { statePath, legacyStatePath } from "../infra/paths.mjs";
import { autoStatePath } from "../infra/auto-state.mjs";

/** 每会话状态的三类目录名（auto / recall / memory-auto）。 */
export const STATE_KINDS = Object.freeze(["auto", "recall", "memory-auto"]);

function safeSessionName(sessionId) {
  return String(sessionId ?? "unknown").replace(/[^0-9a-zA-Z._-]/g, "_").slice(0, 120) || "unknown";
}

/** 本会话的 3 个新建状态文件 + 旧名目录里可能存在的同名文件（读路径会在新文件缺失时回退旧名）。 */
export function sessionStateFiles(home, sessionId) {
  const sid = String(sessionId ?? "");
  const stem = safeSessionName(sid);
  return [
    { kind: "auto", file: autoStatePath(home, sid) },
    { kind: "recall", file: statePath(home, "recall", `${stem}.json`) },
    { kind: "memory-auto", file: statePath(home, "memory-auto", `${stem}.json`) },
    { kind: "auto", file: path.join(legacyStatePath(home, "auto"), `${stem}.json`) },
    { kind: "recall", file: path.join(legacyStatePath(home, "recall"), `${stem}.json`) },
    { kind: "memory-auto", file: path.join(legacyStatePath(home, "memory-auto"), `${stem}.json`) },
  ];
}

/**
 * 把本会话 3 个状态文件改名备份（`.bak-<now>`），不动 claim store / 配置 / 其它会话。
 * @param {{home:string, sessionId:string, now?:number}} input
 */
export function resetSessionState({ home, sessionId, now = Date.now() } = {}) {
  const sid = String(sessionId ?? "");
  if (sid === "") return { ok: false, error: "缺少 sessionId" };
  const moved = [];
  const missing = [];
  for (const { kind, file } of sessionStateFiles(home, sid)) {
    if (!fs.existsSync(file)) { missing.push({ kind, file }); continue; }
    const backup = `${file}.bak-${now}`;
    try {
      fs.renameSync(file, backup);
      moved.push({ kind, from: file, backup });
    } catch (error) {
      return { ok: false, error: `重命名失败：${file}：${String(error?.message ?? error)}`, moved, missing };
    }
  }
  return { ok: true, sessionId: sid, moved, missing };
}

/**
 * 删掉超过 `maxAgeDays`（按文件 mtime）没更新过的会话状态文件（`<kind>/*.json`）。
 * 不碰 `.bak-*` 备份、不碰 claims / store / 配置；只清运行状态。
 * @param {{home:string, now?:number, maxAgeDays?:number}} input
 * @returns {{ok:boolean, count:number, removed:Record<string, string[]>, cutoff:number|null, maxAgeDays:number, error?:string}}
 */
export function pruneSessionStates({ home, now = Date.now(), maxAgeDays = 14 } = {}) {
  const days = Number(maxAgeDays);
  if (!Number.isFinite(days) || days <= 0) return { ok: false, count: 0, removed: {}, cutoff: null, maxAgeDays: days, error: "maxAgeDays 必须 > 0" };
  const cutoff = now - days * 24 * 60 * 60 * 1000;
  const removed = {};
  let count = 0;
  for (const kind of STATE_KINDS) {
    const dir = path.join(home, "context-forge", kind);
    let names = [];
    try { names = fs.readdirSync(dir); } catch { continue; }
    for (const name of names) {
      if (!name.endsWith(".json")) continue; // .bak-<ts> / .tmp-* 不碰
      const file = path.join(dir, name);
      try {
        const st = fs.statSync(file);
        if (st.mtimeMs < cutoff) {
          fs.rmSync(file, { force: true });
          (removed[kind] ??= []).push(name);
          count += 1;
        }
      } catch { /* 单个文件失败不影响其它 */ }
    }
  }
  return { ok: true, count, removed, cutoff, maxAgeDays: days };
}

export default { STATE_KINDS, sessionStateFiles, resetSessionState, pruneSessionStates };
