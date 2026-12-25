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
 *   saveModel   → 设置页「模型配置」：只改 model（follow 默认模型 / fixed provider+model），不存 endpoint/API key
 *   reset       → A1：只清 selection（保留 memoryAuto / recall / autoPolicy 等）；没有别的字段时删文件
 *   extract     → v1.7-b：「提取一次」→ extractOnce（async；route 需 await）；state 带 lastExtraction
 *   sessionStatus / memorySearch / memoryMark → 会话视图（conversation.view）用：按 sessionId 读该会话的状态报告；
 *                    服务端从会话日志 header.cwd 解析 workspace scope（不信任前端传入的 scope）
 */
import fs from "node:fs";

import { buildCatalog, effectiveSelection } from "@morning-start/dsh-context-forge-sdk/contract/catalog.mjs";
import { resolveSelection } from "@morning-start/dsh-context-forge-sdk/contract/selection.mjs";
import { validate } from "@morning-start/dsh-context-forge-sdk/contract/validate.mjs";
import { PROVIDER_KINDS } from "@morning-start/dsh-context-forge-sdk/contract/provider.mjs";
import {
  allEffectiveAlgorithmSettings,
  defaultAlgorithmSettings,
  normalizeAlgorithmSettings,
  sameAlgorithmSettings,
  validateAlgorithmSettings,
} from "./algorithm-settings.mjs";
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
import { lifecycleReport, initLifecycle, resetSessionRuntime } from "./lifecycle.mjs";
import { readModelConfig, validateModelConfig } from "./model-config.mjs";
import { createHostModelPort } from "./model-port.mjs";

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

function serviceOfCtx(ctx, key) {
  try {
    if (typeof ctx?.get === "function") {
      const value = ctx.get(key);
      if (value) return value;
    }
  } catch {
    /* fall through */
  }
  try {
    return ctx?.[key] ?? null;
  } catch {
    return null;
  }
}

/** 设置页用来展示“跟随哪个默认模型 / 可选 provider”；读不到就是空，不影响 state。 */
function modelInfoOf(ctx) {
  const info = { providers: [], default: null };
  try {
    const llm = serviceOfCtx(ctx, "llm");
    if (llm && typeof llm.listProviders === "function") {
      const providers = llm.listProviders();
      if (Array.isArray(providers)) info.providers = providers.map((p) => ({ id: String(p?.id ?? ""), name: String(p?.name ?? p?.id ?? "") })).filter((p) => p.id);
    }
  } catch {
    /* 没有 llm 服务也可正常显示设置页 */
  }
  try {
    const selector = serviceOfCtx(ctx, "agentDefaultModel");
    const cur = selector && typeof selector.currentSelection === "function" ? selector.currentSelection() : null;
    if (cur?.provider && cur?.model) info.default = { provider: String(cur.provider), model: String(cur.model) };
  } catch {
    /* ignore */
  }
  return info;
}

/** @param {{home:string, registry:any, ctx?:any}} deps */
export function stateResponse({ home, registry, ctx = null }) {
  const saved = readSavedSelection(home);
  const eff = effectiveSelection(registry, saved);
  return {
    ok: true,
    catalog: buildCatalog(registry, { selection: eff.selection }),
    selection: eff.selection,
    saved: eff.saved,
    selectionWarnings: Array.isArray(eff.warnings) ? eff.warnings : [],
    lastExtraction: readLastExtraction(home),
    // v1.8：自动记忆策略（默认 10 轮 / 100 步 / 5 次压缩；配置里 memoryAuto 可改）
    memoryAuto: readMemoryPolicy(home),
    // v1.9（A2）：自动压缩策略（含 modelAlgorithmsAllowed / timeoutMs / 压力阀）
    autoPolicy: readAutoPolicy(home),
    // v1.9（自包含）：读侧召回策略（默认开 / 300 tokens / 5 条）与最近一次召回
    recall: readRecallPolicy(home),
    lastRecall: readLastRecall(home),
    // 设置页「模型配置」：只存选择，不存 endpoint / API key
    model: readModelConfig(() => readConfigObject(home)),
    modelInfo: modelInfoOf(ctx),
    // v1.10：每算法可调参数的有效值（schema 默认值 ← 配置 algorithmSettings 里合法的值）
    algorithmSettings: allEffectiveAlgorithmSettings(home, registry),
  };
}

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 原子写配置（保留 version:1 与调用方给的全部顶层字段）。 */
function writeConfigObject(home, obj) {
  fs.mkdirSync(home, { recursive: true });
  const file = selectionPath(home);
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify({ ...obj, version: 1 }, null, 2)}\n`, "utf8");
  fs.renameSync(tmp, file);
  try {
    fs.rmSync(legacyConfigPath(home), { force: true });
  } catch { /* 旧文件删不掉不影响新配置 */ }
}

/**
 * @param {{action?:string, selection?:any}} input
 * @param {{home:string, registry:any, now?:number}} deps
 * @returns {{status:number, body:any}}
 */
export function handleApi(input, { home, registry, ctx = null, sessionCache = null }) {
  const action = String(input?.action ?? "state");

  if (action === "state") return { status: 200, body: stateResponse({ home, registry, ctx }) };

  if (action === "lifecycle") {
    // v1.9.8（设计 19）：只读生命周期快照 —— 与 /forge status 同一份报告（配置/主机前提/记忆库/可选本会话）。
    const sessionId = typeof input?.sessionId === "string" && input.sessionId !== "" ? input.sessionId : null;
    return { status: 200, body: lifecycleReport({ home, registry, ctx, sessionId }) };
  }

  if (action === "lifecycleInit") {
    // 生命周期写路径（/forge init 同一套实现）：幂等建目录/补 manifest；不写 claim、不改配置。
    try {
      return { status: 200, body: initLifecycle({ home, registry, ctx, now: Date.now() }) };
    } catch (error) {
      return { status: 500, body: { ok: false, error: { code: "lifecycle/init-failed", message: String(error?.message ?? error) } } };
    }
  }

  if (action === "lifecycleResetSession") {
    const sessionId = typeof input?.sessionId === "string" && input.sessionId !== "" ? input.sessionId : "";
    if (!sessionId) return { status: 400, body: { ok: false, error: { code: "lifecycle/session-required", message: "lifecycleResetSession 需要 sessionId" } } };
    try {
      const out = resetSessionRuntime({ home, sessionId, sessionCache, now: Date.now() });
      if (!out.ok) return { status: 500, body: { ok: false, error: { code: "lifecycle/reset-failed", message: out.error ?? "重置失败" }, moved: out.moved ?? [] } };
      return { status: 200, body: { ok: true, moved: out.moved, sessionReset: out.sessionReset } };
    } catch (error) {
      return { status: 500, body: { ok: false, error: { code: "lifecycle/reset-failed", message: String(error?.message ?? error) } } };
    }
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
    return { status: 200, body: { ...stateResponse({ home, registry, ctx }), saved: true } };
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
    return { status: 200, body: stateResponse({ home, registry, ctx }) };
  }

  if (action === "saveModel") {
    // 设置页「模型配置」：按压缩/记忆两个角色分别跟随默认或固定 provider/model；只改 model 字段，保留其它配置。
    // 只提交其中一个角色时，另一个角色保留当前值（兼容部分表单）。
    const prevForModel = readConfigObject(home) ?? {};
    const rawModel = input?.model;
    let candidate = rawModel;
    if (rawModel && typeof rawModel === "object" && ("compression" in rawModel || "memory" in rawModel)) {
      const current = readModelConfig(() => prevForModel);
      candidate = {
        ...current,
        ...(rawModel.compression !== undefined ? { compression: rawModel.compression } : {}),
        ...(rawModel.memory !== undefined ? { memory: rawModel.memory } : {}),
      };
    }
    const check = validateModelConfig(candidate);
    if (!check.ok) {
      const first = check.errors[0];
      return { status: 400, body: { ok: false, error: { code: first.code, path: first.path, message: first.message } } };
    }
    try {
      const prev = readConfigObject(home) ?? {};
      writeConfigObject(home, { ...prev, model: check.config });
    } catch (error) {
      return { status: 500, body: { ok: false, error: { code: "storage/write-failed", message: String(error?.message ?? error) } } };
    }
    return { status: 200, body: stateResponse({ home, registry, ctx }) };
  }

  if (action === "saveAlgorithmSettings") {
    // v1.10：只改某个算法自己的可调参数（algorithmSettings[kind][id]）。
    //   入参 { kind, id, settings }（settings 可只给部分字段，与当前有效值合并）；校验 schema 后原子写盘，保留其它顶层字段。
    const kind = typeof input?.kind === "string" ? input.kind.trim() : "";
    const id = typeof input?.id === "string" ? input.id.trim() : "";
    if (!PROVIDER_KINDS.includes(kind)) {
      return { status: 400, body: { ok: false, error: { code: "settings/invalid", path: "kind", message: `kind 必须是 ${PROVIDER_KINDS.join(" / ")}` } } };
    }
    let descriptor = null;
    try {
      descriptor = registry.get(kind, id);
    } catch {
      descriptor = null;
    }
    if (!descriptor) {
      return { status: 400, body: { ok: false, error: { code: "selection/unknown", path: "id", message: `没有 ${kind} 算法：${id}` } } };
    }
    const schema = Array.isArray(descriptor.settings) ? descriptor.settings : [];
    if (schema.length === 0) {
      return { status: 400, body: { ok: false, error: { code: "settings/invalid", path: "settings", message: `「${descriptor.title ?? id}」没有可调参数` } } };
    }
    const check = validateAlgorithmSettings(schema, input?.settings);
    if (!check.ok) {
      const first = check.errors[0];
      return { status: 400, body: { ok: false, error: { code: first.code, path: first.path, message: first.message } } };
    }
    const prev = readConfigObject(home);
    const prevObj = isPlainObject(prev) ? prev : {};
    const savedAll = isPlainObject(prevObj.algorithmSettings) ? prevObj.algorithmSettings : {};
    const savedKind = isPlainObject(savedAll[kind]) ? savedAll[kind] : {};
    const current = normalizeAlgorithmSettings(schema, savedKind[id]);
    const merged = normalizeAlgorithmSettings(schema, { ...current, ...input.settings });
    const defaults = defaultAlgorithmSettings(schema);
    const nextKind = { ...savedKind };
    // 全部回到默认值 → 不留条目（配置干净：只存「动过的算法」）。
    if (sameAlgorithmSettings(schema, merged, defaults)) delete nextKind[id];
    else nextKind[id] = merged;
    const nextAll = { ...savedAll };
    if (Object.keys(nextKind).length > 0) nextAll[kind] = nextKind;
    else delete nextAll[kind];
    const nextObj = { ...prevObj };
    if (Object.keys(nextAll).length > 0) nextObj.algorithmSettings = nextAll;
    else delete nextObj.algorithmSettings;
    try {
      writeConfigObject(home, nextObj);
    } catch (error) {
      return { status: 500, body: { ok: false, error: { code: "storage/write-failed", message: String(error?.message ?? error) } } };
    }
    return { status: 200, body: stateResponse({ home, registry, ctx }) };
  }

  if (action === "resetAlgorithmSettings") {
    // v1.10：清掉某个算法的参数（{kind,id}）、某类全部参数（{kind}）或全部（无参）→ 回到 schema 默认值。
    const kind = input?.kind;
    const id = input?.id;
    if ((kind !== undefined || id !== undefined) && !PROVIDER_KINDS.includes(kind)) {
      return { status: 400, body: { ok: false, error: { code: "settings/invalid", path: "kind", message: `kind 必须是 ${PROVIDER_KINDS.join(" / ")}` } } };
    }
    const prev = readConfigObject(home);
    const prevObj = isPlainObject(prev) ? prev : {};
    const savedAll = isPlainObject(prevObj.algorithmSettings) ? prevObj.algorithmSettings : null;
    if (!savedAll) return { status: 200, body: stateResponse({ home, registry, ctx }) };
    const nextAll = { ...savedAll };
    if (kind === undefined && id === undefined) {
      for (const k of Object.keys(nextAll)) delete nextAll[k];
    } else if (id === undefined) {
      delete nextAll[kind];
    } else {
      const nextKind = { ...(isPlainObject(nextAll[kind]) ? nextAll[kind] : {}) };
      delete nextKind[id];
      if (Object.keys(nextKind).length > 0) nextAll[kind] = nextKind;
      else delete nextAll[kind];
    }
    const nextObj = { ...prevObj };
    if (Object.keys(nextAll).length > 0) nextObj.algorithmSettings = nextAll;
    else delete nextObj.algorithmSettings;
    try {
      writeConfigObject(home, nextObj);
    } catch (error) {
      return { status: 500, body: { ok: false, error: { code: "storage/write-failed", message: String(error?.message ?? error) } } };
    }
    return { status: 200, body: stateResponse({ home, registry, ctx }) };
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
    // 提取也可能走模型（MEE）；没有 ctx（CLI/单测）时 model=null，模型算法会返回空数组。
    const model = ctx ? createHostModelPort({ ctx, readConfig: () => readConfigObject(home), role: "memory" }) : null;
    return extractOnce({
      home,
      sessionPrefix: input?.sessionPrefix ?? input?.session ?? "",
      scope: input?.scope,
      limit: Number.isInteger(input?.limit) ? input.limit : 12,
      providerId: typeof input?.provider === "string" && input.provider !== "" ? input.provider : null,
      registry,
      saveLast: true,
      model,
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
    return { status: 200, body: stateResponse({ home, registry, ctx }) };
  }

  return { status: 400, body: { ok: false, error: { code: "api/unknown-action", message: `unknown action: ${action}` } } };
}
