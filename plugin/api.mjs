/**
 * plugin/api.mjs —— 设置页的数据接口（与 HTTP 解耦的纯逻辑，可单测）。
 *
 * 配置文件：`<DSH_HOME>/context-forge.json`（旧名 compress-memory-container.json 一次性兼容读；save 成功后删旧文件）
 *   { "version": 1, "selection": { "compression": "<id>", "memory": "<id>" } }
 *
 * 动作：
 *   state       → { ok, catalog, selection, defaultSelection, saved, lastExtraction, memoryAuto, autoPolicy, recall, lastRecall }（读盘）
 *   save        → 先 validate("selection") + resolveSelection，再原子写盘；保留其它顶层字段；返回新 state
 *   savePolicy  → A2：只改运行策略（policy: { autoPolicy?, memoryAuto?, recall? } 的 patch）；合并默认后校验、原子写盘
 *   reset       → A1：只清 selection（保留 memoryAuto / recall / autoPolicy 等）；没有别的字段时删文件
 *   extract     → v1.7-b：「提取一次」→ extractOnce（async；route 需 await）；state 带 lastExtraction
 *   sessionStatus / memorySearch / memoryMark → 会话视图（conversation.view）用：按 sessionId 读该会话的状态报告；
 *                    服务端从会话日志 header.cwd 解析 workspace scope（不信任前端传入的 scope）
 */
import fs from "node:fs";

import { buildCatalog, effectiveSelection } from "@morning-start/dsh-context-forge-sdk/contract/catalog.mjs";
import { resolveSelection } from "@morning-start/dsh-context-forge-sdk/contract/selection.mjs";
import { validate } from "@morning-start/dsh-context-forge-sdk/contract/validate.mjs";
import { validateAutoPolicy } from "@morning-start/dsh-context-forge-sdk/contract/auto.mjs";
import { validateMemoryPolicy } from "@morning-start/dsh-context-forge-sdk/contract/memory-auto.mjs";
import { extractOnce, readLastExtraction } from "./extract-once.mjs";
import { readMemoryPolicy } from "./memory-auto.mjs";
import { readAutoPolicy } from "./auto-hook.mjs";
import { readRecallPolicy, readLastRecall, validateRecallPolicy } from "./recall-inject.mjs";
import { readSessionReportForId } from "./status.mjs";
import { resolveSessionScopeKey } from "./session-meta.mjs";
import { searchClaims, markClaimState } from "./memory-tools.mjs";
import { CONFIG_BASENAME as PATH_CONFIG_BASENAME, configPath, legacyConfigPath, readConfigObject } from "./paths.mjs";
import { lifecycleReport } from "./lifecycle.mjs";

export const CONFIG_BASENAME = PATH_CONFIG_BASENAME;

/** @param {string} home */
export function selectionPath(home) {
  return configPath(home);
}

/** @param {string} home @returns {any|null} */
export function readSavedSelection(home) {
  const obj = readConfigObject(home);
  return obj && obj.selection ? obj.selection : null;
}

/** @param {{home:string, registry:any}} deps */
export function stateResponse({ home, registry }) {
  const saved = readSavedSelection(home);
  const eff = effectiveSelection(registry, saved);
  return {
    ok: true,
    catalog: buildCatalog(registry, { selection: eff.selection }),
    selection: eff.selection,
    saved: eff.saved,
    lastExtraction: readLastExtraction(home),
    // v1.8：自动记忆策略（默认 10 轮 / 100 步 / 5 次压缩；配置里 memoryAuto 可改）
    memoryAuto: readMemoryPolicy(home),
    // v1.9（A2）：自动压缩策略（含 modelAlgorithmsAllowed / timeoutMs / 压力阀）
    autoPolicy: readAutoPolicy(home),
    // v1.9（自包含）：读侧召回策略（默认开 / 300 tokens / 5 条）与最近一次召回
    recall: readRecallPolicy(home),
    lastRecall: readLastRecall(home),
  };
}

/**
 * @param {{action?:string, selection?:any}} input
 * @param {{home:string, registry:any, now?:number}} deps
 * @returns {{status:number, body:any}}
 */
export function handleApi(input, { home, registry, ctx = null }) {
  const action = String(input?.action ?? "state");

  if (action === "state") return { status: 200, body: stateResponse({ home, registry }) };

  if (action === "lifecycle") {
    // v1.9.8（设计 19）：只读生命周期快照 —— 与 /forge status 同一份报告（配置/主机前提/记忆库/可选本会话）。
    const sessionId = typeof input?.sessionId === "string" && input.sessionId !== "" ? input.sessionId : null;
    return { status: 200, body: lifecycleReport({ home, registry, ctx, sessionId }) };
  }

  if (action === "save") {
    const selection = input?.selection;
    const check = validate("selection", selection);
    if (!check.ok) {
      const first = check.errors[0];
      return { status: 400, body: { ok: false, error: { code: first.code, message: first.message, path: first.path } } };
    }
    try {
      resolveSelection(selection, registry);
    } catch (error) {
      return { status: 400, body: { ok: false, error: { code: error?.code ?? "selection/unknown", message: String(error?.message ?? error) } } };
    }
    try {
      fs.mkdirSync(home, { recursive: true });
      const file = selectionPath(home);
      const tmp = `${file}.tmp-${process.pid}`;
      // v1.8：读旧配置、保留其它顶层字段（autoPolicy / memoryAuto …）—— 只换 selection 这一块
      // 改名：旧名文件也读（readConfigObject 回退）；写新文件成功后删掉旧文件（一次性迁移）
      let prev = readConfigObject(home) ?? {};
      const savedSelection = { compression: selection.compression, memory: selection.memory };
      if (typeof selection.extraction === "string" && selection.extraction !== "") savedSelection.extraction = selection.extraction;
      else if (selection.extraction === null || selection.extraction === "") savedSelection.extraction = null; // 显式「不提取（关闭）」
      fs.writeFileSync(tmp, `${JSON.stringify({ ...prev, version: 1, selection: savedSelection }, null, 2)}\n`, "utf8");
      fs.renameSync(tmp, file);
      try {
        fs.rmSync(legacyConfigPath(home), { force: true });
      } catch { /* 旧文件删不掉不影响新配置 */ }
    } catch (error) {
      return { status: 500, body: { ok: false, error: { code: "storage/write-failed", message: String(error?.message ?? error) } } };
    }
    return { status: 200, body: { ...stateResponse({ home, registry }), saved: true } };
  }

  if (action === "savePolicy") {
    // A2：只改运行策略（autoPolicy / memoryAuto / recall）；每次只合并 patch 里出现的字段。
    const patch = input?.policy;
    if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
      return { status: 400, body: { ok: false, error: { code: "policy/unknown", path: "policy", message: "policy 必须是对象" } } };
    }
    const allowed = ["autoPolicy", "memoryAuto", "recall"];
    for (const key of Object.keys(patch)) {
      if (!allowed.includes(key)) {
        return { status: 400, body: { ok: false, error: { code: "policy/unknown", path: key, message: `未知策略字段：${key}（只接受 ${allowed.join(" / ")}）` } } };
      }
      if (!patch[key] || typeof patch[key] !== "object" || Array.isArray(patch[key])) {
        return { status: 400, body: { ok: false, error: { code: "policy/unknown", path: key, message: `${key} 必须是对象` } } };
      }
    }
    const current = {
      autoPolicy: readAutoPolicy(home),
      memoryAuto: readMemoryPolicy(home),
      recall: readRecallPolicy(home),
    };
    const next = { ...current };
    if (patch.autoPolicy !== undefined) {
      const merged = { ...current.autoPolicy, ...patch.autoPolicy };
      const check = validateAutoPolicy(merged);
      if (!check.ok) {
        const first = check.errors[0];
        return { status: 400, body: { ok: false, error: { code: first.code, path: first.path, message: first.message } } };
      }
      next.autoPolicy = merged;
    }
    if (patch.memoryAuto !== undefined) {
      const merged = { ...current.memoryAuto, ...patch.memoryAuto };
      const check = validateMemoryPolicy(merged);
      if (!check.ok) {
        const first = check.errors[0];
        return { status: 400, body: { ok: false, error: { code: first.code, path: first.path, message: first.message } } };
      }
      next.memoryAuto = merged;
    }
    if (patch.recall !== undefined) {
      const merged = { ...current.recall, ...patch.recall };
      const check = validateRecallPolicy(merged);
      if (!check.ok) {
        const first = check.errors[0];
        return { status: 400, body: { ok: false, error: { code: first.code, path: first.path, message: first.message } } };
      }
      next.recall = merged;
    }
    try {
      fs.mkdirSync(home, { recursive: true });
      const file = selectionPath(home);
      const tmp = `${file}.tmp-${process.pid}`;
      const prev = readConfigObject(home) ?? {};
      fs.writeFileSync(tmp, `${JSON.stringify({ ...prev, version: 1, autoPolicy: next.autoPolicy, memoryAuto: next.memoryAuto, recall: next.recall }, null, 2)}\n`, "utf8");
      fs.renameSync(tmp, file);
      try { fs.rmSync(legacyConfigPath(home), { force: true }); } catch { /* 旧文件删不掉不影响新配置 */ }
    } catch (error) {
      return { status: 500, body: { ok: false, error: { code: "storage/write-failed", message: String(error?.message ?? error) } } };
    }
    return { status: 200, body: stateResponse({ home, registry }) };
  }

  if (action === "sessionStatus") {
    const sessionId = typeof input?.sessionId === "string" ? input.sessionId.trim() : "";
    if (!sessionId) {
      return { status: 400, body: { ok: false, error: { code: "session/not-found", message: "需要 sessionId" } } };
    }
    const report = readSessionReportForId({ home, sessionId, registry });
    const scopeKey = resolveSessionScopeKey(home, sessionId);
    return { status: 200, body: { ...report, scopeKey } };
  }

  if (action === "memorySearch") {
    const sessionId = typeof input?.sessionId === "string" ? input.sessionId.trim() : "";
    if (!sessionId) return { status: 400, body: { ok: false, error: { code: "session/not-found", message: "需要 sessionId" } } };
    const scopeKey = resolveSessionScopeKey(home, sessionId);
    if (!scopeKey) {
      return { status: 400, body: { ok: false, error: { code: "memory/no-scope", message: "无法确定该会话的工作区（会话日志缺 cwd）" } } };
    }
    const out = searchClaims({
      home,
      scopeKey,
      query: typeof input?.query === "string" ? input.query : "",
      limit: input?.limit,
      state: typeof input?.state === "string" && input.state !== "" ? input.state : null,
      kind: typeof input?.kind === "string" && input.kind !== "" ? input.kind : null,
    });
    return { status: out.ok ? 200 : 400, body: out };
  }

  if (action === "memoryMark") {
    const sessionId = typeof input?.sessionId === "string" ? input.sessionId.trim() : "";
    if (!sessionId) return { status: 400, body: { ok: false, error: { code: "session/not-found", message: "需要 sessionId" } } };
    const scopeKey = resolveSessionScopeKey(home, sessionId);
    if (!scopeKey) {
      return { status: 400, body: { ok: false, error: { code: "memory/no-scope", message: "无法确定该会话的工作区（会话日志缺 cwd）" } } };
    }
    // async（与 extract 一样返回 Promise；route 会 await）
    return markClaimState({
      home,
      scopeKey,
      id: input?.id,
      state: input?.state,
      reason: typeof input?.reason === "string" ? input.reason : null,
      now: Date.now(),
    }).then((out) => ({ status: out.ok ? 200 : 400, body: out }));
  }

  if (action === "extract") {
    // async（其他 action 仍是同步返回）；route 会 await。
    return extractOnce({
      home,
      sessionPrefix: input?.sessionPrefix ?? input?.session ?? "",
      scope: input?.scope,
      limit: Number.isInteger(input?.limit) ? input.limit : 12,
      providerId: typeof input?.provider === "string" && input.provider !== "" ? input.provider : null,
      registry,
      saveLast: true,
    }).then((res) => ({
      status: res.ok ? 200 : 400,
      body: { ok: res.ok, extraction: res, ...(res.error ? { error: { code: "extract/failed", message: res.error } } : {}) },
    }));
  }

  if (action === "reset") {
    // A1：只清 selection；memoryAuto / recall / autoPolicy 等用户配置必须原样保留。
    try {
      const prev = readConfigObject(home);
      if (prev && typeof prev === "object" && !Array.isArray(prev)) {
        const { selection: _dropped, ...rest } = prev;
        if (Object.keys(rest).some((k) => k !== "version")) {
          fs.mkdirSync(home, { recursive: true });
          const file = selectionPath(home);
          const tmp = `${file}.tmp-${process.pid}`;
          fs.writeFileSync(tmp, `${JSON.stringify({ ...rest, version: 1 }, null, 2)}\n`, "utf8");
          fs.renameSync(tmp, file);
        } else {
          fs.rmSync(selectionPath(home), { force: true });
        }
      } else {
        fs.rmSync(selectionPath(home), { force: true });
      }
      fs.rmSync(legacyConfigPath(home), { force: true });
    } catch {
      /* 删不掉就当没有保存过：下面读回默认 */
    }
    return { status: 200, body: stateResponse({ home, registry }) };
  }

  return { status: 400, body: { ok: false, error: { code: "api/unknown-action", message: `unknown action: ${action}` } } };
}
