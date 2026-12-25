/**
 * flows/create-engine.mjs —— 上下文增强的基础流程门面（SDK 独立半，不 import DSH / Cordis）。
 *
 * 目标 B：不装 `@morning-start/dsh-context-forge` 宿主也能用。开发者只给一个 registry（自己的算法，
 * 或第三方插件导出的 providers）+ 可选的 config / 端口，就能跑：
 *
 *   const engine = createContextForgeEngine({ registry, ports: { clock, logger, state, store } });
 *   await engine.beforeModelStep({ sessionId, session, events, usage });   // 自动压缩一步（含状态记账）
 *   await engine.compressNow({ sessionId, session, events, windowTokens }); // 手动压缩一次（不看阈值）
 *   await engine.recall({ sessionId, query, scopeKey, claims });            // 召回一次（含已注入去重）
 *   await engine.extract({ sessionId, events, scopeKey });                  // 提取一次（可选写库）
 *   engine.resetSession({ sessionId });                                     // 清会话状态
 *
 * 目标 A：官方宿主 `plugin/auto-hook`、`plugin/memory-auto`、`plugin/recall-inject` 是这层门面的适配器
 * （读 DSH 的 payload / ctx / 配置文件，然后调这些流程），第三方接入走 `authoring.mjs` + `service.mjs`。
 *
 * 端口（HostPorts，见 ports/index.mjs）：
 *   clock { now() }；logger；state（StatePort，默认内存）；store（ClaimStorePort，可选）；
 *   registry 提供 select(kind, id)；session 由调用方直接传；读事件/图/落盘通过参数或默认实现。
 *
 * 状态键（StatePort 里的 key，宿主适配器可映射回自己的文件布局）：
 *   `auto:<sessionId>`   —— 自动压缩每会话状态（infra/auto-state 的同形对象）
 *   `recall:<sessionId>` —— 召回已注入 claimId 列表
 *   `memory:<sessionId>` —— 自动记忆计数/游标
 */
import {
  DEFAULT_AUTO_POLICY,
  validateAutoPolicy,
  shouldAutoCompress,
  recordAutoRun,
} from "../contract/auto.mjs";
import { effectiveSelection } from "../contract/catalog.mjs";
import { normalizeAlgorithmSettings } from "../contract/algorithm-settings.mjs";
import { DEFAULT_RECALL_POLICY, normalizeRecallPolicy } from "../contract/recall.mjs";
import { attemptCompression as attemptCompressionEngine } from "../engine/compress.mjs";
import { planSurfaceReplacement } from "../engine/surface-range.mjs";
import { runExtraction, episodeIdForSession } from "../engine/extract.mjs";
import { runRecall } from "../engine/recall.mjs";
import { initialState as initialAutoState, tickStep, observeUsage, applyRunOutcome } from "../infra/auto-state.mjs";
import { stampClaimProvenance } from "../infra/claim-provenance.mjs";
import { createHostPorts, modelPortFor } from "../ports/index.mjs";

const AUTO_PREFIX = "auto:";
const RECALL_PREFIX = "recall:";
const MEMORY_PREFIX = "memory:";
const NO_OUTCOME_REASONS = new Set(["plan-unavailable", "no-scoped-events", "no-events", "duplicate-digest", "cannot-apply"]);

/** 配置里的 autoPolicy（partial 与默认合并后校验；缺/坏 → 默认开启）。 @param {any} raw */
export function resolveAutoPolicy(raw) {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const merged = { ...DEFAULT_AUTO_POLICY, ...raw };
    if (validateAutoPolicy(merged).ok) return merged;
  }
  return DEFAULT_AUTO_POLICY;
}

/** 配置里的 recall 策略（归一化）。 @param {any} raw */
export function resolveRecallPolicy(raw) {
  return normalizeRecallPolicy(raw);
}

function eventsOfSession(session) {
  try {
    if (typeof session?.snapshotEvents === "function") {
      const ev = session.snapshotEvents();
      if (Array.isArray(ev)) return ev;
    }
  } catch {
    /* ignore */
  }
  return [];
}

const EMPTY_RECALL_STATE = Object.freeze({ version: 1, injected: [], lastAt: null, last: null });

function normalizeRecallState(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...EMPTY_RECALL_STATE, injected: [] };
  if (raw.version !== undefined && raw.version !== 1) return { ...EMPTY_RECALL_STATE, injected: [] };
  return {
    version: 1,
    injected: Array.isArray(raw.injected) ? [...new Set(raw.injected.filter((x) => typeof x === "string" && x !== ""))] : [],
    lastAt: Number.isFinite(raw.lastAt) ? raw.lastAt : null,
    last: raw.last && typeof raw.last === "object" && !Array.isArray(raw.last) ? raw.last : null,
  };
}

/**
 * @param {{registry?:any, config?:any, ports?:any, selection?:any, readGraph?:(sessionId:string)=>any,
 *          readEvents?:(session:any)=>any[], planReplacement?:Function, applyReplacement?:Function}} [input]
 */
export function createContextForgeEngine({
  registry = null,
  config = null,
  ports = null,
  selection = null,
  readGraph = null,
  readEvents = null,
  planReplacement = planSurfaceReplacement,
  applyReplacement = undefined,
} = {}) {
  const p = createHostPorts(ports ?? {});
  const clock = p.clock;
  const logger = p.logger;
  const state = p.state;
  const now = () => clock.now();
  /** config 可以是对象，也可以是每次调用时读配置的 `() => object`（宿主热更新配置时用）。 */
  const cfgNow = () => {
    const value = typeof config === "function" ? config() : config;
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  };

  const effectiveFor = (cfg, override) => {
    const raw = override ?? selection ?? cfg.selection ?? null;
    return effectiveSelection(registry, raw).selection;
  };

  const settingsFor = (cfg, kind, descriptor) => {
    const schema = Array.isArray(descriptor?.settings) ? descriptor.settings : [];
    if (schema.length === 0) return {};
    const saved = cfg.algorithmSettings?.[kind]?.[descriptor.id];
    return normalizeAlgorithmSettings(schema, saved);
  };

  const eventsFor = (session) => (typeof readEvents === "function" ? readEvents(session) : eventsOfSession(session));

  const loadAuto = (sid) => {
    const raw = state.load(`${AUTO_PREFIX}${sid}`);
    return raw && typeof raw === "object" && !Array.isArray(raw) ? { ...initialAutoState(sid), ...raw } : initialAutoState(sid);
  };
  const saveState = (key, value) => {
    try {
      state.save(key, value);
      return true;
    } catch (error) {
      logger.warn(`state save failed (${key})`, { error: String(error?.message ?? error) });
      return false;
    }
  };
  const remember = (autoState, reason, extra = {}) => ({ ...autoState, lastDecision: { at: now(), reason, ...extra } });

  const selectCompression = (sel) => {
    if (!registry || typeof registry.select !== "function") throw new Error("engine 需要 registry.select(kind, id)");
    return registry.select("compression", sel.compression);
  };

  /** 手动「立即压缩一次」：不看阈值/开关/模型闸门；仍走同一套算法校验、净省与替换。 */
  async function compressNow({ sessionId, session, events, windowTokens, selection: selOverride = null, keepRecentTurns, timeoutMs, graph, settings } = {}) {
    const startedAt = now();
    try {
      const cfg = cfgNow();
      const sid = String(sessionId ?? session?.id ?? "");
      if (!session || !sid) return { ok: false, reason: "no-session", message: "没有当前会话" };
      const sel = effectiveFor(cfg, selOverride);
      let algorithm;
      try {
        algorithm = selectCompression(sel);
      } catch {
        return { ok: false, reason: "selection-unknown", message: `未知压缩算法：${String(sel.compression)}` };
      }
      if (!Number.isFinite(windowTokens) || windowTokens <= 0) {
        return { ok: false, reason: "usage-unknown", message: "还没有请求用量记录（先完成一轮对话再试）" };
      }
      const evs = Array.isArray(events) ? events : eventsFor(session);
      if (!Array.isArray(evs) || evs.length === 0) return { ok: false, reason: "no-events", message: "会话还没有事件" };
      const pol = resolveAutoPolicy(cfg.autoPolicy);
      const outcome = await attemptCompressionEngine({
        session,
        sessionId: sid,
        algorithm,
        events: evs,
        windowTokens,
        keepRecentTurns: keepRecentTurns ?? pol.keepRecentTurns,
        now,
        timeoutMs: timeoutMs ?? pol.timeoutMs,
        manual: true,
        settings: settings !== undefined ? settings : settingsFor(cfg, "compression", algorithm),
        graph: graph !== undefined ? graph : (typeof readGraph === "function" ? readGraph(sid) : null),
        model: modelPortFor(p, "compression"),
        planReplacement: planReplacement ?? undefined,
        applyReplacement,
      });
      const elapsedMs = Number.isFinite(outcome.elapsedMs) ? outcome.elapsedMs : Math.max(0, now() - startedAt);
      const summary = outcome.ok
        ? {
            at: now(),
            ok: true,
            reason: "compressed",
            algorithm: sel.compression,
            mode: outcome.mode,
            removedTokens: outcome.removedTokens,
            digestTokens: outcome.digestTokens,
            droppedTokens: outcome.droppedTokens,
            replacedSeqs: outcome.plan.shadowedSeqs,
            covers: outcome.digest.covers ?? null,
            elapsedMs,
          }
        : {
            at: now(),
            ok: false,
            reason: outcome.reason,
            algorithm: sel.compression,
            ...(outcome.planReason ? { planReason: outcome.planReason } : {}),
            ...(outcome.error ? { error: outcome.error } : {}),
            elapsedMs,
          };
      const st = loadAuto(sid);
      saveState(`${AUTO_PREFIX}${sid}`, { ...st, lastManualOutcome: summary });
      if (!outcome.ok) {
        return {
          ok: false,
          reason: outcome.reason,
          ...(outcome.planReason ? { planReason: outcome.planReason } : {}),
          ...(outcome.error ? { error: outcome.error } : {}),
          elapsedMs,
          algorithm: sel.compression,
        };
      }
      return {
        ok: true,
        algorithm: sel.compression,
        mode: outcome.mode,
        removedTokens: outcome.removedTokens,
        digestTokens: outcome.digestTokens,
        droppedTokens: outcome.droppedTokens,
        replacedSeqs: outcome.plan.shadowedSeqs,
        covers: outcome.digest.covers ?? null,
        elapsedMs,
      };
    } catch (error) {
      return { ok: false, reason: "internal-error", error: String(error?.message ?? error) };
    }
  }

  /**
   * 自动压缩一步（`agent/pre-step` 的宿主适配器调它）：usage 可读 → tick/observe → 策略判定 →
   * attemptCompression → recordAutoRun → 记账（lastDecision / lastOutcome）。
   *
   * @returns {Promise<{ok:boolean, ran:boolean, reason:string, state?:any, decision?:any, outcome?:any,
   *   outcomeRecord?:any, benefit?:boolean, decisionExtra?:any, saved?:boolean}>}
   */
  async function beforeModelStep({ sessionId, session, events, usage, selection: selOverride = null, policy = null, keepRecentTurns, timeoutMs, graph, settings } = {}) {
    const cfg = cfgNow();
    const sid = String(sessionId ?? "");
    if (!sid) return { ok: false, ran: false, reason: "no-session" };
    if (!usage || !Number.isFinite(usage.promptTokens) || !Number.isFinite(usage.windowTokens) || usage.windowTokens <= 0) {
      return { ok: false, ran: false, reason: "usage-unavailable" };
    }
    let st = tickStep(loadAuto(sid));
    st = observeUsage(st, usage.promptTokens, usage.windowTokens);
    const pol = policy ? resolveAutoPolicy(policy) : resolveAutoPolicy(cfg.autoPolicy ?? policy);
    if (pol.enabled !== true) return { ok: false, ran: false, reason: "disabled", state: st };
    const sel = effectiveFor(cfg, selOverride);
    let algorithm;
    try {
      algorithm = selectCompression(sel);
    } catch {
      const saved = remember(st, "selection-unknown");
      saveState(`${AUTO_PREFIX}${sid}`, saved);
      return { ok: false, ran: false, reason: "selection-unknown", state: saved, saved: true };
    }
    const d = shouldAutoCompress(pol, {
      usageRatio: usage.promptTokens / usage.windowTokens,
      windowTokens: usage.windowTokens,
      autoRuns: st.autoRuns,
      stepsSinceLast: st.stepsSinceLast,
      tokensGrownSinceLast: st.tokensGrownSinceLast,
      consecutiveNoBenefit: st.consecutiveNoBenefit,
      algorithmUsesModel: algorithm.usesModel,
      algorithmAutoTrigger: algorithm.autoTrigger ?? null,
    });
    if (!d.run) {
      const saved = remember(st, d.reason, {
        pressureThreshold: d.pressureThreshold,
        source: d.source,
        usageRatio: Number((usage.promptTokens / usage.windowTokens).toFixed(4)),
      });
      saveState(`${AUTO_PREFIX}${sid}`, saved);
      return { ok: false, ran: false, reason: d.reason, decision: d, state: saved, saved: true };
    }
    const evs = Array.isArray(events) ? events : eventsFor(session);
    if (!Array.isArray(evs) || evs.length === 0) {
      const saved = remember(st, "no-events");
      saveState(`${AUTO_PREFIX}${sid}`, saved);
      return { ok: false, ran: false, reason: "no-events", state: saved, saved: true };
    }
    const outcome = await attemptCompressionEngine({
      session,
      sessionId: sid,
      algorithm,
      events: evs,
      windowTokens: usage.windowTokens,
      keepRecentTurns: keepRecentTurns ?? pol.keepRecentTurns,
      now,
      timeoutMs: timeoutMs ?? pol.timeoutMs,
      settings: settings !== undefined ? settings : settingsFor(cfg, "compression", algorithm),
      graph: graph !== undefined ? graph : (typeof readGraph === "function" ? readGraph(sid) : null),
      model: modelPortFor(p, "compression"),
      planReplacement: planReplacement ?? undefined,
      applyReplacement,
    });
    if (!outcome.ok) {
      const decisionExtra = {
        ...(outcome.planReason ? { planReason: outcome.planReason } : {}),
        ...(outcome.error ? { error: outcome.error } : {}),
        ...(Number.isFinite(outcome.elapsedMs) ? { elapsedMs: outcome.elapsedMs } : {}),
        ...(Number.isFinite(outcome.droppedTokens) ? { droppedTokens: outcome.droppedTokens } : {}),
        algorithm: sel.compression,
      };
      if (NO_OUTCOME_REASONS.has(outcome.reason)) {
        const saved = remember(st, outcome.reason, decisionExtra);
        saveState(`${AUTO_PREFIX}${sid}`, saved);
        return { ok: false, ran: false, reason: outcome.reason, outcome, state: saved, decisionExtra, saved: true };
      }
      st = applyRunOutcome(st, {
        benefit: false,
        promptTokens: usage.promptTokens,
        now: now(),
        outcome: {
          benefit: false,
          reason: outcome.reason,
          ...(Number.isFinite(outcome.droppedTokens) ? { droppedTokens: outcome.droppedTokens } : {}),
        },
      });
      const saved = remember(st, outcome.reason, decisionExtra);
      saveState(`${AUTO_PREFIX}${sid}`, saved);
      return { ok: false, ran: false, reason: outcome.reason, outcome, state: saved, decisionExtra, saved: true, recorded: true };
    }
    const outcomeRecord = recordAutoRun(pol, {
      droppedTokens: outcome.droppedTokens,
      compressibleTokens: usage.promptTokens,
      elapsedMs: outcome.elapsedMs,
      previousNoBenefit: st.consecutiveNoBenefit,
      resultingUsageRatio: (usage.promptTokens - outcome.droppedTokens) / usage.windowTokens,
    });
    st = applyRunOutcome(st, {
      benefit: outcomeRecord.benefit,
      promptTokens: usage.promptTokens,
      now: now(),
      digestHash: outcome.digestMessage.source.digestHash,
      outcome: {
        benefit: outcomeRecord.benefit,
        droppedTokens: outcome.droppedTokens,
        removedTokens: outcome.removedTokens,
        digestTokens: outcome.digestTokens,
        reasons: outcomeRecord.reasons,
        replacedSeqs: outcome.plan.shadowedSeqs,
        covers: outcome.digest.covers ?? null,
      },
    });
    const saved = remember(st, "compressed", {
      benefit: outcomeRecord.benefit,
      reasons: outcomeRecord.reasons,
      elapsedMs: outcome.elapsedMs,
      mode: outcome.mode,
      algorithm: sel.compression,
    });
    saveState(`${AUTO_PREFIX}${sid}`, saved);
    return {
      ok: true,
      ran: true,
      reason: "compressed",
      outcome,
      outcomeRecord,
      benefit: outcomeRecord.benefit,
      state: saved,
      saved: true,
    };
  }

  /**
   * 召回一次：选中的 memory provider + claims（给了就用，否则读 store 端口）→ runRecall。
   * perClaimOnce 时读写 `recall:<sessionId>` 的已注入 claimId。
   * @returns {Promise<{ok:boolean, skipped?:string, error?:string, hits?:any[], result?:any, selection?:any,
   *   injectedIds?:string[], policy?:any}>}
   */
  async function recall({ sessionId = null, claims = null, query, scopeKey, policy = null, injectedIds = null, now: at = null, claimValidity = null, graph = null } = {}) {
    const cfg = cfgNow();
    const pol = policy ? resolveRecallPolicy(policy) : resolveRecallPolicy(cfg.recall);
    if (!pol.enabled) return { ok: false, skipped: "disabled", policy: pol };
    if (!query || String(query).trim() === "") return { ok: false, skipped: "no-query", policy: pol };
    const sel = effectiveFor(cfg, null);
    if (!sel?.memory) return { ok: false, skipped: "no-memory-algorithm" };
    let provider;
    try {
      provider = registry.select("memory", sel.memory);
    } catch (error) {
      return { ok: false, skipped: "unknown-memory-algorithm", error: String(error?.message ?? error) };
    }
    if (!provider || typeof provider.run !== "function") return { ok: false, skipped: "no-memory-runner" };
    if (typeof scopeKey !== "string" || scopeKey === "") return { ok: false, skipped: "no-scope", selection: sel };
    let list = Array.isArray(claims) ? claims : null;
    let totalClaims = Array.isArray(claims) ? claims.length : 0;
    let loaded = null;
    if (list === null) {
      if (!p.store || typeof p.store.read !== "function") return { ok: false, skipped: "no-store", selection: sel };
      try {
        loaded = p.store.read();
      } catch (error) {
        return { ok: false, skipped: "store-error", error: String(error?.message ?? error), selection: sel };
      }
      if (!loaded || loaded.ok !== true) return { ok: false, skipped: "no-store", error: loaded?.error, selection: sel };
      if (!Array.isArray(loaded.claims) || loaded.claims.length === 0) return { ok: false, skipped: "empty-store", selection: sel, totalClaims: 0 };
      list = loaded.claims;
      totalClaims = Number.isFinite(loaded.total) ? loaded.total : list.length;
    } else if (list.length === 0) {
      return { ok: false, skipped: "empty-store", selection: sel, totalClaims: 0 };
    }
    const recallKey = sessionId ? `${RECALL_PREFIX}${sessionId}` : null;
    const stored = recallKey ? normalizeRecallState(state.load(recallKey)) : { ...EMPTY_RECALL_STATE, injected: [] };
    const injected = Array.isArray(injectedIds) ? injectedIds : stored.injected;
    const outcome = await runRecall({
      provider,
      claims: list,
      totalClaims,
      query,
      scopeKey,
      budgetTokens: pol.budgetTokens,
      limit: pol.limit,
      perClaimOnce: Boolean(pol.perClaimOnce),
      injectedIds: injected,
      settings: settingsFor(cfg, "memory", provider),
      now: at ?? now(),
      claimValidity,
      graph,
      embedding: p.embedding,
      rerank: p.rerank,
    });
    if (outcome.ok && recallKey && Array.isArray(outcome.hits) && outcome.hits.length > 0) {
      const added = outcome.hits.map((h) => String(h.claimId ?? "")).filter(Boolean);
      const next = normalizeRecallState({ ...stored, injected: [...injected, ...added], lastAt: at ?? now(), last: stored.last });
      saveState(recallKey, next);
    }
    return { ...outcome, selection: sel, policy: pol };
  }

  /**
   * 提取一次：选中的 extraction provider（或 providerId）→ runExtraction → 可选写 store 端口。
   * @returns {Promise<{ok:boolean, provider:string|null, episode:string|null, scopeKey:string|null, limit:number,
   *   claims:number, accepted:number, errors:any[], written?:number, error?:string}>}
   */
  async function extract({ sessionId = "", events = [], scopeKey, providerId = null, limit = 12, episode = null, now: at = null, write = null, store = null } = {}) {
    const cfg = cfgNow();
    const sel = effectiveFor(cfg, null);
    const id = providerId ?? sel?.extraction ?? null;
    if (!id) return { ok: false, provider: null, episode, scopeKey: scopeKey ?? null, limit, claims: 0, accepted: 0, errors: [], error: "没有选中 extraction provider" };
    if (typeof scopeKey !== "string" || scopeKey.trim() === "") {
      return { ok: false, provider: id, episode, scopeKey: null, limit, claims: 0, accepted: 0, errors: [], error: "缺少 scopeKey：extraction 需要 scopeKey（例如 w:e:/your/workspace）" };
    }
    if (!registry || typeof registry.select !== "function") {
      return { ok: false, provider: id, episode, scopeKey, limit, claims: 0, accepted: 0, errors: [], error: "没有 registry" };
    }
    let provider;
    try {
      provider = registry.select("extraction", id);
    } catch (error) {
      return { ok: false, provider: id, episode, scopeKey, limit, claims: 0, accepted: 0, errors: [], error: String(error?.message ?? error) };
    }
    const ep = episode || episodeIdForSession(sessionId);
    const core = await runExtraction({
      provider,
      events,
      episode: ep,
      scopeKey,
      limit,
      settings: settingsFor(cfg, "extraction", provider),
      now: at ?? now(),
      model: modelPortFor(p, "memory"),
    });
    const base = {
      ok: core.ok === true,
      provider: id,
      episode: ep,
      scopeKey,
      limit,
      claims: core.claims.length,
      accepted: core.accepted,
      errors: core.errors ?? [],
      ...(core.error ? { error: core.error } : {}),
    };
    if (core.error) return base;
    const storePort = store ?? p.store;
    const shouldWrite = write === null ? Boolean(storePort && typeof storePort.write === "function") : write === true;
    if (!shouldWrite || core.claims.length === 0) return base;
    if (!storePort || typeof storePort.write !== "function") return { ...base, ok: false, error: "没有可用的 store.write" };
    let res;
    try {
      const writeAt = at ?? now();
      const claimsToWrite = stampClaimProvenance(core.claims, { algorithm: provider.id, version: provider.version ?? null, at: writeAt });
      res = await storePort.write(claimsToWrite, { at: writeAt });
    } catch (error) {
      return { ...base, ok: false, error: String(error?.message ?? error) };
    }
    return {
      ...base,
      ok: core.ok === true && res?.ok !== false,
      written: Number(res?.written ?? 0),
      ...(res?.ok === false && res?.error ? { error: res.error } : {}),
      ...(res?.available === false ? { storeAvailable: false } : {}),
    };
  }

  /** 清本会话的三类流程状态（auto/recall/memory）；返回被清掉的 key。 */
  function resetSession({ sessionId } = {}) {
    const sid = String(sessionId ?? "");
    if (!sid) return [];
    const removed = [];
    for (const prefix of [AUTO_PREFIX, RECALL_PREFIX, MEMORY_PREFIX]) {
      const key = `${prefix}${sid}`;
      if (typeof state.remove === "function") {
        try {
          if (state.remove(key)) removed.push(key);
        } catch {
          /* ignore */
        }
      }
    }
    return removed;
  }

  return Object.freeze({
    ports: p,
    registry,
    getConfig: cfgNow,
    selection: () => effectiveFor(cfgNow(), null),
    settingsFor: (kind, descriptor) => settingsFor(cfgNow(), kind, descriptor),
    compressNow,
    beforeModelStep,
    recall,
    extract,
    resetSession,
    eventsFor,
    stateKeys: Object.freeze({ auto: AUTO_PREFIX, recall: RECALL_PREFIX, memory: MEMORY_PREFIX }),
  });
}

export default { createContextForgeEngine, resolveAutoPolicy, resolveRecallPolicy };
