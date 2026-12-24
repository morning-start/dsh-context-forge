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
import { REGISTRY } from "./algorithms/index.mjs";
import { createRoute } from "./plugin/route.mjs";
import { createAutoPreStep } from "./plugin/auto-hook.mjs";
import { createMemoryAuto } from "./plugin/memory-auto.mjs";
import { createRecallInjector } from "./plugin/recall-inject.mjs";
import { createMemoryTools } from "./plugin/memory-tools.mjs";
import { createCompressTool } from "./plugin/compress-tool.mjs";
import { registerForgeCommands } from "./plugin/commands.mjs";
import { createAgentCreatedHandler } from "./plugin/lifecycle.mjs";

export const name = "dsh-context-forge";
// tools 也声明（v1.9.8）：DSH 的 cordis 上下文只允许访问**已注入**的服务属性，未声明时读 ctx.tools 会抛
// "cannot get property \"tools\" without inject"。之前 inject 只有 webServer → 真机上 registerHook 在 ctx.tools
// 那一行抛错，被外层 catch 吞掉：4 个 host 工具与 contextForge 服务（在它后面）都没注册上。沙盒实测 /forge status
// 的「主机前提 tools ✗」暴露了它。现在声明 tools；三段注册各有自己的 try/catch，一段失败不影响其它段。
export const inject = ["webServer", "tools"];

export function apply(ctx) {
  const home = process.env.DSH_HOME || path.join(os.homedir(), ".dsh");
  const route = createRoute({ home, registry: REGISTRY, ctx });
  const register = () => ctx.webServer.register(route);
  if (typeof ctx.effect === "function") ctx.effect(register, "context-forge: api route");
  else register();

  const memoryAuto = createMemoryAuto({ home, registry: REGISTRY });
  // v1.9.9：agent/created —— 只有 source === "clear" 会复位本会话状态（先备份）；startup/resume/compact 不动（见 lifecycle.mjs）。
  const onAgentCreated = createAgentCreatedHandler({ home });
  const recallInjector = createRecallInjector({ home, registry: REGISTRY });
  const providerService = createProviderService({ registry: REGISTRY });
  // agent/pre-step：一步自动压缩（默认开；策略 enabled=false 时只做 next() 透传；usage 读不到也不压）。
  const autoPreStep = createAutoPreStep({ home, registry: REGISTRY, ctx, onCompressed: (sid) => memoryAuto.onCompression(sid) });
  // B1：记忆管理工具（memory_search / memory_mark）；C1：手动压缩工具（context_compress_now）。
  const memoryTools = createMemoryTools({ home });
  const compressTool = createCompressTool({ autoPreStep });

  const registerHook = () => {
    const offs = [];
    const handleAgentCreated = (payload) => {
      const res = onAgentCreated(payload);
      // clear：会话历史被清空 —— 清本会话状态文件之外，也释放适配层缓存的 SessionContext（对象 provider dispose）。
      if (res?.source === "clear" && res?.handled) {
        try { autoPreStep.dispose?.(); } catch { /* ignore */ }
        try { recallInjector.dispose?.(); } catch { /* ignore */ }
      }
      return res;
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
        attach("agent/pre-step", autoPreStep);
        attach("agent/pre-step", memoryAuto.onPreStep);
        attach("agent/pre-step", recallInjector);
        attach("agent/turn-stopping", memoryAuto.onTurnStopping);
        attach("agent/disposed", memoryAuto.onSessionEnd);
        attach("agent/created", handleAgentCreated);
      }
    } catch {
      /* 监听器挂不上不影响其它段 */
    }
    try {
      if (typeof ctx?.tools?.register === "function") {
        for (const tool of [...memoryTools, memoryAuto.tool, compressTool]) {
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
      try { recallInjector.dispose?.(); } catch { /* ignore */ }
      for (const off of offs) {
        try { off(); } catch { /* ignore */ }
      }
    };
  };
  if (typeof ctx.effect === "function") ctx.effect(registerHook, "context-forge: auto hooks (compression + memory)");
  else registerHook();
  // v1.9.8：/forge 生命周期命令（status / init / verify / reset-session）。宿主没有 commands 服务就跳过。
  registerForgeCommands(ctx, { home, registry: REGISTRY, ctx });
}
