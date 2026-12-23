/**
 * plugin/auto-state.mjs —— D-102：自动压缩的每会话状态（sidecar），重启不丢。
 *
 * 文件：<DSH_HOME>/context-forge/auto/<safe(sessionId)>.json（改名前的 compress-memory-container/auto/… 只读回退）
 * 形状：{ version:1, sessionId, autoRuns, stepsSinceLast, tokensGrownSinceLast, consecutiveNoBenefit,
 *         baselinePromptTokens, windowTokens, lastRunAt, lastOutcome, lastDigestHash }
 *
 * 为什么不放内存：重启归零会绕过 maxPerSession 与"旧基线"增长闸（多压）。
 * 为什么不进会话日志：DSH 对未知事件类型 fail-closed（compact 的测绘记录过）；sidecar 是插件自己的账。
 *
 * 写盘 tmp+rename；读不到/坏文件 → 当全新状态（corrupt 只由调用方记 warn），不抛。
 */
import fs from "node:fs";
import path from "node:path";

import { readStateText, statePath } from "./paths.mjs";

export const AUTO_STATE_VERSION = 1;
/** @param {string} home */
export function autoStateDir(home) {
  return statePath(home, "auto");
}

/** @param {string} sessionId */
export function safeSessionId(sessionId) {
  return String(sessionId ?? "session").replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 120) || "session";
}

/** @param {string} home @param {string} sessionId */
export function autoStatePath(home, sessionId) {
  return path.join(autoStateDir(home), `${safeSessionId(sessionId)}.json`);
}

/** @param {string} sessionId */
export function initialState(sessionId) {
  return {
    version: AUTO_STATE_VERSION,
    sessionId: String(sessionId ?? ""),
    autoRuns: 0,
    stepsSinceLast: 0,
    tokensGrownSinceLast: 0,
    consecutiveNoBenefit: 0,
    baselinePromptTokens: null,
    windowTokens: null,
    lastRunAt: null,
    lastOutcome: null,
    lastDigestHash: null,
  };
}

/**
 * @param {string} home @param {string} sessionId
 * @returns {any} 读不到或坏掉 → initialState（缺字段补默认）
 */
export function loadAutoState(home, sessionId) {
  const base = initialState(sessionId);
  const raw = readStateText(home, "auto", `${safeSessionId(sessionId)}.json`);
  if (raw === null) return base;
  try {
    const obj = JSON.parse(raw);
    if (!obj || typeof obj !== "object" || obj.version !== AUTO_STATE_VERSION || obj.sessionId !== String(sessionId ?? "")) return base;
    return { ...base, ...obj };
  } catch {
    return base;
  }
}

/**
 * @param {string} home @param {string} sessionId @param {any} state
 */
export function saveAutoState(home, sessionId, state) {
  const dir = autoStateDir(home);
  fs.mkdirSync(dir, { recursive: true });
  const file = autoStatePath(home, sessionId);
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, "utf8");
  fs.renameSync(tmp, file);
  return file;
}

/** 每经过一个 pre-step 步数 +1（不改其它字段）。 @param {any} state */
export function tickStep(state) {
  return { ...state, stepsSinceLast: (Number(state?.stepsSinceLast) || 0) + 1 };
}

/**
 * 观测到本步 promptTokens 后更新"自上次压缩以来新增"与窗口。
 * @param {any} state @param {number} promptTokens @param {number|null} [windowTokens]
 */
export function observeUsage(state, promptTokens, windowTokens = null) {
  const base = Number(state?.baselinePromptTokens);
  const grown = state?.baselinePromptTokens === null || state?.baselinePromptTokens === undefined ? 0 : Math.max(0, Number(promptTokens) - base);
  return { ...state, tokensGrownSinceLast: grown, ...(windowTokens !== null && windowTokens !== undefined ? { windowTokens } : {}) };
}

/**
 * 记一次自动压缩：autoRuns+1、步数/增长清零、baseline 更新为本步 promptTokens、无收益连击更新。
 * @param {any} state
 * @param {{benefit:boolean, promptTokens?:number|null, now?:number, digestHash?:string|null, outcome?:any}} run
 */
export function applyRunOutcome(state, run = {}) {
  const benefit = run.benefit === true;
  return {
    ...state,
    autoRuns: (Number(state?.autoRuns) || 0) + 1,
    stepsSinceLast: 0,
    tokensGrownSinceLast: 0,
    consecutiveNoBenefit: benefit ? 0 : (Number(state?.consecutiveNoBenefit) || 0) + 1,
    baselinePromptTokens: run.promptTokens !== undefined && run.promptTokens !== null ? Number(run.promptTokens) : state?.baselinePromptTokens ?? null,
    lastRunAt: run.now ?? Date.now(),
    lastOutcome: run.outcome ?? { benefit },
    lastDigestHash: run.digestHash ?? null,
  };
}

/**
 * 清理超过 maxAgeDays（按 mtime）的状态文件；返回删掉的数量。不抛。
 * @param {string} home @param {{now?:number, maxAgeDays?:number}} [opts]
 */
export function pruneAutoStates(home, { now = Date.now(), maxAgeDays = 14 } = {}) {
  const dir = autoStateDir(home);
  let removed = 0;
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return 0;
  }
  const cutoff = now - maxAgeDays * 24 * 60 * 60 * 1000;
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const file = path.join(dir, name);
    try {
      const st = fs.statSync(file);
      if (st.mtimeMs < cutoff) {
        fs.rmSync(file, { force: true });
        removed += 1;
      }
    } catch {
      /* 单个文件失败不影响其它 */
    }
  }
  return removed;
}
