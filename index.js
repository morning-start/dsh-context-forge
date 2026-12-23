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

import { REGISTRY, createProviderService, CONTEXT_FORGE_SERVICE } from "@morning-start/dsh-context-forge-sdk/index.mjs";
import { createRoute } from "./plugin/route.mjs";
import { createAutoPreStep } from "./plugin/auto-hook.mjs";
import { createMemoryAuto } from "./plugin/memory-auto.mjs";
import { createRecallInjector } from "./plugin/recall-inject.mjs";
import { createMemoryTools } from "./plugin/memory-tools.mjs";
import { createCompressTool } from "./plugin/compress-tool.mjs";

export const name = "dsh-context-forge";
export const inject = ["webServer"];

export function apply(ctx) {
  const home = process.env.DSH_HOME || path.join(os.homedir(), ".dsh");
  const route = createRoute({ home, registry: REGISTRY });
  const register = () => ctx.webServer.register(route);
  if (typeof ctx.effect === "function") ctx.effect(register, "context-forge: api route");
  else register();

  const memoryAuto = createMemoryAuto({ home, registry: REGISTRY });
  const recallInjector = createRecallInjector({ home, registry: REGISTRY });
  const providerService = createProviderService({ registry: REGISTRY });
  // agent/pre-step：一步自动压缩（默认开；策略 enabled=false 时只做 next() 透传；usage 读不到也不压）。
  const autoPreStep = createAutoPreStep({ home, registry: REGISTRY, ctx, onCompressed: (sid) => memoryAuto.onCompression(sid) });
  // B1：记忆管理工具（memory_search / memory_mark）；C1：手动压缩工具（context_compress_now）。
  const memoryTools = createMemoryTools({ home });
  const compressTool = createCompressTool({ autoPreStep });

  const registerHook = () => {
    const offs = [];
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
      }
      if (typeof ctx?.tools?.register === "function") {
        for (const tool of [...memoryTools, memoryAuto.tool, compressTool]) {
          try { ctx.tools.register(tool); } catch { /* 单个工具面失败只跳过该工具 */ }
        }
      }
      // 第三方算法插件的接入面（SDK：defineAlgorithmPlugin → contextForge.register）
      if (typeof ctx.provide === "function") {
        try {
          const off = ctx.provide(CONTEXT_FORGE_SERVICE, providerService);
          if (typeof off === "function") offs.push(off);
        } catch { /* 服务提供失败只影响第三方注册面，不影响内置编排 */ }
      }
    } catch {
      /* 绝不因挂载失败让插件加载失败 */
    }
    return () => {
      for (const off of offs) {
        try { off(); } catch { /* ignore */ }
      }
    };
  };
  if (typeof ctx.effect === "function") ctx.effect(registerHook, "context-forge: auto hooks (compression + memory)");
  else registerHook();
}
