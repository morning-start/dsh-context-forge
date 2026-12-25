/**
 * Host 半边（DSH bundle 入口）：注册设置页要用的 HTTP 接口 + 自动压缩钩子 + v1.8 记忆写侧自动触发。
 *   POST /context-forge/api  { action: "state" | "save" | "reset" | "extract", selection? }
 * 只读写 <DSH_HOME>/context-forge.json（旧名 compress-memory-container.json 一次性兼容读）；算法与契约全部来自本包的 algorithms/ 与 contract/。
 *
 * v1.8：除 `agent/pre-step` 的自动压缩外：
 *   · `agent/pre-step` 的第二监听器只给记忆自动触发的步数 +1（enter 时）
 *   · `agent/turn-stopping` → 记忆自动触发（距上次成功写入 10 轮 / 100 步 / 5 次压缩 任一达到；增量提取 → 过检 → 写 longmemory claim store）
 *   · `agent/disposed` → onSessionEnd 兜底
 *   · host 工具 `memory_extract_now`（agent 主动调用）→ 立即增量提取一次
 * v1.9（设计 12，自包含）：写库改成 plugin/claim-store.mjs（与 longmemory 同格式，不再依赖 dsh-gokifu-longmemory 包）；
 *   「记忆算法 · 读取（召回）」接入 `agent/pre-step`：用选中的 memory 算法召回 claims，作为一条带出处的 user 消息
 *   追加进 decision.messages（plugin/recall-inject.mjs；每会话按 claim 去重、预算/条数上限、按 scope 可见性）。
 * v1.9.3（SDK）：契约 + 内置算法合成 `@morning-start/dsh-context-forge-sdk`；本插件 `ctx.provide("contextForge", service)`
 *   把注册表暴露给第三方算法插件（SDK 的 defineAlgorithmPlugin 会调用它注册；同一 registry → 设置页/自动编排都生效）。
 * 任何监听器/工具注册失败都不影响插件加载与会话（只跳过那一项）。
 */
import os from "node:os";
import path from "node:path";

import { createProviderService, CONTEXT_FORGE_SERVICE } from "@morning-start/dsh-context-forge-sdk/index.mjs";
import { createSessionCache, createSessionRuntime } from "@morning-start/dsh-context-forge-sdk/flows/session.mjs";
import { REGISTRY } from "./algorithms/index.mjs";
import { createRoute } from "./plugin/route.mjs";
import { createAutoPreStep } from "./plugin/auto-hook.mjs";
import { createMemoryAuto } from "./plugin/memory-auto.mjs";
import { createAutoConsolidate } from "./plugin/auto-consolidate.mjs";
import { createPreStep } from "./plugin/pre-step.mjs";
import { createMemoryTools } from "./plugin/memory-tools.mjs";
import { createCompressTool } from "./plugin/compress-tool.mjs";
import { createRestoreTool } from "./plugin/context-restore.mjs";
import { registerForgeCommands } from "./plugin/commands.mjs";
import { createAgentCreatedHandler } from "./plugin/lifecycle.mjs";
import { createHostStatePort } from "./plugin/state-port.mjs";
import { createArchiveSignalHandler } from "./plugin/archive-signal.mjs";
import { createHostModelPorts } from "./plugin/model-port.mjs";
import { readConfigObject } from "./plugin/paths.mjs";
import { readSessionGraph } from "./plugin/compress-core.mjs";
import { readClaimsFromStore } from "./plugin/claim-store.mjs";
import { memoryStoreRoot } from "./plugin/memory-store.mjs";

export const name = "dsh-context-forge";
// tools 也声明（v1.9.8）：DSH 的 cordis 上下文只允许访问**已注入**的服务属性，未声明时读 ctx.tools 会抛
// "cannot get property \"tools\" without inject"。之前 inject 只有 webServer → 真机上 registerHook 在 ctx.tools
// 那一行抛错，被外层 catch 吞掉：4 个 host 工具与 contextForge 服务（在它后面）都没注册上。沙盒实测 /forge status
// 的「主机前提 tools ✗」暴露了它。现在声明 tools；三段注册各有自己的 try/catch，一段失败不影响其它段。
export const inject = ["webServer", "tools"];

export function apply(ctx) {
  const home = process.env.DSH_HOME || path.join(os.homedir(), ".dsh");
  const modelPorts = createHostModelPorts({ ctx, readConfig: () => readConfigObject(home) });
  const memoryAuto = createMemoryAuto({ home, registry: REGISTRY, model: modelPorts });
  const autoConsolidate = createAutoConsolidate({ home, model: modelPorts });
  // v1.9.9：agent/created —— 只有 source === "clear" 会复位本会话状态（先备份）；startup/resume/compact 不动（见 lifecycle.mjs）。
  const onAgentCreated = createAgentCreatedHandler({ home });
  // 共享的领域服务运行时 + 每会话缓存：compression / recall / 观察 / 生命周期都走同一个 SessionContext。
  // 状态仍落在宿主既有文件布局（plugin/state-port.mjs 分发 auto:/recall:/memory: + cap: 命名空间）。
  const hostState = createHostStatePort({ home });
  // 模型端口：读 DSH 的 llm / agentDefaultModel；设置页的「模型配置」按压缩/记忆两个角色决定跟随默认还是固定。
  const sessionRuntime = createSessionRuntime({
    registry: REGISTRY,
    config: () => readConfigObject(home) ?? {},
    ports: {
      state: hostState,
      store: { read: () => readClaimsFromStore(memoryStoreRoot(home)) },
      model: modelPorts,
    },
    engineOptions: { readGraph: (sessionId) => readSessionGraph(home, sessionId) },
  });
  const sessionCache = createSessionCache(sessionRuntime);
  const onArchiveSignal = createArchiveSignalHandler({ sessionCache });
  const providerService = createProviderService({ registry: REGISTRY });
  // agent/pre-step：一步自动压缩（默认开；策略 enabled=false 时只做 next() 透传；usage 读不到也不压）。
  const autoPreStep = createAutoPreStep({ home, registry: REGISTRY, ctx, onCompressed: (sid) => memoryAuto.onCompression(sid), sessionCache });
  // v2.2：唯一的 pre-step 入口 —— 用 SessionContext 的完整流水线（压缩 → 重注入 → 召回 → 记忆注入 → 合并）
  // 并把所有 Injection 按 placement 插入 decision.messages；autoPreStep 只保留给手动压缩工具用。
  const preStep = createPreStep({ home, registry: REGISTRY, ctx, onCompressed: (sid) => memoryAuto.onCompression(sid), sessionCache });
  // B1：记忆管理工具（memory_search / memory_mark）；C1：手动压缩工具（context_compress_now）。
  const memoryTools = createMemoryTools({ home, model: modelPorts });
  const compressTool = createCompressTool({ autoPreStep });
  const restoreTool = createRestoreTool({ home });
  // HTTP API 与命令面共享同一个会话缓存（生命周期 reset-session 需要它来释放对象 provider 会话）。
  const route = createRoute({ home, registry: REGISTRY, ctx, sessionCache });
  const register = () => ctx.webServer.register(route);
  if (typeof ctx.effect === "function") ctx.effect(register, "context-forge: api route");
  else register();

  const registerHook = () => {
    const offs = [];
    const sessionOfPayload = (payload) => {
      const agent = payload?.agent ?? null;
      const session = agent?.session ?? null;
      const sid = String(agent?.id ?? session?.id ?? "");
      return { session, sid };
    };
    const handleAgentCreated = (payload) => {
      const res = onAgentCreated(payload);
      // clear：会话历史被清空 —— 清本会话状态文件之外，也释放适配层缓存的 SessionContext（对象 provider dispose）。
      if (res?.source === "clear" && res?.handled) {
        try {
          const sid = String(payload?.agent?.id ?? payload?.agent?.session?.id ?? "");
          if (sid) sessionCache.evict(sid);
        } catch { /* ignore */ }
      }
      return res;
    };
    // session/event → SessionContext.observe（对象形态 provider 的跨步记账；简单形态 provider 无 observe，开销极小）
    const onSessionEvent = (session, event) => {
      try {
        const sid = String(session?.id ?? "");
        if (!sid) return;
        const ctxSession = sessionCache.get({ sessionId: sid, session });
        try { void Promise.resolve(ctxSession.observe(event)).catch(() => {}); } catch { /* ignore */ }
      } catch { /* ignore */ }
    };
    // agent/status: idle → SessionContext.idle（已存在的会话才触发，避免无端建会话）
    const onAgentStatus = (payload) => {
      try {
        if (payload?.status !== "idle") return;
        const { session, sid } = sessionOfPayload(payload);
        if (!sid || !session) return;
        const ctxSession = sessionCache.peek({ sessionId: sid, session });
        if (!ctxSession) return;
        try { void Promise.resolve(ctxSession.idle({ status: "idle" })).catch(() => {}); } catch { /* ignore */ }
      } catch { /* ignore */ }
    };
    // agent/turn-stopping → SessionContext.turnEnd（对象 provider 的轮末钩子；记忆自动提取仍由 memoryAuto flow 负责）
    const onTurnStopping = async (payload) => {
      try {
        const { session, sid } = sessionOfPayload(payload);
        if (!sid || !session) return;
        const ctxSession = sessionCache.peek({ sessionId: sid, session });
        if (ctxSession) await ctxSession.turnEnd();
      } catch { /* ignore */ }
    };
    // agent/disposed → 释放本会话 SessionContext（provider dispose / 后台任务清理）
    const onAgentDisposed = (payload) => {
      try {
        const { sid } = sessionOfPayload(payload);
        if (sid) sessionCache.evict(sid);
      } catch { /* ignore */ }
    };
    try {
      if (typeof ctx.on === "function") {
        const attach = (event, fn) => {
          try {
            const off = ctx.on(event, fn);
            if (typeof off === "function") offs.push(off);
          } catch {
            /* 单个事件挂不上不影响其它 */
          }
        };
        attach("agent/pre-step", preStep);
        attach("agent/pre-step", memoryAuto.onPreStep);
        attach("agent/turn-stopping", memoryAuto.onTurnStopping);
        attach("agent/turn-stopping", onTurnStopping);
        // agent/disposed → 自动提取（若到阈值/有新事件）→ 可选的离线整合（autoConsolidate.enabled）
  attach("agent/disposed", async (payload) => {
    try { await memoryAuto.onSessionEnd(payload); } catch { /* ignore */ }
    try { await autoConsolidate.onSessionEnd(payload); } catch { /* ignore */ }
  });
        attach("agent/disposed", onAgentDisposed);
        attach("agent/status", onAgentStatus);
        attach("session/event", onSessionEvent);
        attach("domain/changed", onArchiveSignal);
        attach("agent/created", handleAgentCreated);
      }
    } catch {
      /* 监听器挂不上不影响其它段 */
    }
    try {
      if (typeof ctx?.tools?.register === "function") {
        for (const tool of [...memoryTools, memoryAuto.tool, compressTool, restoreTool]) {
          try {
            // v1.9.8：register 返回 disposer（dsh-tools registry.ts：removes exactly this registration）。
            // 之前丢掉了 → 插件禁用/热重载后 4 个工具不释放。收进 offs，与 ctx.on / ctx.provide 一起在 effect 清理时调。
            const off = ctx.tools.register(tool);
            if (typeof off === "function") offs.push(off);
          } catch { /* 单个工具面失败只跳过该工具 */ }
        }
      }
    } catch {
      /* tools 服务取不到（宿主没有 tools）→ 只跳过工具段 */
    }
    // 第三方算法插件的接入面（SDK：defineAlgorithmPlugin → contextForge.register）
    try {
      if (typeof ctx.provide === "function") {
        const off = ctx.provide(CONTEXT_FORGE_SERVICE, providerService);
        if (typeof off === "function") offs.push(off);
      }
    } catch {
      /* 服务提供失败只影响第三方注册面，不影响内置编排 */
    }
    return () => {
      try { autoPreStep.dispose?.(); } catch { /* ignore */ }
      try { preStep.dispose?.(); } catch { /* ignore */ }
      try { sessionCache.dispose(); } catch { /* ignore */ }
      for (const off of offs) {
        try { off(); } catch { /* ignore */ }
      }
    };
  };
  if (typeof ctx.effect === "function") ctx.effect(registerHook, "context-forge: auto hooks (compression + memory)");
  else registerHook();
  // v1.9.8：/forge 生命周期命令（status / init / verify / reset-session）。宿主没有 commands 服务就跳过。
  registerForgeCommands(ctx, { home, registry: REGISTRY, ctx, sessionCache });
}
