/**
 * plugin/recall-inject.mjs —— 读侧接线（v1.9，设计 12）：`agent/pre-step` 里用**选中的记忆算法**（LCR / RPR）从
 * `<DSH_HOME>/memory-context` 召回 claims，把命中作为一条带出处的 user 消息追加进本步的 `decision.messages`。
 *
 * 为什么要有它：v1.8 之前/之时，设置页的「记忆算法 · 读取（召回）」只被 CLI `algo:recall` 与测试用到；
 * 真实会话里没有任何召回注入 —— 写进去的 claim 永远不会回到模型眼前。本模块把这个「记忆」选择接到真实会话：
 *   · 触发：`agent/pre-step`，`next()` 返回 `kind:"enter"` 之后；
 *   · 查询：本步新认领消息里**最后一条真人** user 消息（跳过 digest / runtime-context 等插件消息）；
 *   · 算法：`registry.select("memory", selection.memory)` 的 `run({claims, query, scopeKey, budgetTokens, limit, now})`；
 *   · 作用域：`workspaceScopeKey(session.header.cwd)`；算法内部用 `isScopeVisible`（同 scope / `u:` 全局 / `w:` 祖先）；
 *     拿不到 cwd → 不召回（绝不无 scope 过滤到处乱捞）；
 *   · 预算：每次最多 `recall.budgetTokens`（默认 300）tokens、`recall.limit`（默认 5）条；
 *   · 去重：每会话已注入过的 claimId 记在 `<home>/context-forge/recall/<sid>.json`，`recall.perClaimOnce:false` 可关；
 *   · 任何异常/没命中/没库 → 原样返回 decision（召回失败不许弄坏会话）；
 *   · 可观测：`<home>/context-forge/recall-last.json` 记最近一次召回的 query/算法/scope/命中/耗时/跳过原因。
 *
 * 消息形状与 digest 消息同构（role:"user" + content:[{type:"text",text}] + source:{kind, form:"recall", ...}）：
 * 宿主把 decision.messages 逐条 append 成 user/message；`source.kind` 是 `dsh-context-forge`、`source.form` 是 `recall`，
 * 所以 UCE 提取（只认真人消息）不会把召回消息当成用户约束再提取一遍。
 */
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

import { readConfigObject, readStateText, statePath } from "./paths.mjs";
import { memoryStoreRoot } from "./memory-store.mjs";
import { readClaimsFromStore } from "./claim-store.mjs";
import { baseDirFromScope } from "./claim-validity.mjs";
import { workspaceScopeKey } from "@morning-start/dsh-context-forge-sdk/contract/scope.mjs";
import { DIGEST_SOURCE_KIND } from "@morning-start/dsh-context-forge-sdk/contract/digest-message.mjs";
import { readSelection } from "./auto-hook.mjs";
import { effectiveSettingsFor } from "./algorithm-settings.mjs";
import { runRecall } from "@morning-start/dsh-context-forge-sdk/engine/recall.mjs";
import { createSessionCache, createSessionRuntime } from "@morning-start/dsh-context-forge-sdk/flows/session.mjs";

// 召回策略的封闭形状/归一化/校验在 SDK 契约层（contract/recall.mjs）；这里只转发，旧导入面不变。
import { DEFAULT_RECALL_POLICY, normalizeRecallPolicy, validateRecallPolicy } from "@morning-start/dsh-context-forge-sdk/contract/recall.mjs";
export { DEFAULT_RECALL_POLICY, normalizeRecallPolicy, validateRecallPolicy };

/** 读 `recall` 策略（`<home>/context-forge.json` 的 `recall` 字段；缺/坏 → 默认）。 @param {string} home */
export function readRecallPolicy(home) {
  const cfg = readConfigObject(home);
  return normalizeRecallPolicy(cfg?.recall);
}

/** 会话召回状态文件：`<home>/context-forge/recall/<safe sid>.json`。 */
export function recallStatePath(home, sessionId) {
  const safe = String(sessionId ?? "unknown").replace(/[^0-9a-zA-Z._-]/g, "_").slice(0, 120) || "unknown";
  return statePath(home, "recall", `${safe}.json`);
}

export function recallLastPath(home) {
  return statePath(home, "recall-last.json");
}

/** 每会话召回状态版本（v1.9.9）：旧文件没有 version 的按 1 读；别的版本不认识 → 当空状态（重新开始）。 */
export const RECALL_STATE_VERSION = 1;

/** @returns {{version:number, injected:string[], lastAt:number|null, last:any|null}} */
export function loadRecallState(home, sessionId) {
  const raw = readStateText(home, "recall", `${String(sessionId ?? "unknown").replace(/[^0-9a-zA-Z._-]/g, "_").slice(0, 120) || "unknown"}.json`);
  if (raw === null) return { version: RECALL_STATE_VERSION, injected: [], lastAt: null, last: null };
  try {
    const s = JSON.parse(raw);
    if (s?.version !== undefined && s.version !== RECALL_STATE_VERSION) return { version: RECALL_STATE_VERSION, injected: [], lastAt: null, last: null };
    return {
      version: RECALL_STATE_VERSION,
      injected: Array.isArray(s?.injected) ? [...new Set(s.injected.filter((x) => typeof x === "string" && x !== ""))] : [],
      lastAt: Number.isFinite(s?.lastAt) ? s.lastAt : null,
      // A3：本会话最近一次召回的决策/结果（诊断用；不是全局 last-writer-wins 的 recall-last.json）
      last: s?.last && typeof s.last === "object" && !Array.isArray(s.last) ? s.last : null,
    };
  } catch {
    return { version: RECALL_STATE_VERSION, injected: [], lastAt: null, last: null };
  }
}

export function saveRecallState(home, sessionId, state) {
  try {
    const file = recallStatePath(home, sessionId);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}`;
    const payload = { version: RECALL_STATE_VERSION, injected: [...new Set(state.injected ?? [])], lastAt: state.lastAt ?? null };
    if (state.last && typeof state.last === "object") payload.last = state.last;
    fs.writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
    fs.renameSync(tmp, file);
    return true;
  } catch {
    return false;
  }
}

/** 读 `recall-last.json`（API/设置页展示用）；没有/坏 → null。 @param {string} home */
export function readLastRecall(home) {
  try {
    const raw = readStateText(home, "recall-last.json");
    if (raw === null) return null;
    const obj = JSON.parse(raw);
    return obj && typeof obj === "object" ? obj : null;
  } catch {
    return null;
  }
}

function writeLastRecall(home, obj) {
  try {
    const file = recallLastPath(home);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(obj, null, 2)}\n`, "utf8");
  } catch {
    /* 观测文件写不了不影响召回 */
  }
}

/**
 * 把一次召回结果记进全局 `recall-last.json` 与每会话 `recall/<sid>.json` 的 `last`。
 * 供统一的 pre-step 适配器使用；旧的 recall-inject 适配器仍保留自己的等价逻辑以保证兼容。
 * @param {{home:string, sessionId?:string|null, outcome:any, query:string, scopeKey?:string|null,
 *          policy?:any, elapsedMs?:number, at?:number}} input
 */
export function recordRecallOutcome({ home, sessionId = null, outcome, query, scopeKey = null, policy = null, elapsedMs = 0, at = Date.now() }) {
  const hits = Array.isArray(outcome?.hits) ? outcome.hits : [];
  const last = {
    ok: outcome?.ok === true && hits.length > 0,
    skipped: outcome?.skipped ?? null,
    error: outcome?.error ?? null,
    algorithm: outcome?.algorithm ?? null,
    algorithmVersion: outcome?.algorithmVersion ?? null,
    query,
    scopeKey: scopeKey ?? null,
    sessionId: sessionId || null,
    totalClaims: outcome?.totalClaims ?? null,
    candidates: outcome?.candidates ?? null,
    hits: hits.length,
    claimIds: hits.map((h) => String(h.claimId ?? "")),
    tokensEstimate: Number.isFinite(outcome?.result?.tokensEstimate) ? outcome.result.tokensEstimate : 0,
    budgetTokens: policy?.budgetTokens ?? null,
    elapsedMs: Math.max(0, Number.isFinite(elapsedMs) ? elapsedMs : 0),
    at,
  };
  writeLastRecall(home, last);
  if (sessionId) {
    const state = loadRecallState(home, sessionId);
    saveRecallState(home, sessionId, { injected: state.injected, lastAt: at, last });
  }
  return last;
}

/** 一条消息的纯文本（content 是字符串或 `[{type:'text', text}]`）。 */
function messageTextOf(message) {
  if (!message) return "";
  const content = message.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => (typeof part === "string" ? part : part && part.type === "text" && typeof part.text === "string" ? part.text : ""))
    .join("\n")
    .trim();
}

/**
 * 本步新认领消息里**最后一条真人 user 消息**的文本；跳过 digest / recall / runtime-context 等插件消息。
 * 真人消息的 `source.kind` 是 `user` 或缺省（与 UCE 提取器同口径）。
 * @param {any} messages
 */
export function lastUserQuery(messages) {
  if (!Array.isArray(messages)) return "";
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (!m || m.role !== "user") continue;
    const kind = m.source?.kind;
    if (kind !== undefined && kind !== null && kind !== "user") continue;
    const text = messageTextOf(m);
    if (text !== "") return text;
  }
  return "";
}

/**
 * 跑一次召回（纯编排；不碰 decision/状态文件）。
 * @param {{home:string, registry:any, query:string, scopeKey:string|null|undefined, now?:number, injectedIds?:string[], readClaims?:Function, policy?:any}} input
 * @returns {Promise<{ok:boolean, skipped?:string, error?:string, algorithm?:string, selection?:any, hits?:any[], result?:any, totalClaims?:number, candidates?:number, errors?:any[], elapsedMs?:number}>}
 */
export async function recallOnce({ home, registry, query, scopeKey, now = Date.now(), injectedIds = [], readClaims = null, policy = null } = {}) {
  const started = now;
  const pol = policy ?? readRecallPolicy(home);
  if (!pol.enabled) return { ok: false, skipped: "disabled" };
  if (!query || String(query).trim() === "") return { ok: false, skipped: "no-query" };
  const sel = (() => {
    try {
      return readSelection(home, registry) ?? null;
    } catch {
      return null;
    }
  })();
  const memoryId = sel?.memory;
  if (!memoryId) return { ok: false, skipped: "no-memory-algorithm" };
  let provider;
  try {
    provider = registry.select("memory", memoryId);
  } catch (error) {
    return { ok: false, skipped: "unknown-memory-algorithm", error: String(error?.message ?? error) };
  }
  if (!provider || typeof provider.run !== "function") return { ok: false, skipped: "no-memory-runner" };
  const scope = typeof scopeKey === "string" && scopeKey !== "" ? scopeKey : null;
  if (!scope) return { ok: false, skipped: "no-scope", selection: sel };
  const loader = typeof readClaims === "function" ? readClaims : readClaimsFromStore;
  let loaded;
  try {
    loaded = loader(memoryStoreRoot(home));
  } catch (error) {
    return { ok: false, skipped: "store-error", error: String(error?.message ?? error), selection: sel };
  }
  if (!loaded || loaded.ok !== true) return { ok: false, skipped: "no-store", error: loaded?.error, selection: sel };
  if (!Array.isArray(loaded.claims) || loaded.claims.length === 0) return { ok: false, skipped: "empty-store", selection: sel, totalClaims: 0 };
  // 核心召回编排（适用条件过滤 → 已注入去重 → provider.run → validateRecall）在 SDK engine/recall.mjs；
  // 这里只负责宿主侧的选择/策略/读库/参数读取。
  // v1.10：这个记忆算法自己的可调参数（配置 algorithmSettings.memory[id]，schema 默认值兜底）。
  const settings = effectiveSettingsFor(home, "memory", provider);
  const outcome = await runRecall({
    provider,
    claims: loaded.claims,
    totalClaims: loaded.total,
    query: String(query),
    scopeKey: scope,
    budgetTokens: pol.budgetTokens,
    limit: pol.limit,
    perClaimOnce: Boolean(pol.perClaimOnce),
    injectedIds,
    settings,
    now,
    baseDir: baseDirFromScope(scope),
  });
  return {
    ...outcome,
    ...(outcome.ok ? { algorithm: String(outcome.algorithm ?? memoryId) } : {}),
    selection: sel,
    elapsedMs: Math.max(0, now - started),
  };
}

/** 召回消息正文：首行说明 + 每条命中一行（`- [kind] text — (episode seq N)`，与算法 renderHit 同形）。 */
export function renderRecallText(result, { scopeKey = null } = {}) {
  const hits = Array.isArray(result?.hits) ? result.hits : [];
  const lines = [];
  lines.push(`[context-forge · 长期记忆召回 · ${result.algorithm ?? "memory"}${result.version ? ` v${result.version}` : ""} · scope=${scopeKey ?? "(未过滤)"}]`);
  lines.push("下面是从以前会话里记下的长期记忆（每条带出处，仅作参考；与当前用户消息冲突时以当前消息为准）：");
  for (const hit of hits) lines.push(`- [${hit.kind}] ${hit.text} — (${hit.cite.episode} seq ${hit.cite.seq})`);
  return lines.join("\n");
}

/** 造一条召回消息（与 digest 消息同构的 user 消息）。 */
export function buildRecallMessage(result, { scopeKey = null, id = undefined } = {}) {
  const text = renderRecallText(result, { scopeKey });
  const hits = Array.isArray(result?.hits) ? result.hits : [];
  return {
    role: "user",
    id: typeof id === "string" && id !== "" ? id : randomUUID(),
    content: [{ type: "text", text }],
    source: {
      kind: DIGEST_SOURCE_KIND,
      form: "recall",
      algorithm: result.algorithm ?? null,
      algorithmVersion: result.version ?? null,
      scopeKey: scopeKey ?? null,
      claimIds: hits.map((h) => String(h.claimId ?? "")),
      tokensEstimate: Number.isFinite(result?.tokensEstimate) ? result.tokensEstimate : null,
    },
  };
}

/** 与 longmemory `insertAfterClaimed` 同语义：插在 decision.messages 里最后一条本步认领消息之后。 */
export function insertAfterClaimed(messages, claimed, message) {
  if (!Array.isArray(messages)) return null;
  const claimedSet = new Set(Array.isArray(claimed) ? claimed.filter((m) => m && typeof m === "object") : []);
  let lastClaimed = -1;
  for (let i = 0; i < messages.length; i += 1) if (claimedSet.has(messages[i])) lastClaimed = i;
  const list = messages.slice();
  list.splice(Math.max(lastClaimed, 0) + 1, 0, message);
  return list;
}

/** 把流程的 state 端口映射回宿主既有召回状态文件：key `recall:<sid>` → recall/<sid>.json。 */
function createRecallStatePort(home) {
  const idOf = (key) => (typeof key === "string" && key.startsWith("recall:") ? key.slice("recall:".length) : null);
  return {
    load(key) {
      const sid = idOf(key);
      if (sid === null) return null;
      try {
        return loadRecallState(home, sid);
      } catch {
        return null;
      }
    },
    save(key, value) {
      const sid = idOf(key);
      if (sid === null) return false;
      return saveRecallState(home, sid, value);
    },
    remove(key) {
      const sid = idOf(key);
      if (sid === null) return false;
      try {
        fs.rmSync(recallStatePath(home, sid), { force: true });
        return true;
      } catch {
        return false;
      }
    },
  };
}

/**
 * 造 `agent/pre-step` 处理器（挂在 memory 自动触发那组钩子旁边；与其它 pre-step 监听共存）。
 * @param {{home:string, registry:any, now?:()=>number, readClaims?:Function|null}} deps
 * @returns {(payload:any, next:()=>Promise<any>)=>Promise<any>}
 */
export function createRecallInjector({ home, registry, now = () => Date.now(), readClaims = null, sessionCache = null } = {}) {
  // 召回领域服务（SDK openSession(...).memory.recall）：选算法 / 读库 / 已注入去重 / 校验都在 SDK；
  // 本适配器只做：从 DSH payload 取 query 与 cwd scope、拼 recall 消息插进 decision.messages、写诊断文件与状态。
  const ownsCache = !(sessionCache && typeof sessionCache.get === "function");
  const runtime = ownsCache
    ? createSessionRuntime({
        registry,
        config: () => readConfigObject(home) ?? {},
        ports: {
          clock: { now },
          state: createRecallStatePort(home),
          store: {
            read: () => (typeof readClaims === "function" ? readClaims(memoryStoreRoot(home)) : readClaimsFromStore(memoryStoreRoot(home))),
          },
        },
      })
    : null;
  const sessions = ownsCache ? createSessionCache(runtime) : sessionCache;
  const sessionFor = (sid, session, scopeKey) => sessions.get({ sessionId: sid, session, scopeKey });

  function sessionOf(payload) {
    const agent = payload?.agent ?? null;
    const session = agent?.session ?? null;
    const sid = String(agent?.id ?? session?.id ?? "");
    return { session, sid };
  }

  async function onPreStep(payload, next) {
    const decision = await next();
    try {
      if (!decision || decision.kind !== "enter") return decision;
      const policy = readRecallPolicy(home);
      if (!policy.enabled) return decision;
      const claimed = Array.isArray(payload?.messages) ? payload.messages : null;
      const query = lastUserQuery(claimed);
      if (query === "") return decision;
      const { session, sid } = sessionOf(payload);
      const scopeKey = workspaceScopeKey(session?.header?.cwd ?? session?.cwd);
      const started = now();
      const state = loadRecallState(home, sid);
      if (!scopeKey) {
        const skippedLast = { ok: false, skipped: "no-scope", query, sessionId: sid || null, at: started };
        writeLastRecall(home, skippedLast);
        if (sid) saveRecallState(home, sid, { injected: state.injected, lastAt: state.lastAt, last: skippedLast });
        return decision;
      }
      let ctxSession = null;
      let outcome;
      if (sid) {
        ctxSession = sessionFor(sid, session, scopeKey);
        outcome = await ctxSession.memory.recall({ query, scopeKey, policy });
      } else {
        outcome = await recallOnce({ home, registry, query, scopeKey, now: now(), injectedIds: state.injected, readClaims, policy });
      }
      const hits = Array.isArray(outcome.hits) ? outcome.hits : [];
      const last = {
        ok: outcome.ok === true && hits.length > 0,
        skipped: outcome.skipped ?? null,
        error: outcome.error ?? null,
        algorithm: outcome.algorithm ?? null,
        algorithmVersion: outcome.algorithmVersion ?? null,
        query,
        scopeKey,
        sessionId: sid || null,
        totalClaims: outcome.totalClaims ?? null,
        candidates: outcome.candidates ?? null,
        hits: hits.length,
        claimIds: hits.map((h) => String(h.claimId ?? "")),
        tokensEstimate: Number.isFinite(outcome.result?.tokensEstimate) ? outcome.result.tokensEstimate : 0,
        budgetTokens: policy.budgetTokens,
        elapsedMs: Math.max(0, now() - started),
        at: now(),
      };
      writeLastRecall(home, last);
      const after = sid ? loadRecallState(home, sid) : state;
      if (sid) saveRecallState(home, sid, { injected: after.injected, lastAt: now(), last });
      if (!outcome.ok || hits.length === 0) return decision;
      // 注入消息统一走记忆能力契约的 Injection（对象形态 provider 可自带 inject；简单形态用 SDK 默认渲染）；
      // 万一 provider 没给出可用消息，仍回退到本适配器的 buildRecallMessage（兼容兜底）。
      let message = null;
      if (ctxSession) {
        try {
          const injected = await ctxSession.memory.inject(outcome, { query, scopeKey });
          const first = Array.isArray(injected?.injections) ? injected.injections[0] : null;
          if (injected?.ok && first?.message) message = first.message;
        } catch {
          /* fallback below */
        }
      }
      if (!message) message = buildRecallMessage(outcome.result, { scopeKey });
      const messages = insertAfterClaimed(decision.messages, claimed, message);
      if (!messages) return decision;
      return { ...decision, messages };
    } catch {
      /* 召回永远不许弄坏会话：任何异常都原样返回 next() 的 decision */
      return decision;
    }
  }

  /** 插件卸载 / 测试清理：释放各会话的 SessionContext（对象形态 provider 的 dispose 会被调用）。 */
  onPreStep.dispose = () => {
    if (ownsCache) sessions.dispose();
    return true;
  };
  return onPreStep;
}

export default { createRecallInjector, recallOnce, readRecallPolicy, readLastRecall, recordRecallOutcome, renderRecallText, buildRecallMessage, lastUserQuery };
