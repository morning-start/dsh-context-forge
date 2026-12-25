/**
 * plugin/auto-hook.mjs —— DSH `agent/pre-step` 适配器（自动压缩）。
 *
 * 编排已下沉到 SDK 独立半 `@morning-start/dsh-context-forge-sdk/flows/create-engine.mjs`
 * （beforeModelStep：usage → tick/observe → 策略判定 → attemptCompression → recordAutoRun → 状态记账；
 *   compressNow：手动压缩一次，不看阈值/开关/模型闸门）。本文件只做 DSH 适配：
 *   · 读 `payload.agent.session` 与 `ctx.tokenMeter.contextPressure` 的真实 usage；
 *   · 读 `<home>/context-forge.json` 的 selection / autoPolicy / algorithmSettings（每次调用时读，热更新生效）；
 *   · 把流程状态映射回 `<home>/context-forge/auto/<sid>.json` 的既有布局；
 *   · 传 readSessionGraph（棋谱 sidecar）与默认区间规划器。
 *
 * 已核对的宿主契约（DSH 0.3.0-rc.4）：
 *   `agent/pre-step` 是 waterfall，`next()` 的 `decision.messages` 只是本步新认领的消息；
 *   真正替换历史是 `session.append('user/message', digestMessage, { surfaceOp: { op:'replace', startSeq, endSeq },
 *   sourceEventSeqs: [...shadowedSeqs] })`。usage 读不到就不压、不猜；任何异常原样返回 next() 的 decision。
 */
import fs from "node:fs";

import { resolveAutoPolicy } from "@morning-start/dsh-context-forge-sdk/flows/create-engine.mjs";
import { createSessionCache, createSessionRuntime } from "@morning-start/dsh-context-forge-sdk/flows/session.mjs";
import { effectiveSelection } from "@morning-start/dsh-context-forge-sdk/contract/catalog.mjs";
import { loadAutoState, saveAutoState, autoStatePath, initialState, safeSessionId } from "./auto-state.mjs";
import { readConfigObject } from "./paths.mjs";
import { readSessionGraph } from "./compress-core.mjs";

/**
 * 配置文件里的自动策略；partial 与默认合并后校验；缺/坏 → 默认（开启）。
 * @param {string} home
 */
export function readAutoPolicy(home) {
  const cfg = readConfigObject(home);
  return resolveAutoPolicy(cfg?.autoPolicy ?? null);
}

/** 选择：复用设置页保存的；非法→默认。 @param {string} home @param {any} registry */
export function readSelection(home, registry) {
  const cfg = readConfigObject(home);
  return effectiveSelection(registry, cfg?.selection ?? null).selection;
}

/** 从宿主 tokenMeter 读真实 usage；没有就 null。 */
export function readUsageFromHost(ctx, payload) {
  try {
    const meter = (typeof ctx?.get === "function" ? ctx.get("tokenMeter") : undefined) ?? ctx?.tokenMeter;
    const session = payload?.agent?.session;
    if (!meter || typeof meter.contextPressure !== "function" || !session) return null;
    const p = meter.contextPressure(session) ?? {};
    const promptTokens = Number(p.pressureTokens);
    const windowTokens = Number(p.contextWindow);
    if (!Number.isFinite(promptTokens) || promptTokens <= 0 || !Number.isFinite(windowTokens) || windowTokens <= 0) return null;
    return { promptTokens, windowTokens };
  } catch {
    return null;
  }
}

/** 把流程的 state 端口映射回宿主既有状态文件布局：key `auto:<sid>` → auto/<sid>.json。 */
function createAutoStatePort(home) {
  const idOf = (key) => (typeof key === "string" && key.startsWith("auto:") ? key.slice("auto:".length) : null);
  return {
    load(key) {
      const sid = idOf(key);
      if (sid === null) return null;
      try {
        return loadAutoState(home, sid);
      } catch {
        return null;
      }
    },
    save(key, value) {
      const sid = idOf(key);
      if (sid === null) return false;
      saveAutoState(home, sid, value);
      return true;
    },
    remove(key) {
      const sid = idOf(key);
      if (sid === null) return false;
      try {
        fs.rmSync(autoStatePath(home, sid), { force: true });
        return true;
      } catch {
        return false;
      }
    },
  };
}

/**
 * @param {{home:string, registry:any, ctx?:any, readUsage?:(payload:any)=>any, now?:()=>number, onCompressed?:(sessionId:string)=>any}} deps
 * @returns {((payload:any, next:()=>Promise<any>)=>Promise<any>) & {compressNow:(payload:any)=>Promise<any>}}
 */
export function createAutoPreStep({ home, registry, ctx = null, readUsage, now = () => Date.now(), onCompressed = null, sessionCache = null } = {}) {
  const usageReader = typeof readUsage === "function" ? readUsage : (payload) => readUsageFromHost(ctx, payload);
  // 领域服务（SDK openSession）：压缩生命周期的判定/状态/压缩/替换仍由 SDK 内 engine 执行；
  // 适配器只负责 DSH payload / usage / 配置 / 状态文件布局与事件翻译。
  const ownsCache = !(sessionCache && typeof sessionCache.get === "function");
  const runtime = ownsCache
    ? createSessionRuntime({
        registry,
        config: () => readConfigObject(home) ?? {},
        ports: { clock: { now }, state: createAutoStatePort(home) },
        engineOptions: { readGraph: (sessionId) => readSessionGraph(home, sessionId) },
      })
    : null;
  const sessions = ownsCache ? createSessionCache(runtime) : sessionCache;
  const sessionFor = (sessionId, session) => sessions.get({ sessionId, session });

  async function autoPreStep(payload, next) {
    const decision = await next();
    try {
      if (!decision || decision.kind !== "enter" || !Array.isArray(decision.messages)) return decision;

      const session = payload?.agent?.session;
      const sessionId = String(payload?.agent?.id ?? session?.id ?? "");
      if (!sessionId) return decision;

      // 1) 真实 usage —— 读不到就不压（不估）；既有约定：也不写状态
      const usage = usageReader(payload);
      if (!usage || !Number.isFinite(usage.promptTokens) || !Number.isFinite(usage.windowTokens) || usage.windowTokens <= 0) return decision;

      // 2) 事件（宿主 session 的已落盘事件；拿不到就不压 → 流程记 no-events）
      let events = null;
      try {
        if (typeof session?.snapshotEvents === "function") events = session.snapshotEvents();
      } catch {
        events = null;
      }

      // 3) SDK 领域服务：压缩一步（tick/observe → 策略判定 → 压缩 → 记账）
      const result = await sessionFor(sessionId, session).compression.beforeStep({
        events: Array.isArray(events) ? events : [],
        usage,
      });

      // v1.8：自动压缩成功 → 通知记忆自动触发器（压缩计数 +1；不影响压缩结果）
      if (result.ok && result.ran) {
        try { if (typeof onCompressed === "function") onCompressed(sessionId); } catch { /* ignore */ }
      }
      return decision;
    } catch {
      return decision;
    }
  }

  /**
   * C1 · 手动「立即压缩一次」：不过阈值/开关/模型闸门；仍走同一套算法校验、净省与替换；失败不改 surface。
   * @param {any} payload 形如 {agent:{id, session}}
   */
  async function compressNow(payload) {
    try {
      const session = payload?.agent?.session;
      const sessionId = String(payload?.agent?.id ?? session?.id ?? "");
      if (!session || !sessionId) return { ok: false, reason: "no-session", message: "没有当前会话" };
      const usage = usageReader(payload);
      if (!usage || !Number.isFinite(usage.promptTokens) || !usage.windowTokens) {
        return { ok: false, reason: "usage-unknown", message: "还没有请求用量记录（先完成一轮对话再试）" };
      }
      let events = null;
      try {
        if (typeof session.snapshotEvents === "function") events = session.snapshotEvents();
      } catch {
        events = null;
      }
      if (!Array.isArray(events) || events.length === 0) return { ok: false, reason: "no-events", message: "会话还没有事件" };
      return await sessionFor(sessionId, session).compression.compress({ events, windowTokens: usage.windowTokens });
    } catch (error) {
      return { ok: false, reason: "internal-error", error: String(error?.message ?? error) };
    }
  }

  autoPreStep.compressNow = compressNow;
  /** 插件卸载 / 测试清理：释放各会话的 SessionContext（对象形态 provider 的 dispose 会被调用）。 */
  autoPreStep.dispose = () => {
    if (ownsCache) sessions.dispose();
    return true;
  };
  return autoPreStep;
}

export default { createAutoPreStep, readAutoPolicy, readSelection, initialState, safeSessionId };
