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

/** 本会话的 3 个新建状态文件 + 旧名目录里可能存在的同名文件（读路径会在新文件缺失时回退旧名）。 */
export function sessionStateFiles(home, sessionId) {
  const sid = String(sessionId ?? "");
  const stem = safeSessionName(sid);
  return [
    { kind: "auto", file: autoStatePath(home, sid) },
    { kind: "recall", file: recallStatePath(home, sid) },
    { kind: "memory-auto", file: memoryAutoStatePath(home, sid) },
    { kind: "auto", file: path.join(legacyStatePath(home, "auto"), `${stem}.json`) },
    { kind: "recall", file: path.join(legacyStatePath(home, "recall"), `${stem}.json`) },
    { kind: "memory-auto", file: path.join(legacyStatePath(home, "memory-auto"), `${stem}.json`) },
  ];
}

/**
 * `/forge reset-session`：把本会话 3 个状态文件改名备份（`.bak-<now>`），不动 claim store / 配置 / 其它会话。
 * 用途：解除 suspended-no-benefit、max-runs-reached、想重新来一遍召回 —— 现在只能手删状态文件。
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

export default {
  LIFECYCLE_VERSION, readLifecycleConfig, probeHost, probeStore, lifecycleReport, initLifecycle,
  sessionStateFiles, resetSessionState, sessionGlance,
};
