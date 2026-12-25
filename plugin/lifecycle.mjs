/**
 * plugin/lifecycle.mjs —— v1.9.8：显式生命周期（初始化 / 状态 / 校验 / 重置会话状态）。
 *
 * 参考 dsh-context-enhance 的 `/enhance init` 五层模型（docs/design/19）。本插件没有外部工具要装、没有项目产物要建、
 * 没有 MCP 实例；这里只覆盖**我们能对上的**四件事：
 *   L1 配置/意图（context-forge.json）   —— 校验（无效只报不改；读路径本来就回默认）
 *   L2 主机前提（只读探测）              —— tokenMeter / ctx.on / ctx.tools（要拿得到 ctx 才报）
 *   L3 数据（<home>/memory-context）      —— init：ensureDirs + 缺 manifest 时补一份；verify 只读
 *   L4 会话状态（context-forge/*\/<sid>.json）—— 只读快照；reset-session 备份后移走
 *
 * 不变量（设计 19 §2.4）：init/status/verify 只读或幂等，不消耗 autoRuns、不前移 lastSeq、不写 claim；
 * reset-session 只动本会话 3 个状态文件（先改名为 .bak-<ts>），不删 claim store、不改配置。
 * 本模块不 import DSH 运行时（ctx 只是可选参数，用 duck-typing 读）。
 */
import fs from "node:fs";
import path from "node:path";

import { workspaceScopeKey, isScopeVisible } from "@morning-start/dsh-context-forge-sdk/contract/scope.mjs";
import { effectiveSelection } from "@morning-start/dsh-context-forge-sdk/contract/catalog.mjs";
import { validateAutoPolicy, DEFAULT_AUTO_POLICY } from "@morning-start/dsh-context-forge-sdk/contract/auto.mjs";
import { validateMemoryPolicy, DEFAULT_MEMORY_POLICY } from "@morning-start/dsh-context-forge-sdk/contract/memory-auto.mjs";

import { readConfigObject, configPath, legacyConfigPath, legacyStatePath } from "./paths.mjs";
import { readAutoPolicy } from "./auto-hook.mjs";
import { readMemoryPolicy, loadMemoryAutoState, memoryAutoStatePath } from "./memory-auto.mjs";
import { readRecallPolicy, validateRecallPolicy, DEFAULT_RECALL_POLICY, loadRecallState, recallStatePath } from "./recall-inject.mjs";
import { loadAutoState, autoStatePath } from "./auto-state.mjs";
import { readSessionReportForId } from "./status.mjs";
import { resolveSessionScopeKey, safeSessionName } from "./session-meta.mjs";
import { memoryStoreRoot } from "./memory-store.mjs";
import { createClaimStore, readClaimsFromStore } from "./claim-store.mjs";

export const LIFECYCLE_VERSION = 1;

// 会话状态的通用生命周期（状态文件清单 / 备份式重置 / 过期清理）已下沉到 SDK flows；这里只转发，旧导出面不变。
import { STATE_KINDS, sessionStateFiles, resetSessionState, pruneSessionStates } from "@morning-start/dsh-context-forge-sdk/flows/lifecycle.mjs";
export { STATE_KINDS, sessionStateFiles, resetSessionState, pruneSessionStates };

/** 与每条链路读配置时同一套「合并默认后校验」；返回不合法的错误列表（不抛）。 */
function policyProblems(raw, defaults, validate, field) {
  if (raw === undefined || raw === null) return [];
  if (typeof raw !== "object" || Array.isArray(raw)) {
    return [{ code: "config/policy-invalid", path: field, message: `${field} 不是对象 —— 当前按默认策略运行` }];
  }
  const merged = { ...defaults, ...raw };
  const v = validate(merged);
  if (v?.ok === true) return [];
  return (v?.errors ?? []).map((e) => ({
    code: "config/policy-invalid",
    path: `${field}.${e.path ?? ""}`.replace(/\.$/, ""),
    message: e.message ?? "策略字段不合法",
  }));
}

/**
 * 读配置（+ 原始值校验）—— 只读。返回实际生效的配置与发现的问题。
 * @param {{home:string, registry:any}} input
 */
export function readLifecycleConfig({ home, registry } = {}) {
  const cfgPathNew = configPath(home);
  const configFileExists = fs.existsSync(cfgPathNew) || fs.existsSync(legacyConfigPath(home));
  const cfg = readConfigObject(home);
  const problems = [];
  if (configFileExists && cfg === null) {
    problems.push({ code: "config/unreadable", path: "context-forge.json", message: "配置文件无法解析 —— 当前按默认值运行" });
  }
  const savedSelection = cfg && typeof cfg === "object" && cfg.selection ? cfg.selection : null;
  const eff = effectiveSelection(registry, savedSelection);
  if (savedSelection && eff.saved !== true) {
    problems.push({ code: "config/selection-invalid", path: "selection", message: "已保存的算法选择无效（算法不存在或字段缺失）—— 当前按默认选择运行" });
  }
  problems.push(...policyProblems(cfg?.autoPolicy, DEFAULT_AUTO_POLICY, validateAutoPolicy, "autoPolicy"));
  problems.push(...policyProblems(cfg?.memoryAuto, DEFAULT_MEMORY_POLICY, validateMemoryPolicy, "memoryAuto"));
  problems.push(...policyProblems(cfg?.recall, DEFAULT_RECALL_POLICY, validateRecallPolicy, "recall"));
  return {
    configFile: { exists: configFileExists, path: configFileExists ? cfgPathNew : null },
    selection: eff.selection,
    savedSelectionValid: savedSelection ? eff.saved === true : null,
    autoPolicy: readAutoPolicy(home),
    memoryAuto: readMemoryPolicy(home),
    recall: readRecallPolicy(home),
    problems,
  };
}

/** 某一类算法 id 是否在 registry 里（select 能拿到）。 */
function algorithmAvailable(registry, kind, id) {
  if (typeof id !== "string" || id === "") return false;
  try {
    registry.select(kind, id);
    return true;
  } catch {
    return false;
  }
}

/**
 * L2 主机前提（只读，不抛）。ctx 为空（比如从纯 API 调用）→ 三项都是 null（未知，不是"坏"）。
 * @param {any} ctx
 */
export function probeHost(ctx = null) {
  if (ctx === null || ctx === undefined) return { tokenMeter: null, hooks: null, tools: null };
  let tokenMeter = false;
  let hooks = false;
  let tools = false;
  try {
    const meter = typeof ctx.get === "function" ? ctx.get("tokenMeter") : ctx.tokenMeter;
    tokenMeter = typeof meter?.contextPressure === "function";
  } catch {
    tokenMeter = false;
  }
  // 注意：cordis 的 ctx 对未注入的服务属性会抛 "cannot get property ... without inject" —— 每项单独 try。
  try { hooks = typeof ctx.on === "function"; } catch { hooks = false; }
  try { tools = typeof ctx?.tools?.register === "function"; } catch { tools = false; }
  return { tokenMeter, hooks, tools };
}

/**
 * L3：store 健康快照（只读）。目录不存在 → exists:false、verify.ok:false（code store/missing）。
 * @param {{home:string, scopeKey?:string|null}} input
 */
export function probeStore({ home, scopeKey = null } = {}) {
  const root = memoryStoreRoot(home);
  let exists = false;
  try { exists = fs.statSync(root).isDirectory(); } catch { exists = false; }
  if (!exists) {
    return {
      root, exists: false,
      verify: { ok: false, errors: [{ code: "store/missing", message: `记忆库目录不存在：${root}` }], files: 0, claims: 0 },
      total: 0, broken: 0, byState: {}, visible: null,
    };
  }
  let verify;
  try {
    verify = createClaimStore({ root, user: "owner" }).verify();
  } catch (error) {
    verify = { ok: false, errors: [{ code: "store/verify-threw", message: String(error?.message ?? error) }], files: 0, claims: 0 };
  }
  const loaded = readClaimsFromStore(root);
  const byState = {};
  for (const c of loaded.claims) {
    const key = typeof c?.state === "string" && c.state !== "" ? c.state : "observed";
    byState[key] = (byState[key] ?? 0) + 1;
  }
  const visible = typeof scopeKey === "string" && scopeKey !== ""
    ? loaded.claims.filter((c) => isScopeVisible(c?.scopeKey, scopeKey)).length
    : null;
  return {
    root, exists: true,
    verify: { ok: verify?.ok === true, errors: Array.isArray(verify?.errors) ? verify.errors : [], files: Number(verify?.files ?? 0), claims: Number(verify?.claims ?? 0) },
    total: loaded.total, broken: loaded.broken, byState, visible,
  };
}

/**
 * 汇总报告（只读；/forge status / verify、API action:"lifecycle" 共用）。
 * @param {{home:string, registry:any, ctx?:any, session?:any, sessionId?:string|null, now?:number}} input
 */
export function lifecycleReport({ home, registry, ctx = null, session = null, sessionId = null, now = Date.now() } = {}) {
  const config = readLifecycleConfig({ home, registry });
  const host = probeHost(ctx);
  let cwd = "";
  try { cwd = String(session?.header?.cwd ?? session?.cwd ?? ""); } catch { cwd = ""; }
  const sid = sessionId ?? (typeof session?.id === "string" ? session.id : null);
  let scopeKey = cwd !== "" ? workspaceScopeKey(cwd) || null : null;
  if (!scopeKey && sid) {
    try { scopeKey = resolveSessionScopeKey(home, sid) ?? null; } catch { scopeKey = null; }
  }
  const store = probeStore({ home, scopeKey });
  const selection = config.selection;
  const features = {
    compression: {
      enabled: config.autoPolicy.enabled === true,
      algorithm: selection.compression ?? null,
      algorithmAvailable: algorithmAvailable(registry, "compression", selection.compression),
    },
    recall: {
      enabled: config.recall.enabled === true,
      algorithm: selection.memory ?? null,
      algorithmAvailable: algorithmAvailable(registry, "memory", selection.memory),
    },
    extraction: {
      enabled: config.memoryAuto.enabled === true && typeof selection.extraction === "string" && selection.extraction !== "",
      provider: typeof selection.extraction === "string" ? selection.extraction : null,
      providerAvailable: algorithmAvailable(registry, "extraction", selection.extraction),
    },
  };
  let sessionReport = null;
  if (sid) {
    try { sessionReport = readSessionReportForId({ home, sessionId: sid, registry }); } catch { sessionReport = null; }
  }
  return {
    ok: true,
    version: LIFECYCLE_VERSION,
    at: now,
    sessionId: sid,
    scope: { cwd: cwd === "" ? null : cwd, scopeKey },
    host,
    config,
    features,
    store,
    session: sessionReport,
  };
}

/**
 * `/forge init`：确保数据目录/store 存在（幂等）+ 报告。
 * 只写目录与「缺失的 manifest」；不写 claim、不改配置、不跑提取/压缩。
 * @param {{home:string, registry:any, ctx?:any, session?:any, sessionId?:string|null, now?:number}} input
 */
export function initLifecycle(input = {}) {
  const { home, now = Date.now() } = input;
  const changed = { stateDirsCreated: [], storeRootCreated: false, manifestCreated: false };
  for (const kind of ["auto", "recall", "memory-auto"]) {
    const dir = path.join(home, "context-forge", kind);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
      changed.stateDirsCreated.push(dir);
    }
  }
  const root = memoryStoreRoot(home);
  changed.storeRootCreated = !fs.existsSync(root);
  const manifestPath = path.join(root, "manifest.json");
  changed.manifestCreated = !fs.existsSync(manifestPath);
  const store = createClaimStore({ root, user: "owner" });
  store.ensureDirs();
  if (changed.manifestCreated) store.writeManifest(now);
  return { ok: true, changed, report: lifecycleReport({ ...input, now }) };
}

/** 把报告里的本会话状态压成一句话（格式化用；只读）。 */
export function sessionGlance(report) {
  const s = report?.session;
  if (!s) return null;
  const c = s.compression ?? {};
  const counters = c.counters ?? {};
  const last = c.lastDecision;
  const r = s.recall ?? {};
  const e = s.extraction ?? {};
  return {
    compression: {
      hasState: c.stateFileFound === true,
      lastReason: last?.reason ?? null,
      autoRuns: counters.autoRuns ?? 0,
      stepsSinceLast: counters.stepsSinceLast ?? 0,
      consecutiveNoBenefit: counters.consecutiveNoBenefit ?? 0,
      droppedTokens: c.lastOutcome?.droppedTokens ?? null,
      benefit: c.lastOutcome?.benefit ?? null,
    },
    recall: { hasState: r.stateFileFound === true, injected: r.injected ?? 0, last: r.last ?? null },
    extraction: {
      hasState: e.stateFileFound === true,
      lastDecision: e.lastDecision?.reason ?? null,
      lastResult: e.lastResult ?? null,
      sinceLast: e.sinceLast ?? null,
      lastSeq: e.lastSeq ?? null,
    },
  };
}

/**
 * 重置本会话运行状态：先备份并移走 3 个状态文件；若该会话已有 SessionContext，再调 session.reset()
 * （释放对象 provider 会话 / 清 cap: 命名空间状态）。命令面与 HTTP API 共用这一套语义。
 * @param {{home:string, sessionId:string, session?:any, sessionCache?:any, now?:number}} input
 */
export function resetSessionRuntime({ home, sessionId, session = null, sessionCache = null, now = Date.now() } = {}) {
  if (typeof sessionId !== "string" || sessionId === "") return { ok: false, error: "sessionId 必填" };
  const reset = resetSessionState({ home, sessionId, now });
  if (!reset.ok) return { ok: false, error: reset.error ?? "状态文件重置失败", moved: [] };
  let ctxSession = null;
  try {
    if (sessionCache && typeof sessionCache.peek === "function") {
      ctxSession = sessionCache.peek({ sessionId, ...(session ? { session } : {}) });
    }
  } catch {
    ctxSession = null;
  }
  let sessionReset = null;
  if (ctxSession && typeof ctxSession.reset === "function") {
    try {
      sessionReset = ctxSession.reset();
    } catch (error) {
      sessionReset = { error: String(error?.message ?? error) };
    }
  }
  const sessionResetOk = Array.isArray(sessionReset);
  if (sessionReset && !sessionResetOk) {
    return {
      ok: false,
      error: `状态文件已处理，但会话上下文重置失败：${sessionReset.error ?? "unknown"}`,
      moved: reset.moved,
      sessionReset: null,
    };
  }
  return { ok: true, moved: reset.moved, sessionReset: sessionResetOk ? sessionReset : null };
}

/**
 * `agent/created` 监听（v1.9.9，设计 19 阶段 2）。
 *
 * 2026-12-24 对 DSH 0.3.0-rc.4 的 asar 扫描：`SessionStartSource` 类型里声明了 `startup | resume | clear | compact`，
 * 但实际只有 dsh-agent-loop 发 `startup`（新建）/`resume`（恢复）；`clear` / `compact` 目前没有生产者。
 * 所以这里：
 *   · `clear`   → 若会话被清空（同 id、新历史）→ 复位本会话 3 个状态文件（先备份，同 /forge reset-session）。
 *                 当前宿主不会发 → 前向兼容分支，有单测。
 *   · `compact` / `startup` / `resume` → 什么都不做：compact 是往日志**追加**（seq 单调，游标/计数仍有效 —— 迁移的长会话里
 *     compact-checkpoint 的 replace 事件就是这样，covers 修复也依赖这一点）；状态本来就是每次懒读文件，无需 hydrate。
 * 绝不抛。
 * @param {{home:string, now?:()=>number}} deps
 */
export function createAgentCreatedHandler({ home, now = () => Date.now() } = {}) {
  return function onAgentCreated(payload) {
    try {
      const agent = payload?.agent ?? null;
      const sid = String(agent?.id ?? agent?.session?.id ?? "");
      if (sid === "") return { handled: false };
      const source = typeof payload?.source === "string" ? payload.source : "";
      if (source === "clear") {
        return { handled: true, source, reset: resetSessionState({ home, sessionId: sid, now: now() }) };
      }
      return { handled: true, source, reset: null };
    } catch {
      return { handled: false };
    }
  };
}

export default {
  LIFECYCLE_VERSION, readLifecycleConfig, probeHost, probeStore, lifecycleReport, initLifecycle,
  sessionStateFiles, resetSessionState, sessionGlance, resetSessionRuntime, STATE_KINDS, pruneSessionStates, createAgentCreatedHandler,
};
