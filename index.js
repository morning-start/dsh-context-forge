/**
 * Host 半边（DSH bundle 入口）：注册设置页要用的 HTTP 接口 + 自动压缩钩子 + v1.8 记忆写侧自动触发。
 *   POST /compress-memory-container/api  { action: "state" | "save" | "reset" | "extract", selection? }
 * 只读写 <DSH_HOME>/compress-memory-container.json；算法与契约全部来自本包的 algorithms/ 与 contract/。
 *
 * v1.8：除 `agent/pre-step` 的自动压缩外：
 *   · `agent/pre-step` 的第二监听器只给记忆自动触发的步数 +1（enter 时）
 *   · `agent/turn-stopping` → 记忆自动触发（距上次成功写入 10 轮 / 100 步 / 5 次压缩 任一达到；增量提取 → 过检 → 写 longmemory claim store）
 *   · `agent/disposed` → onSessionEnd 兜底
 *   · host 工具 `memory_extract_now`（agent 主动调用）→ 立即增量提取一次
 * 任何监听器/工具注册失败都不影响插件加载与会话（只跳过那一项）。
 */
import os from "node:os";
import path from "node:path";

import { REGISTRY } from "./algorithms/index.mjs";
import { createRoute } from "./plugin/route.mjs";
import { createAutoPreStep } from "./plugin/auto-hook.mjs";
import { createMemoryAuto } from "./plugin/memory-auto.mjs";

export const name = "dsh-compress-memory-container";
export const inject = ["webServer"];

export function apply(ctx) {
  const home = process.env.DSH_HOME || path.join(os.homedir(), ".dsh");
  const route = createRoute({ home, registry: REGISTRY });
  const register = () => ctx.webServer.register(route);
  if (typeof ctx.effect === "function") ctx.effect(register, "compress-memory-container: api route");
  else register();

  const memoryAuto = createMemoryAuto({ home, registry: REGISTRY });
  // agent/pre-step：一步自动压缩（默认开；策略 enabled=false 时只做 next() 透传；usage 读不到也不压）。
  const autoPreStep = createAutoPreStep({ home, registry: REGISTRY, ctx, onCompressed: (sid) => memoryAuto.onCompression(sid) });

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
        attach("agent/turn-stopping", memoryAuto.onTurnStopping);
        attach("agent/disposed", memoryAuto.onSessionEnd);
      }
      if (typeof ctx?.tools?.register === "function") {
        try { ctx.tools.register(memoryAuto.tool); } catch { /* 工具面失败只跳过工具 */ }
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
  if (typeof ctx.effect === "function") ctx.effect(registerHook, "compress-memory-container: auto hooks (compression + memory)");
  else registerHook();
}
