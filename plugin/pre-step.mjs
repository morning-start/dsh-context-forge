/**
 * plugin/pre-step.mjs —— DSH `agent/pre-step` 的统一接线（v2.2）。
 *
 * 旧实现把「自动压缩」与「召回注入」拆成两个独立的 pre-step 监听器：
 *   · auto-hook 只调 compression.beforeStep，压缩的 reinject 结果没接进 decision；
 *   · recall-inject 自己再调 memory.recall / memory.inject，只取第一条注入。
 * 这样 SessionContext.beforeStep 的完整流水线（压缩 → 压缩重注入 → 召回 → 记忆注入 → 合并）
 * 在真实宿主里并没有真正跑起来。
 *
 * 本适配器是**唯一**的 pre-step 入口：调一次 `SessionContext.beforeStep`，把合并后的所有
 * Injection 按 placement 插入 `decision.messages`，并继续写召回诊断文件。
 * 「谁在什么时候压缩 / 召回 / 注入」由 SDK 流程决定；这里只做：
 *   · 从 DSH payload 读 session / usage / 本步真人 query；
 *   · 把宿主事件、配置（selection / autoPolicy / recall policy）翻译成领域方法入参；
 *   · 按 placement 插入消息；
 *   · 把结果映射回现有的 recall-last / recall/<sid> 诊断文件。
 */
import { createSessionCache, createSessionRuntime } from "@morning-start/dsh-context-forge-sdk/flows/session.mjs";
import { readConfigObject } from "./paths.mjs";
import { readSessionGraph } from "./compress-core.mjs";
import { readUsageFromHost } from "./auto-hook.mjs";
import { lastUserQuery, readRecallPolicy, recordRecallOutcome } from "./recall-inject.mjs";
import { createHostStatePort } from "./state-port.mjs";
import { readClaimsFromStore } from "./claim-store.mjs";
import { memoryStoreRoot } from "./memory-store.mjs";

/**
 * 把合并后的 Injection 按 placement 插进本步新认领消息（不修改原数组）。
 * placement 语义由宿主决定：prepend 放到最前，after-claimed 放在最后一条 claimed 之后
 * （找不到 claimed 时放到末尾），append 放到最后。
 *
 * @param {any[]} messages
 * @param {any[]|null} claimed
 * @param {any[]} injections
 */
export function applyInjections(messages, claimed, injections) {
  const base = Array.isArray(messages) ? messages.slice() : [];
  const list = Array.isArray(injections) ? injections : [];
  if (list.length === 0) return messages;
  const prepend = [];
  const after = [];
  const append = [];
  for (const inj of list) {
    const message = inj?.message;
    if (!message || typeof message !== "object") continue;
    const placement = inj.placement ?? "append";
    if (placement === "prepend") prepend.push(message);
    else if (placement === "after-claimed") after.push(message);
    else append.push(message);
  }
  let out = base;
  if (after.length > 0) {
    const set = new Set(Array.isArray(claimed) ? claimed.filter((m) => m && typeof m === "object") : []);
    let lastClaimed = -1;
    for (let i = 0; i < out.length; i += 1) if (set.has(out[i])) lastClaimed = i;
    const at = lastClaimed >= 0 ? lastClaimed + 1 : out.length;
    out = [...out.slice(0, at), ...after, ...out.slice(at)];
  }
  if (prepend.length > 0) out = [...prepend, ...out];
  if (append.length > 0) out = [...out, ...append];
  return out;
}

/**
 * @param {{home:string, registry:any, ctx?:any, readUsage?:(payload:any)=>any, now?:()=>number,
 *          onCompressed?:(sessionId:string)=>any, sessionCache?:any}} deps
 * @returns {(payload:any, next:()=>Promise<any>)=>Promise<any>}
 */
export function createPreStep({ home, registry, ctx = null, readUsage, now = () => Date.now(), onCompressed = null, sessionCache = null } = {}) {
  const usageReader = typeof readUsage === "function" ? readUsage : (payload) => readUsageFromHost(ctx, payload);
  const ownsCache = !(sessionCache && typeof sessionCache.get === "function");
  const runtime = ownsCache
    ? createSessionRuntime({
        registry,
        config: () => readConfigObject(home) ?? {},
        ports: {
          clock: { now },
          state: createHostStatePort({ home }),
          store: { read: () => readClaimsFromStore(memoryStoreRoot(home)) },
        },
        engineOptions: { readGraph: (sessionId) => readSessionGraph(home, sessionId) },
      })
    : null;
  const sessions = ownsCache ? createSessionCache(runtime) : sessionCache;

  async function preStep(payload, next) {
    const decision = await next();
    try {
      if (!decision || decision.kind !== "enter" || !Array.isArray(decision.messages)) return decision;
      const session = payload?.agent?.session;
      const sessionId = String(payload?.agent?.id ?? session?.id ?? "");
      if (!sessionId) return decision;

      let events = null;
      try {
        if (typeof session?.snapshotEvents === "function") events = session.snapshotEvents();
      } catch {
        events = null;
      }
      let usage = null;
      try {
        usage = usageReader(payload);
      } catch {
        usage = null;
      }
      const claimed = Array.isArray(payload?.messages) ? payload.messages : null;
      const query = lastUserQuery(claimed) || lastUserQuery(decision.messages);
      const policy = readRecallPolicy(home);
      const started = now();
      let graph = null;
      try {
        graph = readSessionGraph(home, sessionId);
      } catch {
        graph = null;
      }

      // 统一流水线：usage 缺失时压缩返回 usage-unavailable，但召回仍照常运行（与旧链一致）。
      const sessionCtx = sessions.get({ sessionId, session });
      const step = await sessionCtx.beforeStep({
        events: Array.isArray(events) ? events : [],
        usage: usage && Number.isFinite(usage.promptTokens) && Number.isFinite(usage.windowTokens) ? usage : null,
        query: query && policy.enabled ? query : "",
        recallPolicy: policy,
        graph,
      });

      if (step?.compression?.ok && step.compression.ran) {
        try { if (typeof onCompressed === "function") onCompressed(sessionId); } catch { /* ignore */ }
      }

      if (query && policy.enabled && step?.recall) {
        recordRecallOutcome({
          home,
          sessionId,
          outcome: step.recall,
          query,
          scopeKey: sessionCtx.scopeKey,
          policy,
          elapsedMs: Math.max(0, now() - started),
          at: now(),
        });
      }

      const injections = Array.isArray(step?.injections) ? step.injections : [];
      if (injections.length === 0) return decision;
      const messages = applyInjections(decision.messages, claimed, injections);
      return { ...decision, messages };
    } catch {
      return decision;
    }
  }

  preStep.dispose = () => {
    if (ownsCache) sessions.dispose();
    return true;
  };
  return preStep;
}

export default { createPreStep, applyInjections };
