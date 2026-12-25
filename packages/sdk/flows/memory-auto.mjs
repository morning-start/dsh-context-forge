/**
 * flows/memory-auto.mjs —— 记忆写侧自动提取的**基础流程**（SDK 独立半，不 import DSH / Cordis）。
 *
 * 把 plugin/memory-auto.mjs 里与宿主无关的部分下沉：
 *   · 计数：agent/pre-step（enter）加步；turn-stopping 加轮；自动压缩成功加压缩次数；
 *   · 判定：memoryDue（轮 / 步 / 压缩 / 墙钟 OR）；
 *   · 游标：只提取 `seq > lastSeq` 的新事件；成功（含 0 条）清零计数并前移游标；失败不动；
 *   · 分批：一次 limit 打满时按 seq 由新到旧向前扫（跨批按文本去重），与旧实现同口径；
 *   · 写库：调注入的 `writeClaims({storeRoot, claims, at})` 或 `ports.store.write(claims, {at})`；
 *   · 状态：StatePort 的 `memory:<sessionId>`（与 plugin 的 `<home>/context-forge/memory-auto/<sid>.json` 同形）。
 *
 * 宿主适配层（plugin/memory-auto.mjs）只做：读 DSH payload / 配置文件、把 state 端口映射回文件布局、
 * 写 `extract-last.json`（`onResult` 回调）与工具入口。
 *
 * 用法（独立使用）：
 *   const flow = createMemoryAutoFlow({ registry, config, ports: { clock, state, store } });
 *   flow.preStep({ sessionId });
 *   await flow.turnStopping({ sessionId, session, events });
 *   await flow.agentCall({ sessionId, session, events });
 */
import {
  DEFAULT_MEMORY_POLICY,
  validateMemoryPolicy,
  tickMemoryCounter,
  memoryDue,
  applyMemoryRunOutcome,
  emptyMemoryRunState,
} from "../contract/memory-auto.mjs";
import { effectiveSelection } from "../contract/catalog.mjs";
import { normalizeAlgorithmSettings } from "../contract/algorithm-settings.mjs";
import { workspaceScopeKey } from "../contract/scope.mjs";
import { runExtraction, episodeIdForSession } from "../engine/extract.mjs";
import { stampClaimProvenance } from "../infra/claim-provenance.mjs";
import { createHostPorts, modelPortFor } from "../ports/index.mjs";

export const MEMORY_AUTO_FLOW_VERSION = 1;
const PREFIX = "memory:";

/** 配置里的 memoryAuto 策略：partial 与默认合并后校验；缺/坏 → 默认（10/100/5）。 @param {any} raw */
export function resolveMemoryPolicy(raw) {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const merged = { ...DEFAULT_MEMORY_POLICY, ...raw };
    if (validateMemoryPolicy(merged).ok) return merged;
  }
  return DEFAULT_MEMORY_POLICY;
}

function normalizeState(raw) {
  const s = raw && typeof raw === "object" ? raw : {};
  const n = (v) => (Number.isInteger(v) && v >= 0 ? v : 0);
  return {
    ...s,
    version: MEMORY_AUTO_FLOW_VERSION,
    lastSeq: Number.isInteger(s.lastSeq) ? s.lastSeq : null,
    sinceLast: { turns: n(s.sinceLast?.turns), steps: n(s.sinceLast?.steps), compressions: n(s.sinceLast?.compressions) },
    lastRunAt: Number.isFinite(s.lastRunAt) ? s.lastRunAt : null,
  };
}

/** A3：写进每会话状态的「最近一次结果」摘要（不含整批 claims）。 */
export function summarizeMemoryResult(res) {
  return {
    ok: res?.ok === true,
    reason: Array.isArray(res?.reason) ? res.reason : res?.reason ?? null,
    claims: Number(res?.claims ?? 0),
    accepted: Number(res?.accepted ?? 0),
    written: Number(res?.written ?? 0),
    errors: Array.isArray(res?.errors) ? res.errors.length : 0,
    ...(res?.error ? { error: String(res.error).slice(0, 300) } : {}),
    ...(res?.storeAvailable === false ? { storeAvailable: false } : {}),
    at: res?.at ?? null,
  };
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

/**
 * @param {{registry?:any, config?:object|(()=>object), ports?:any, limit?:number, writeClaims?:Function|null,
 *          storeRoot?:string|null, onResult?:(result:any)=>void}} [input]
 */
export function createMemoryAutoFlow({
  registry = null,
  config = null,
  ports = null,
  limit = 12,
  writeClaims = null,
  storeRoot = null,
  onResult = null,
} = {}) {
  const p = createHostPorts(ports ?? {});
  const clock = p.clock;
  const logger = p.logger;
  const state = p.state;
  const now = () => clock.now();

  const cfgNow = () => {
    const value = typeof config === "function" ? config() : config;
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  };

  const keyOf = (sid) => `${PREFIX}${sid}`;
  const loadState = (sid) => {
    const raw = state.load(keyOf(sid));
    if (raw === null || raw === undefined) return emptyMemoryRunState();
    if (raw && typeof raw === "object" && raw.version !== undefined && raw.version !== MEMORY_AUTO_FLOW_VERSION) return emptyMemoryRunState();
    return normalizeState(raw);
  };
  const saveState = (sid, value) => {
    try {
      state.save(keyOf(sid), normalizeState(value));
      return true;
    } catch (error) {
      logger.warn("memory-auto state save failed", { error: String(error?.message ?? error) });
      return false;
    }
  };

  const selectionOf = (cfg) => {
    try {
      return effectiveSelection(registry, cfg.selection ?? null).selection ?? null;
    } catch {
      return null;
    }
  };

  const settingsOf = (cfg, provider) => {
    const schema = Array.isArray(provider?.settings) ? provider.settings : [];
    if (schema.length === 0) return {};
    const saved = cfg.algorithmSettings?.extraction?.[provider.id];
    return normalizeAlgorithmSettings(schema, saved);
  };

  const report = (res) => {
    if (typeof onResult === "function") {
      try {
        onResult(res);
      } catch {
        /* 观测回调不影响提取结果 */
      }
    }
    return res;
  };

  async function extractAll(cfg, { events, episode, scopeKey, providerId, lim, at }) {
    const claims = [];
    const errors = [];
    const seenText = new Set();
    let upperSeq = Infinity;

    const fail = (error, extra = {}) => ({
      ok: false,
      provider: providerId,
      episode,
      scopeKey,
      limit: lim,
      claims,
      accepted: 0,
      errors: [...errors, ...(extra.errors ?? [])],
      ...extra,
      error,
    });

    if (!registry || typeof registry.select !== "function") return fail("没有 registry");
    if (typeof scopeKey !== "string" || scopeKey.trim() === "") return fail("缺少 scopeKey：extraction 需要 scopeKey（例如 w:e:/your/workspace）");
    if (typeof providerId !== "string" || providerId === "") return fail("没有选中 extraction provider");

    for (let round = 0; round < 1000; round += 1) {
      const batch = upperSeq === Infinity ? events : events.filter((e) => e.seq < upperSeq);
      if (batch.length === 0) break;
      let provider;
      try {
        provider = registry.select("extraction", providerId);
      } catch (error) {
        return fail(String(error?.message ?? error));
      }
      const core = await runExtraction({
        provider,
        events: batch,
        episode,
        scopeKey,
        limit: lim,
        settings: settingsOf(cfg, provider),
        now: at,
        model: modelPortFor(p, "memory"),
      });
      if (core.error || core.ok !== true) {
        return {
          ...core,
          ok: false,
          provider: providerId,
          episode,
          scopeKey,
          limit: lim,
          claims,
          accepted: 0,
          errors: [...errors, ...(core.errors ?? [])],
        };
      }
      for (const c of core.claims) {
        const key = String(c?.text ?? c?.support?.[0]?.quote ?? "");
        if (key !== "" && seenText.has(key)) continue;
        if (key !== "") seenText.add(key);
        claims.push(c);
      }
      errors.push(...(core.errors ?? []));
      if (core.claims.length === 0 || core.claims.length < lim) break;
      const seqs = core.claims.map((c) => c?.support?.[0]?.seq).filter((n) => Number.isInteger(n));
      const oldest = seqs.length > 0 ? Math.min(...seqs) : null;
      if (oldest === null || oldest <= 0 || oldest >= upperSeq) break;
      upperSeq = oldest;
    }
    return { ok: true, provider: providerId, episode, scopeKey, limit: lim, claims, accepted: claims.length, errors };
  }

  /**
   * 做一次增量提取（不看阈值）：读状态游标 → 新事件 → 分批提取 → 写库 → 更新游标/计数。
   * @param {{sessionId?:string, sid?:string, session?:any, events?:any[], scopeKey?:string|null,
   *          providerId?:string|null, reason?:string[], at?:number|null}} input
   */
  async function runOnce({ sessionId = "", sid = "", session = null, events = null, scopeKey = undefined, providerId = null, reason = [], at = null } = {}) {
    const started = now();
    const id = String(sessionId || sid || "");
    if (!id) return { ok: false, error: "no-session" };
    const t = at ?? now();
    const cfg = cfgNow();
    const state0 = loadState(id);
    const evs = Array.isArray(events) ? events : eventsOfSession(session);
    const lastSeq = Number.isInteger(state0.lastSeq) ? state0.lastSeq : -1;
    const maxSeq = evs.reduce((m, e) => (Number.isInteger(e?.seq) ? Math.max(m, e.seq) : m), lastSeq);
    const newEvents = evs.filter((e) => Number.isInteger(e?.seq) && e.seq > lastSeq);

    if (newEvents.length === 0) {
      const res = {
        ok: true,
        provider: providerId,
        sessionId: id,
        episode: episodeIdForSession(id),
        claims: 0,
        accepted: 0,
        written: 0,
        errors: [],
        reason,
        auto: true,
        elapsedMs: now() - started,
        at: now(),
      };
      saveState(id, { ...applyMemoryRunOutcome(state0, { ok: true, at: now(), lastSeq: maxSeq }), lastResult: summarizeMemoryResult(res) });
      return report(res);
    }

    const scope = typeof scopeKey === "string" && scopeKey !== undefined && scopeKey !== null && scopeKey.trim() !== ""
      ? scopeKey
      : workspaceScopeKey(session?.header?.cwd ?? session?.cwd);
    if (!scope) {
      const res = {
        ok: false,
        provider: providerId,
        sessionId: id,
        episode: episodeIdForSession(id),
        scopeKey: null,
        claims: 0,
        accepted: 0,
        written: 0,
        errors: [],
        error: "缺少 workspace scope（session.header.cwd / session.cwd 为空）",
        reason,
        auto: true,
        elapsedMs: now() - started,
        at: now(),
      };
      saveState(id, { ...state0, lastResult: summarizeMemoryResult(res) });
      return report(res);
    }

    const episode = episodeIdForSession(id);
    const core = await extractAll(cfg, { events: newEvents, episode, scopeKey: scope, providerId, lim: limit, at: t });

    let writeRes = null;
    if (core.ok && core.claims.length > 0) {
      const writeAt = now();
      const claimsToWrite = stampClaimProvenance(core.claims, { algorithm: providerId, at: writeAt });
      if (typeof writeClaims === "function") {
        writeRes = await writeClaims({ storeRoot, claims: claimsToWrite, at: writeAt });
      } else if (p.store && typeof p.store.write === "function") {
        writeRes = await p.store.write(claimsToWrite, { at: writeAt });
      }
    }
    const writeOk = !writeRes || writeRes.ok !== false;
    const okAll = core.ok === true && writeOk;
    const res = {
      ok: okAll,
      provider: providerId,
      sessionId: id,
      episode,
      scopeKey: scope,
      limit,
      claims: core.claims.length,
      accepted: core.ok ? core.accepted : 0,
      written: writeRes ? Number(writeRes.written ?? 0) : 0,
      errors: core.errors ?? [],
      ...(core.error ? { error: core.error } : {}),
      ...(writeRes && writeRes.error ? { error: writeRes.error } : {}),
      ...(writeRes && writeRes.available === false ? { storeAvailable: false } : {}),
      reason,
      auto: true,
      elapsedMs: now() - started,
      at: now(),
    };
    const nextState = okAll ? applyMemoryRunOutcome(state0, { ok: true, at: now(), lastSeq: maxSeq }) : state0;
    saveState(id, { ...nextState, lastResult: summarizeMemoryResult(res) });
    return report(res);
  }

  /** agent/pre-step（enter）：步数 +1（策略关着不记）。 */
  function preStep({ sessionId = "" } = {}) {
    const sid = String(sessionId);
    if (!sid) return { saved: false };
    const policy = resolveMemoryPolicy(cfgNow().memoryAuto);
    if (policy.enabled !== true) return { saved: false };
    saveState(sid, tickMemoryCounter(loadState(sid), "steps"));
    return { saved: true };
  }

  /** 自动压缩成功：压缩次数 +1。 */
  function compression({ sessionId = "" } = {}) {
    const sid = String(sessionId);
    if (!sid) return { saved: false };
    const policy = resolveMemoryPolicy(cfgNow().memoryAuto);
    if (policy.enabled !== true) return { saved: false };
    saveState(sid, tickMemoryCounter(loadState(sid), "compressions"));
    return { saved: true };
  }

  /** agent/turn-stopping：轮数 +1 → 到点判定 → runOnce。 */
  async function turnStopping({ sessionId = "", sid = "", session = null, events = null, scopeKey = undefined } = {}) {
    const id = String(sessionId || sid || "");
    if (!id) return { ok: false, skipped: "no-session" };
    const cfg = cfgNow();
    const policy = resolveMemoryPolicy(cfg.memoryAuto);
    if (policy.enabled !== true) return { ok: false, skipped: "disabled" };
    let st = tickMemoryCounter(loadState(id), "turns");
    const sel = selectionOf(cfg);
    const providerId = sel?.extraction ?? null;
    if (!providerId) {
      saveState(id, { ...st, lastDecision: { at: now(), reason: "no-extraction-provider" } });
      return { ok: false, skipped: "no-extraction-provider" };
    }
    const t = now();
    const due = memoryDue(st.sinceLast, { policy, now: t, lastRunAt: st.lastRunAt });
    if (!due.due) {
      saveState(id, { ...st, lastDecision: { at: t, reason: "not-due", sinceLast: st.sinceLast } });
      return { ok: false, skipped: "not-due" };
    }
    saveState(id, { ...st, lastDecision: { at: t, reason: "due", reasons: due.reasons } });
    return runOnce({ sessionId: id, session, events, scopeKey, providerId, reason: due.reasons, at: t });
  }

  /** agent/disposed：onSessionEnd 开启时立即做一次增量提取。 */
  async function sessionEnd({ sessionId = "", sid = "", session = null, events = null, scopeKey = undefined } = {}) {
    const id = String(sessionId || sid || "");
    if (!id) return { ok: false, skipped: "no-session" };
    const cfg = cfgNow();
    const policy = resolveMemoryPolicy(cfg.memoryAuto);
    if (policy.enabled !== true || policy.onSessionEnd !== true) return { ok: false, skipped: "disabled" };
    const providerId = selectionOf(cfg)?.extraction ?? null;
    if (!providerId) return { ok: false, skipped: "no-extraction-provider" };
    return runOnce({ sessionId: id, session, events, scopeKey, providerId, reason: ["session-end"] });
  }

  /** agent 工具 / 手动调用：onAgentCall 开启时立即做一次增量提取（不看阈值）。 */
  async function agentCall({ sessionId = "", sid = "", session = null, events = null, scopeKey = undefined } = {}) {
    const id = String(sessionId || sid || "");
    if (!id) return { ok: false, error: "没有当前会话" };
    const cfg = cfgNow();
    const policy = resolveMemoryPolicy(cfg.memoryAuto);
    if (policy.enabled !== true || policy.onAgentCall !== true) return { ok: false, error: "memoryAuto.onAgentCall 未开启" };
    const providerId = selectionOf(cfg)?.extraction ?? null;
    if (!providerId) return { ok: false, error: "没有选中 extraction provider" };
    return runOnce({ sessionId: id, session, events, scopeKey, providerId, reason: ["agent-call"] });
  }

  return Object.freeze({
    ports: p,
    limit,
    resolvePolicy: () => resolveMemoryPolicy(cfgNow().memoryAuto),
    loadState,
    saveState,
    preStep,
    compression,
    turnStopping,
    sessionEnd,
    agentCall,
    runOnce,
  });
}

export default { createMemoryAutoFlow, resolveMemoryPolicy, summarizeMemoryResult, MEMORY_AUTO_FLOW_VERSION };
