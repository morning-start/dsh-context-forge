/**
 * flows/session.mjs —— 领域服务层：SessionContext（压缩 / 记忆的整套流程收进一个会话对象）。
 *
 * 设计见 docs/design/24-领域服务契约-压缩与记忆的生命周期.md。
 * 这一层是 SDK 独立半的**新对外主入口**（v2.1 起逐步演进）：
 *
 *   const runtime = createSessionRuntime({ registry, config, ports });
 *   const session = runtime.openSession({ sessionId, session, scopeKey });
 *   session.observe(event);                          // 每事件（可选）
 *   const step = await session.beforeStep({ usage, query, events, messages });
 *     → { compression, recall, injections, injectionTokens, droppedInjections }
 *   await session.turnEnd(); await session.idle(); await session.archive(); session.dispose();
 *   session.compression.compress(...); session.compression.reinject(...);
 *   session.memory.recall(...); session.memory.extract(...); session.memory.inject(...);
 *
 * 宿主适配层只做：把 DSH 事件 / payload 翻译成上面这些方法调用（不再自己拼压缩/记忆流程）。
 * 对象形态的 provider（descriptor.createSession）的会话由这里实例化并按领域生命周期驱动：
 *   · compression 会话：observe / shouldCompress / compress / reinject / turnEnd / idle / archive / dispose
 *   · memory 会话：      observe / recall / inject / turnEnd / refresh / consolidate / idle / archive / dispose
 * 纯算法（descriptor.run）仍走既有 engine 流程；两种形态可以混用（按各自选中的 provider 判定）。
 *
 * 边界：不 import DSH / Cordis；只 import SDK 内部模块与 node: 内置。
 */
import { randomUUID } from "node:crypto";

import { createContextForgeEngine } from "./create-engine.mjs";
import { createHostPorts, createJobBag, modelPortFor } from "../ports/index.mjs";
import { effectiveSelection } from "../contract/catalog.mjs";
import { normalizeAlgorithmSettings } from "../contract/algorithm-settings.mjs";
import { workspaceScopeKey, isScopeVisible } from "../contract/scope.mjs";
import { normalizeRecallPolicy } from "../contract/recall.mjs";
import { validate } from "../contract/validate.mjs";
import { episodeIdForSession } from "../engine/extract.mjs";
import { validateProviderSession } from "../contract/provider.mjs";
import { makeInjection, mergeInjections } from "../contract/injection.mjs";
import { makeRoots, makeSettled, makeBudget, validateProtocol } from "../contract/protocols.mjs";
import { estimateTokens } from "../contract/tokens.mjs";
import { checkClaimValidity, baseDirFromScope } from "../infra/claim-validity.mjs";
import { recordedByOf } from "../infra/claim-provenance.mjs";

function isObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function safeDispose(object) {
  try {
    if (object && typeof object.dispose === "function") object.dispose();
  } catch {
    /* dispose 尽力而为 */
  }
}

/** dispose 一个 provider 会话条目：先调对象的 dispose，再清它登记的后台任务。 */
function disposeEntry(entry) {
  try {
    if (entry?.object && typeof entry.object.dispose === "function") entry.object.dispose();
  } catch {
    /* dispose 尽力而为 */
  }
  try {
    entry?.jobs?.clear?.();
  } catch {
    /* ignore */
  }
}

/** 把基础 StatePort 包成某 provider / 某会话的命名空间视图（key 自动加前缀）。 */
function namespacedState(baseState, prefix) {
  return {
    load(key) {
      return baseState.load(`${prefix}${key}`);
    },
    save(key, value) {
      return baseState.save(`${prefix}${key}`, value);
    },
    remove(key) {
      if (typeof baseState.remove !== "function") return false;
      return baseState.remove(`${prefix}${key}`);
    },
    keys() {
      if (typeof baseState.keys !== "function") return [];
      const pfx = String(prefix);
      return baseState.keys().filter((k) => typeof k === "string" && k.startsWith(pfx)).map((k) => k.slice(pfx.length));
    },
  };
}

/** provider hook 返回值 → 注入贡献列表（数组，或 {injections:[...]}，或 null/undefined）。 */
function toInjectionList(raw) {
  if (Array.isArray(raw)) return raw;
  if (raw && Array.isArray(raw.injections)) return raw.injections;
  return [];
}

/** 把贡献规范化为 Injection（makeInjection）；已规范化的原样保留；非法条目交给 mergeInjections 报错。 */
function normalizeContributions(raw) {
  const list = toInjectionList(raw);
  return list.map((item) => {
    if (isObject(item) && isObject(item.message)) return item;
    try {
      return makeInjection(item);
    } catch {
      return item; // 让 mergeInjections 报告错误并丢弃
    }
  });
}

/**
 * 通用「召回结果 → 默认注入贡献」（compression/memory 能力契约的一部分）：
 * 把任何符合 Recall 契约的召回结果渲染成一条 user 消息的 Injection。
 * 对象形态 provider 可以自己实现 `inject(recallOutcome)` 覆盖它；简单形态（`run`）用这个默认实现。
 *
 * @param {{result?:any, hits?:any[], algorithm?:string, algorithmVersion?:any, tokensEstimate?:number}} recallOutcome
 * @param {{scopeKey?:string|null, slot?:string, kind?:string, form?:string, priority?:number, tokens?:number,
 *          placement?:"append"|"prepend"|"after-claimed"}} [options]
 */
export function buildRecallInjection(recallOutcome, { scopeKey = null, slot = "memory:recall", kind = "dsh-context-forge", form = "recall", priority = 0, tokens, placement = "after-claimed" } = {}) {
  const result = recallOutcome?.result ?? null;
  const hits = Array.isArray(result?.hits) ? result.hits : Array.isArray(recallOutcome?.hits) ? recallOutcome.hits : [];
  if (hits.length === 0) return null;
  const algorithm = result?.algorithm ?? recallOutcome?.algorithm ?? "memory";
  const version = result?.version ?? recallOutcome?.algorithmVersion ?? null;
  const lines = [];
  lines.push(`[context-forge · 长期记忆召回 · ${algorithm}${version ? ` v${version}` : ""} · scope=${scopeKey ?? "(未过滤)"}]`);
  lines.push("下面是从以前会话里记下的长期记忆（每条带出处，仅作参考；与当前用户消息冲突时以当前消息为准）：");
  for (const hit of hits) {
    const recorded = hit?.recordedBy && typeof hit.recordedBy.algorithm === "string" ? hit.recordedBy.algorithm.trim() : "";
    lines.push(`- [${hit.kind}] ${hit.text} — (${hit.cite.episode} seq ${hit.cite.seq})${recorded ? ` · 记录算法：${recorded}` : ""}`);
  }
  const tokensEstimate = result?.tokensEstimate ?? recallOutcome?.tokensEstimate;
  return makeInjection({
    slot,
    kind,
    form,
    priority,
    placement,
    ...(Number.isInteger(tokens) ? { tokens } : {}),
    id: randomUUID(),
    text: lines.join("\n"),
    source: {
      algorithm,
      algorithmVersion: version,
      scopeKey: scopeKey ?? null,
      claimIds: hits.map((h) => String(h.claimId ?? "")),
      tokensEstimate: Number.isFinite(tokensEstimate) ? tokensEstimate : null,
    },
  });
}

/**
 * 核心记忆（pinned）注入：把 `claim.pinned === true` 的约束渲染成一条独立 Injection。
 * 与按 query 的召回分开：slot = "memory:core"，priority 20、placement "prepend"，
 * 让硬约束/长期偏好尽量出现在上下文开头（避免被中段上下文稀释）。
 * 预算/条数独立（recall policy 的 pinnedBudgetTokens / pinnedLimit）；一条都装不下 → null。
 *
 * @param {any[]} claims
 * @param {{scopeKey?:string|null, budgetTokens?:number, limit?:number}} [opts]
 */
export function buildPinnedInjection(claims, { scopeKey = null, budgetTokens = 200, limit = 5 } = {}) {
  const list = (Array.isArray(claims) ? claims : []).filter((c) => c && typeof c === "object");
  const lines = [];
  lines.push(`[context-forge · 核心记忆（pinned） · scope=${scopeKey ?? "(未过滤)"}]`);
  lines.push("下面是固定为核心记忆的长期约束/偏好（始终有效；与当前用户消息冲突时以当前消息为准）：");
  const claimIds = [];
  let used = estimateTokens(lines.join("\n"));
  for (const claim of list) {
    if (claimIds.length >= limit) break;
    const support = Array.isArray(claim.support) ? claim.support[0] : null;
    if (!support) continue;
    const text = String(claim.text || support.quote || "").trim();
    if (!text) continue;
    const recorded = recordedByOf(claim);
    const recordedText = recorded && typeof recorded.algorithm === "string" && recorded.algorithm.trim() !== "" ? ` · 记录算法：${recorded.algorithm}` : "";
    const line = `- [${claim.kind}] ${text} — (${support.episode} seq ${support.seq})${recordedText}`;
    const cost = estimateTokens(line);
    if (used + cost > budgetTokens) break;
    used += cost;
    lines.push(line);
    claimIds.push(String(claim.id ?? ""));
  }
  if (claimIds.length === 0) return null;
  return makeInjection({
    slot: "memory:core",
    kind: "dsh-context-forge",
    form: "core",
    priority: 20,
    placement: "prepend",
    id: randomUUID(),
    text: lines.join("\n"),
    source: { algorithm: "pinned", scopeKey: scopeKey ?? null, claimIds },
  });
}

/**
 * 造会话服务运行时（同一个 runtime 可开多个会话；会话之间通过 sessionId 隔离状态）。
 * @param {{registry:any, config?:object|(()=>object), ports?:any, engineOptions?:object}} input
 */
export function createSessionRuntime({ registry, config = null, ports = null, engineOptions = null } = {}) {
  if (!registry || typeof registry.select !== "function") throw new Error("createSessionRuntime: 需要 registry.select(kind, id)");
  const basePorts = createHostPorts(ports ?? {});
  const extraEngineOptions = isObject(engineOptions) ? engineOptions : {};

  const cfgNow = () => {
    const value = typeof config === "function" ? config() : config;
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  };

  function selectionOf(cfg) {
    try {
      return effectiveSelection(registry, cfg.selection ?? null).selection ?? null;
    } catch {
      return null;
    }
  }

  function descriptorOf(kind, id) {
    try {
      return typeof registry.get === "function" ? registry.get(kind, id) ?? null : null;
    } catch {
      return null;
    }
  }

  function settingsOf(cfg, kind, descriptor) {
    const schema = Array.isArray(descriptor?.settings) ? descriptor.settings : [];
    if (schema.length === 0) return {};
    return normalizeAlgorithmSettings(schema, cfg.algorithmSettings?.[kind]?.[descriptor.id]);
  }

  /**
   * 打开一个会话对象。
   * @param {{sessionId?:string, session?:any, scopeKey?:string|null, episode?:string|null}} [input]
   */
  function openSession({ sessionId = "", session = null, scopeKey = null, episode = null } = {}) {
    const sid = String(sessionId || session?.id || "");
    if (!sid) throw new Error("openSession: 需要 sessionId");
    const scope = scopeKey ?? workspaceScopeKey(session?.header?.cwd ?? session?.cwd) ?? null;
    const ep = episode ?? episodeIdForSession(sid);
    const observed = [];
    const instances = new Map(); // kind → { id, descriptor, object|null }
    let disposed = false;

    const info = { sessionId: sid, scopeKey: scope, episode: ep };

    function describeProvider(kind, d) {
      return {
        id: d.id,
        version: d.version,
        title: d.title,
        form: typeof d.createSession === "function" ? "session" : "run",
      };
    }

    /** 当前选中的 provider；选择变了会 dispose 旧会话对象并重建。 */
    function providerSession(kind) {
      const cfg = cfgNow();
      const sel = selectionOf(cfg);
      const id = sel?.[kind] ?? null;
      const current = instances.get(kind) ?? null;
      if (!id) {
        if (current) { disposeEntry(current); instances.delete(kind); }
        return null;
      }
      const d = descriptorOf(kind, id);
      if (!d || typeof d.createSession !== "function") {
        if (current) { disposeEntry(current); instances.delete(kind); }
        return null;
      }
      if (current && current.id === id && current.descriptor === d) return current.object ? current : null;
      if (current) { disposeEntry(current); instances.delete(kind); }
      let object = null;
      const jobs = createJobBag({ logger: basePorts.logger, timers: basePorts.timers ?? null });
      try {
        object = d.createSession({
          sessionId: sid,
          scopeKey: scope,
          episode: ep,
          settings: settingsOf(cfg, kind, d),
          config: cfg,
          clock: basePorts.clock,
          now: () => basePorts.clock.now(),
          logger: basePorts.logger,
          state: namespacedState(basePorts.state, `cap:${kind}:${id}:${sid}:`),
          store: basePorts.store,
          protocols: basePorts.protocols,
          claimValidity: basePorts.claimValidity,
          model: modelPortFor(basePorts, kind),
          embedding: basePorts.embedding,
          rerank: basePorts.rerank,
          session,
          jobs,
        });
      } catch (error) {
        basePorts.logger.warn(`provider ${kind}/${id} createSession failed`, { error: String(error?.message ?? error) });
      }
      if (object !== null && object !== undefined) {
        const check = validateProviderSession(kind, object);
        if (!check.ok) {
          basePorts.logger.warn(`provider ${kind}/${id} session invalid`, { error: check.errors[0]?.message });
          safeDispose(object);
          jobs.clear();
          object = null;
        }
      } else {
        object = null;
      }
      if (object === null) jobs.clear();
      const entry = { id, descriptor: d, object, jobs };
      instances.set(kind, entry);
      return object ? entry : null;
    }

    /** 给 engine 用的 registry 代理：对象形态 provider 被包装成 run，其余原样。 */
    function selectForEngine(kind, id) {
      const def = registry.select(kind, id);
      if (!def || typeof def.createSession !== "function") return def;
      const method = kind === "compression" ? "compress" : kind === "memory" ? "recall" : "extract";
      return {
        ...def,
        run: async (input) => {
          const ps = providerSession(kind);
          if (ps && ps.id === id && typeof ps.object?.[method] === "function") return await ps.object[method](input);
          if (typeof def.run === "function") return await def.run(input);
          throw new Error(`provider ${kind}/${id} 的 createSession 会话没有 ${method}()，也没有 run()`);
        },
      };
    }

    const sessionRegistry = {
      select(kind, id) {
        return selectForEngine(kind, id);
      },
      get: (...args) => (typeof registry.get === "function" ? registry.get(...args) : null),
      list: (...args) => (typeof registry.list === "function" ? registry.list(...args) : []),
      ids: (...args) => (typeof registry.ids === "function" ? registry.ids(...args) : []),
      register: (...args) => (typeof registry.register === "function" ? registry.register(...args) : null),
      unregister: (...args) => (typeof registry.unregister === "function" ? registry.unregister(...args) : false),
    };

    const engine = createContextForgeEngine({
      registry: sessionRegistry,
      config,
      ports: basePorts,
      ...extraEngineOptions,
    });

    // ── 会话数据视图 ──────────────────────────────────────────────
    function liveEvents() {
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

    function currentEvents(events) {
      if (Array.isArray(events)) return events;
      const live = liveEvents();
      if (observed.length === 0) return live;
      const seen = new Set(live.map((e) => e?.seq).filter(Number.isInteger));
      const extra = observed.filter((e) => !Number.isInteger(e?.seq) || !seen.has(e.seq));
      return [...live, ...extra];
    }

    function snapshot() {
      return Object.freeze({
        sessionId: sid,
        scopeKey: scope,
        episode: ep,
        events: currentEvents().slice(),
        compression: selectionOf(cfgNow())?.compression ? describeProvider("compression", descriptorOf("compression", selectionOf(cfgNow()).compression) ?? { id: selectionOf(cfgNow()).compression, version: null, title: "" }) : null,
        memory: selectionOf(cfgNow())?.memory ? describeProvider("memory", descriptorOf("memory", selectionOf(cfgNow()).memory) ?? { id: selectionOf(cfgNow()).memory, version: null, title: "" }) : null,
      });
    }

    // ── 生命周期钩子调用 ───────────────────────────────────────────
    async function callHook(kind, method, input) {
      const ps = providerSession(kind);
      if (!ps || typeof ps.object?.[method] !== "function") return { ran: false };
      try {
        await ps.object[method](input);
        return { ran: true };
      } catch (error) {
        basePorts.logger.warn(`provider ${kind}/${ps.id} ${method} failed`, { error: String(error?.message ?? error) });
        return { ran: true, error: String(error?.message ?? error) };
      }
    }

    // ── observe：事件进入会话上下文 + 转发 provider 的 observe 钩子 ──
    async function observe(eventOrEvents) {
      if (disposed) return { ok: false, error: "session disposed" };
      const batch = Array.isArray(eventOrEvents) ? eventOrEvents : [eventOrEvents];
      const results = {};
      for (const event of batch) {
        if (event !== undefined && event !== null) observed.push(event);
        for (const kind of ["compression", "memory"]) {
          const ps = providerSession(kind);
          if (ps && typeof ps.object?.observe === "function") {
            try {
              await ps.object.observe(event);
            } catch (error) {
              basePorts.logger.warn(`provider ${kind}/${ps.id} observe failed`, { error: String(error?.message ?? error) });
            }
          }
        }
      }
      results.observed = batch.filter((e) => e !== undefined && e !== null).length;
      return { ok: true, ...results };
    }

    // ── 压缩侧 ────────────────────────────────────────────────────
    async function compressionBeforeStep(input = {}) {
      if (disposed) return { ok: false, error: "session disposed" };
      const evs = currentEvents(input.events);
      const cfg = cfgNow();
      const cps = providerSession("compression");
      if (cps && typeof cps.object?.shouldCompress === "function") {
        try {
          const decision = await cps.object.shouldCompress({
            events: evs,
            usage: input.usage ?? null,
            policy: cfg.autoPolicy ?? null,
            settings: settingsOf(cfg, "compression", cps.descriptor),
            now: basePorts.clock.now(),
          });
          if (decision && decision.due === false) {
            return { ok: false, ran: false, reason: "not-due", reasons: Array.isArray(decision.reasons) ? decision.reasons : [] };
          }
        } catch (error) {
          basePorts.logger.warn(`provider compression/${cps.id} shouldCompress failed`, { error: String(error?.message ?? error) });
          /* 失败时退回 engine 的策略判定（不吞掉本轮压缩） */
        }
      }
      return engine.beforeModelStep({
        sessionId: sid,
        session,
        events: evs,
        usage: input.usage,
        selection: input.selection,
        policy: input.policy,
        keepRecentTurns: input.keepRecentTurns,
        timeoutMs: input.timeoutMs,
        graph: input.graph,
        settings: input.settings,
      });
    }

    async function compressionCompress(input = {}) {
      if (disposed) return { ok: false, error: "session disposed" };
      const evs = currentEvents(input.events);
      const windowTokens = input.windowTokens ?? input.usage?.windowTokens;
      return engine.compressNow({
        sessionId: sid,
        session,
        events: evs,
        windowTokens,
        selection: input.selection,
        keepRecentTurns: input.keepRecentTurns,
        timeoutMs: input.timeoutMs,
        graph: input.graph,
        settings: input.settings,
      });
    }

    async function compressionReinject(input = {}) {
      if (disposed) return { ok: false, injections: [], dropped: [], errors: [] };
      const ps = providerSession("compression");
      if (!ps || typeof ps.object?.reinject !== "function") return { ok: true, injections: [], dropped: [], errors: [] };
      let raw = [];
      try {
        raw = await ps.object.reinject({
          events: currentEvents(input.events),
          compression: input.compression ?? null,
          now: basePorts.clock.now(),
          ...input,
        });
      } catch (error) {
        basePorts.logger.warn(`provider compression/${ps.id} reinject failed`, { error: String(error?.message ?? error) });
        return { ok: false, injections: [], dropped: [], errors: [{ path: "", code: "injection/invalid", message: String(error?.message ?? error) }] };
      }
      const merged = mergeInjections(normalizeContributions(raw), { budgetTokens: input.budgetTokens ?? null });
      return merged;
    }

    // ── 记忆侧 ────────────────────────────────────────────────────
    async function memoryRecall(input = {}) {
      if (disposed) return { ok: false, skipped: "disposed" };
      return engine.recall({
        sessionId: sid,
        claims: input.claims ?? null,
        query: input.query,
        scopeKey: input.scopeKey ?? scope,
        policy: input.policy ?? null,
        injectedIds: input.injectedIds ?? null,
        now: input.now ?? null,
        claimValidity: input.claimValidity ?? basePorts.claimValidity ?? null,
        graph: input.graph ?? null,
      });
    }

    async function memoryExtract(input = {}) {
      if (disposed) return { ok: false, error: "session disposed" };
      return engine.extract({
        sessionId: sid,
        events: currentEvents(input.events),
        scopeKey: input.scopeKey ?? scope,
        providerId: input.providerId ?? null,
        limit: input.limit ?? 12,
        episode: input.episode ?? ep,
        write: input.write ?? null,
        store: input.store ?? null,
      });
    }

    async function memoryInject(recallOutcome, input = {}) {
      if (disposed) return { ok: false, injections: [], dropped: [], errors: [] };
      const ps = providerSession("memory");
      let raw = [];
      if (ps && typeof ps.object?.inject === "function") {
        try {
          raw = await ps.object.inject(recallOutcome, { query: input.query ?? null, scopeKey: input.scopeKey ?? scope, now: basePorts.clock.now(), ...input });
        } catch (error) {
          basePorts.logger.warn(`provider memory/${ps.id} inject failed`, { error: String(error?.message ?? error) });
          return { ok: false, injections: [], dropped: [], errors: [{ path: "", code: "injection/invalid", message: String(error?.message ?? error) }] };
        }
      } else {
        // 简单形态（run）provider：用通用默认渲染，让任何记忆算法都能拿到标准 Injection。
        const built = buildRecallInjection(recallOutcome, {
          scopeKey: input.scopeKey ?? scope,
          ...(Number.isInteger(input.priority) ? { priority: input.priority } : {}),
          ...(Number.isInteger(input.tokens) ? { tokens: input.tokens } : {}),
        });
        raw = built ? [built] : [];
      }
      return mergeInjections(normalizeContributions(raw), { budgetTokens: input.budgetTokens ?? null });
    }

    /**
     * 调用 memory provider 会话上的可选钩子（refresh / consolidate）。由调用方按需触发；
     * SDK 不在 beforeStep/turnEnd 里自动调用（何时整理/重建索引属于调用方/宿主策略）。
     * @param {"refresh"|"consolidate"} method
     */
    async function memoryHook(method, input = {}) {
      if (disposed) return { ok: false, called: false, error: "session disposed" };
      const ps = providerSession("memory");
      if (!ps || typeof ps.object?.[method] !== "function") {
        return { ok: true, called: false, skipped: `no-${method}`, result: null };
      }
      try {
        const result = await ps.object[method]({ sessionId: sid, scopeKey: scope, episode: ep, now: basePorts.clock.now(), ...input });
        return { ok: true, called: true, result: result ?? null };
      } catch (error) {
        basePorts.logger.warn(`provider memory/${ps.id} ${method} failed`, { error: String(error?.message ?? error) });
        return { ok: false, called: true, error: String(error?.message ?? error), result: null };
      }
    }

    // ── 跨算法协同协议：roots / settled / budget（v2.2） ──────────────
    // 形状校验在 contract/protocols.mjs；持久化在 ports.protocols（默认走 state 的 cap: 空间）。
    // 这里只提供统一的读写入口与结构化结果；何时写、何时读是算法/宿主策略。
    function protocolStore() {
      const port = basePorts.protocols;
      return port && typeof port.get === "function" && typeof port.set === "function" ? port : null;
    }

    /** 读取某归属方的协议预算（compact / memory）；没有/非法/读失败都当作“不设上限”。 */
    function protocolBudgetCap(owner) {
      const port = protocolStore();
      if (!port) return null;
      try {
        const value = port.get("budget", owner);
        if (!value) return null;
        const check = validateProtocol("budget", value);
        return check.ok && Number.isInteger(value.stepCapTokens) && value.stepCapTokens > 0 ? value.stepCapTokens : null;
      } catch {
        return null;
      }
    }

    function protocolRead(kind, key = null) {
      const port = protocolStore();
      if (!port) return { ok: false, error: "no-protocol-port" };
      let value;
      try {
        value = port.get(kind, key);
      } catch (error) {
        basePorts.logger.warn(`protocols get ${kind} failed`, { error: String(error?.message ?? error) });
        return { ok: false, error: "read-failed" };
      }
      if (value === null || value === undefined) return { ok: true, value: null };
      const check = validateProtocol(kind, value);
      if (!check.ok) return { ok: false, error: "invalid", errors: check.errors };
      return { ok: true, value };
    }

    function protocolWrite(kind, value) {
      const check = validateProtocol(kind, value);
      if (!check.ok) return { ok: false, error: "invalid", errors: check.errors };
      const port = protocolStore();
      if (!port) return { ok: false, error: "no-protocol-port" };
      let saved;
      try {
        saved = port.set(kind, value);
      } catch (error) {
        basePorts.logger.warn(`protocols set ${kind} failed`, { error: String(error?.message ?? error) });
        saved = false;
      }
      if (saved === false || saved === null || saved === undefined) {
        return { ok: false, error: "write-failed", errors: [{ path: "", code: "storage/write-failed", message: `protocol ${kind} could not be saved` }] };
      }
      return { ok: true, [kind]: value };
    }

    function protocolList(kind) {
      const port = protocolStore();
      if (!port || typeof port.list !== "function") return { ok: false, error: "no-protocol-port" };
      let raw;
      try {
        raw = port.list(kind);
      } catch (error) {
        basePorts.logger.warn(`protocols list ${kind} failed`, { error: String(error?.message ?? error) });
        return { ok: false, error: "read-failed" };
      }
      const list = Array.isArray(raw) ? raw : [];
      for (const item of list) {
        const check = validateProtocol(kind, item);
        if (!check.ok) return { ok: false, error: "invalid", errors: check.errors };
      }
      return { ok: true, [kind]: list };
    }

    function makeProtocol(kind, input) {
      try {
        if (kind === "roots") return makeRoots(input, { now: basePorts.clock.now() });
        if (kind === "settled") return makeSettled(input, { now: basePorts.clock.now() });
        if (kind === "budget") return makeBudget(input, { now: basePorts.clock.now() });
      } catch (error) {
        return { __error: { ok: false, error: "invalid", errors: [{ path: String(error?.path ?? ""), code: String(error?.code ?? "contract/unknown-shape"), message: String(error?.message ?? error) }] } };
      }
      return { __error: { ok: false, error: "unknown-kind" } };
    }

    const protocols = Object.freeze({
      roots: Object.freeze({
        get() {
          const read = protocolRead("roots");
          if (!read.ok) return read;
          return { ok: true, roots: read.value };
        },
        set(input = {}) {
          const built = makeProtocol("roots", input);
          if (built?.__error) return built.__error;
          return protocolWrite("roots", built);
        },
      }),
      settled: Object.freeze({
        get(edgeId) {
          if (typeof edgeId !== "string" || edgeId === "") {
            return { ok: false, error: "invalid", errors: [{ path: "edgeId", code: "settled/edgeId", message: "edgeId must be a non-empty string" }] };
          }
          const read = protocolRead("settled", edgeId);
          if (!read.ok) return read;
          return { ok: true, settled: read.value };
        },
        list() {
          return protocolList("settled");
        },
        set(input = {}) {
          const built = makeProtocol("settled", input);
          if (built?.__error) return built.__error;
          return protocolWrite("settled", built);
        },
      }),
      budget: Object.freeze({
        get(owner) {
          if (typeof owner !== "string" || owner === "") {
            return { ok: false, error: "invalid", errors: [{ path: "owner", code: "budget/owner", message: "owner must be a non-empty string" }] };
          }
          const read = protocolRead("budget", owner);
          if (!read.ok) return read;
          return { ok: true, budget: read.value };
        },
        list() {
          return protocolList("budget");
        },
        set(input = {}) {
          const built = makeProtocol("budget", input);
          if (built?.__error) return built.__error;
          return protocolWrite("budget", built);
        },
      }),
    });

    // ── 核心记忆（pinned）候选：不依赖 query；只看 pinned + 可见 scope + 可召回状态 + 有效期 ──
    function collectPinnedClaims(input, policy) {
      if (!policy.pinnedEnabled) return [];
      let list = Array.isArray(input.claims) ? input.claims : null;
      if (!list) {
        try {
          const loaded = basePorts.store && typeof basePorts.store.read === "function" ? basePorts.store.read() : null;
          if (loaded && loaded.ok === true && Array.isArray(loaded.claims)) list = loaded.claims;
        } catch {
          list = null;
        }
      }
      if (!Array.isArray(list)) return [];
      const dir = baseDirFromScope(scope);
      const now = basePorts.clock.now();
      const custom = typeof basePorts.claimValidity === "function"
        ? basePorts.claimValidity
        : basePorts.claimValidity && typeof basePorts.claimValidity.check === "function"
          ? basePorts.claimValidity.check
          : null;
      const valid = (claim) => {
        try {
          if (custom) {
            const r = custom(claim, { baseDir: dir, scopeKey: scope, now });
            if (r === false || (r && typeof r === "object" && (r.ok === false || r.valid === false))) return false;
            return true;
          }
          return checkClaimValidity(claim, { baseDir: dir, now });
        } catch {
          return true;
        }
      };
      return list
        .filter((claim) => {
          if (!claim || typeof claim !== "object" || claim.pinned !== true) return false;
          if (scope && !isScopeVisible(claim.scopeKey, scope)) return false;
          const state = claim.state ?? "observed";
          if (state !== "observed" && state !== "candidate" && state !== "semantic") return false;
          return valid(claim);
        })
        .sort((a, b) => {
          const ta = Number(a?._store?.pinnedAt ?? 0) || 0;
          const tb = Number(b?._store?.pinnedAt ?? 0) || 0;
          if (ta !== tb) return tb - ta;
          return String(a.id ?? "").localeCompare(String(b.id ?? ""));
        });
    }

    // ── 步前流水线：压缩一步 → 压缩重注入 → 核心记忆注入 → 记忆召回 → 记忆注入 → 合并 ──
    async function beforeStep(input = {}) {
      if (disposed) return { ok: false, error: "session disposed" };
      const compression = await compressionBeforeStep(input);
      // budget 协议（v2.2）：显式入参优先，否则用 owner=compact/memory 的协议预算作为各自注入上限；
      // 两侧都还没有协议预算时保持旧行为（不设限），最终仍由 injectionBudgetTokens 做总预算截断。
      const reinjectBudget = input.reinjectBudgetTokens ?? protocolBudgetCap("compact");
      const recallBudget = input.recallBudgetTokens ?? protocolBudgetCap("memory");
      const recallPolicy = normalizeRecallPolicy(input.recallPolicy ?? null);
      const pinnedClaims = collectPinnedClaims(input, recallPolicy);
      const pinnedInjection = buildPinnedInjection(pinnedClaims, {
        scopeKey: input.scopeKey ?? scope,
        budgetTokens: recallPolicy.pinnedBudgetTokens,
        limit: recallPolicy.pinnedLimit,
      });
      const pinnedIds = new Set(pinnedInjection ? pinnedInjection.message.source.claimIds : []);
      const compressionInjections = compression?.ok ? await compressionReinject({ events: input.events, compression, budgetTokens: reinjectBudget }) : { injections: [], dropped: [], errors: [] };
      let recall = null;
      let memoryInjections = { injections: [], dropped: [], errors: [] };
      if (typeof input.query === "string" && input.query.trim() !== "") {
        recall = await memoryRecall({
          query: input.query,
          claims: input.claims,
          policy: input.recallPolicy,
          scopeKey: input.scopeKey,
          claimValidity: input.claimValidity,
          graph: input.graph,
        });
        // 核心记忆已注入的 claim 不再在召回里重复出现。
        if (pinnedIds.size > 0 && recall?.ok && Array.isArray(recall.hits)) {
          const hits = recall.hits.filter((hit) => !pinnedIds.has(String(hit?.claimId ?? "")));
          if (hits.length !== recall.hits.length) {
            recall = { ...recall, hits, ...(recall.result && typeof recall.result === "object" ? { result: { ...recall.result, hits } } : {}) };
          }
        }
        if (recall?.ok && Array.isArray(recall.hits) && recall.hits.length > 0) {
          memoryInjections = await memoryInject(recall, { query: input.query, scopeKey: input.scopeKey, priority: input.recallPriority, budgetTokens: recallBudget });
        }
      }
      const allRaw = [...(compressionInjections.injections ?? []), ...(pinnedInjection ? [pinnedInjection] : []), ...(memoryInjections.injections ?? [])];
      const merged = mergeInjections(allRaw, { budgetTokens: input.injectionBudgetTokens ?? null });
      return {
        ok: true,
        compression,
        recall,
        pinned: pinnedInjection ? { claimIds: [...pinnedIds] } : null,
        injections: merged.injections,
        injectionTokens: merged.tokensEstimate,
        droppedInjections: [...(compressionInjections.dropped ?? []), ...(memoryInjections.dropped ?? []), ...merged.dropped],
        errors: [...(compressionInjections.errors ?? []), ...(memoryInjections.errors ?? []), ...merged.errors],
      };
    }

    async function turnEnd(input = {}) {
      if (disposed) return { ok: false, error: "session disposed" };
      const evs = currentEvents(input.events);
      const results = {};
      for (const kind of ["compression", "memory"]) results[kind] = await callHook(kind, "turnEnd", { events: evs, now: basePorts.clock.now(), ...input });
      return { ok: true, results };
    }

    async function lifecyclePhase(method, input = {}) {
      if (disposed) return { ok: false, error: "session disposed" };
      const results = {};
      for (const kind of ["compression", "memory"]) results[kind] = await callHook(kind, method, { sessionId: sid, scopeKey: scope, episode: ep, now: basePorts.clock.now(), ...input });
      return { ok: true, results };
    }

    function dispose() {
      if (disposed) return { ok: true, already: true };
      disposed = true;
      for (const [kind, entry] of instances) {
        disposeEntry(entry);
      }
      instances.clear();
      observed.length = 0;
      return { ok: true };
    }

    function reset() {
      const removed = engine.resetSession({ sessionId: sid });
      for (const [, entry] of instances) disposeEntry(entry);
      instances.clear();
      observed.length = 0;
      // 清对象形态 provider 的命名空间状态（state.keys 可用时）
      try {
        if (typeof basePorts.state.keys === "function" && typeof basePorts.state.remove === "function") {
          for (const key of basePorts.state.keys()) {
            if (typeof key === "string" && key.startsWith("cap:") && key.includes(`:${sid}:`)) {
              try {
                if (basePorts.state.remove(key)) removed.push(key);
              } catch {
                /* ignore */
              }
            }
          }
        }
      } catch {
        /* ignore */
      }
      return removed;
    }

    const compression = Object.freeze({
      beforeStep: compressionBeforeStep,
      compress: compressionCompress,
      reinject: compressionReinject,
    });
    const memory = Object.freeze({
      recall: memoryRecall,
      extract: memoryExtract,
      inject: memoryInject,
      refresh: (input = {}) => memoryHook("refresh", input),
      consolidate: (input = {}) => memoryHook("consolidate", input),
    });

    return Object.freeze({
      sessionId: sid,
      scopeKey: scope,
      episode: ep,
      engine,
      compression,
      memory,
      protocols,
      snapshot,
      observe,
      beforeStep,
      turnEnd,
      idle: (input = {}) => lifecyclePhase("idle", input),
      archive: (input = {}) => lifecyclePhase("archive", input),
      dispose,
      reset,
    });
  }

  return Object.freeze({ openSession, selection: () => selectionOf(cfgNow()), config: cfgNow });
}

/** 便捷入口：开一个会话。 */
export function openSession(input = {}) {
  const { registry, config = null, ports = null, engineOptions = null, ...sessionInput } = input;
  return createSessionRuntime({ registry, config, ports, engineOptions }).openSession(sessionInput);
}

/**
 * 每会话 SessionContext 缓存（宿主适配层用）：同一个 sessionId + 同一个会话对象 → 同一个 SessionContext
 *（对象形态 provider 的跨步状态住在里面）；会话对象变了重建；超过 max 淘汰最老的并 dispose。
 * @param {{openSession:Function}} runtime
 * @param {{max?:number}} [options]
 */
export function createSessionCache(runtime, { max = 64 } = {}) {
  if (!runtime || typeof runtime.openSession !== "function") throw new Error("createSessionCache: 需要 runtime.openSession");
  /** @type {Map<string, {session:any, ctx:any}>} */
  const entries = new Map();
  function evictOldest() {
    const oldest = entries.keys().next().value;
    const entry = entries.get(oldest);
    try { entry?.ctx?.dispose(); } catch { /* ignore */ }
    entries.delete(oldest);
  }
  return Object.freeze({
    get({ sessionId = "", session = null, scopeKey = null, episode = null } = {}) {
      const sid = String(sessionId || session?.id || "");
      const cached = entries.get(sid);
      if (cached && cached.session === session) return cached.ctx;
      if (cached) {
        try { cached.ctx.dispose(); } catch { /* ignore */ }
        entries.delete(sid);
      }
      const ctx = runtime.openSession({ sessionId: sid, session, scopeKey, episode });
      if (Number.isInteger(max) && max > 0 && entries.size >= max) evictOldest();
      entries.set(sid, { session, ctx });
      return ctx;
    },
    /** 已存在的会话上下文（不新建）；会话对象不同则视为没有。 */
    peek({ sessionId = "", session = null } = {}) {
      const sid = String(sessionId || session?.id || "");
      const cached = entries.get(sid);
      if (!cached) return null;
      if (session !== null && session !== undefined && cached.session !== session) return null;
      return cached.ctx;
    },
    /** 释放并移除一个会话上下文（agent/created clear / disposed 用）。 */
    evict(sessionId = "") {
      const sid = String(sessionId ?? "");
      const entry = entries.get(sid);
      if (!entry) return false;
      try { entry.ctx.dispose(); } catch { /* ignore */ }
      return entries.delete(sid);
    },
    dispose() {
      for (const entry of entries.values()) {
        try { entry.ctx.dispose(); } catch { /* ignore */ }
      }
      entries.clear();
      return true;
    },
    size: () => entries.size,
  });
}

export default { createSessionRuntime, openSession, createSessionCache, buildRecallInjection, buildPinnedInjection };
