/**
 * authoring.mjs —— 给第三方算法插件用的 SDK 入口：`defineAlgorithmPlugin(...)`。
 *
 * 目标：一个已经有自己压缩/记忆/提取逻辑的独立插件，**只依赖本 SDK**，把算法按契约包一层，
 * 导出一个 DSH 插件（{ name, apply }），接入 Context Forge 宿主的统一编排：
 *   · 宿主（用户装了 @morning-start/dsh-context-forge）→ 经 Cordis 服务 `contextForge` 注册进宿主的同一个 registry；
 *     随后算法出现在设置页（选择它）、参加自动压缩 / 自动召回 / 自动提取，走同一套一致性闸门；
 *   · 没装宿主（没有 `contextForge` 服务）→ apply 静默不做事，不报错（第三方的业务是否另有独立实现由它自己决定）；
 *     用 `ctx.inject(["contextForge"], cb)` 等服务出现（宿主后加载也能接上）。
 *
 * 用法（第三方 index.mjs）：
 *   import { defineAlgorithmPlugin } from "@morning-start/dsh-context-forge-sdk";
 *   export const { name, apply } = defineAlgorithmPlugin({
 *     name: "my-plugin",                                  // DSH 插件 name/行 id，由第三方自己决定
 *     compression: [{ id: "my-compressor", version: 1, title: "…", deterministic: true, usesModel: false, run: myRun }],
 *     memory: [ … ], extraction: [ … ],
 *   });
 * 每个 def 在这里就过 `defineCompressionAlgorithm` / `defineMemoryAlgorithm` / `defineExtractionAlgorithm`（不合格在加载期就抛）。
 *
 * 卸载/热重载：`ctx.effect(...)` 的清理里逆序 `handle.unregister()`，注册表恢复原样（内置算法不受影响）。
 * 如果别的插件注册了同名 id → 宿主 registry 抛 `provider/duplicate`，本插件加载失败并整体回滚已注册的那几条。
 */
import { defineCompressionAlgorithm, defineMemoryAlgorithm, defineExtractionAlgorithm } from "./contract/provider.mjs";
import { CONTEXT_FORGE_SERVICE } from "./service.mjs";

const DEFINE = { compression: defineCompressionAlgorithm, memory: defineMemoryAlgorithm, extraction: defineExtractionAlgorithm };
const KINDS = Object.freeze(["compression", "memory", "extraction"]);

/**
 * @param {{name:string, compression?:any[], memory?:any[], extraction?:any[]}} input
 * @returns {{name:string, apply:(ctx:any)=>any, providers:{compression:any[], memory:any[], extraction:any[]}}}
 */
export function defineAlgorithmPlugin(input = {}) {
  const pluginName = input?.name;
  if (typeof pluginName !== "string" || pluginName.trim() === "") throw new Error("defineAlgorithmPlugin: 需要 name（第三方插件自己的 DSH 插件名）");
  /** @type {{kind:string, def:any}[]} */
  const specs = [];
  for (const kind of KINDS) {
    const list = input?.[kind];
    if (list === undefined) continue;
    if (!Array.isArray(list)) throw new Error(`defineAlgorithmPlugin: ${kind} 必须是数组`);
    for (const raw of list) specs.push({ kind, def: DEFINE[kind](raw) });
  }
  if (specs.length === 0) throw new Error("defineAlgorithmPlugin: 至少要给一个 compression / memory / extraction 算法");

  const activate = (scopeCtx) => {
    let svc = null;
    try {
      svc = typeof scopeCtx?.get === "function" ? scopeCtx.get(CONTEXT_FORGE_SERVICE) : null;
    } catch {
      svc = null;
    }
    if (!svc || typeof svc.register !== "function") return undefined;
    const handles = [];
    try {
      for (const spec of specs) handles.push(svc.register(spec.kind, spec.def));
    } catch (error) {
      for (const h of handles.splice(0).reverse()) {
        try { h.unregister?.(); } catch { /* 回滚尽力而为 */ }
      }
      throw error;
    }
    const off = () => {
      for (const h of handles.splice(0).reverse()) {
        try { h.unregister?.(); } catch { /* ignore */ }
      }
    };
    if (typeof scopeCtx.effect === "function") {
      scopeCtx.effect(() => off, `context-forge-sdk:${pluginName}`);
      return undefined;
    }
    return off;
  };

  function apply(ctx) {
    let current = null;
    try {
      current = typeof ctx?.get === "function" ? ctx.get(CONTEXT_FORGE_SERVICE) : null;
    } catch {
      current = null;
    }
    if (current) return activate(ctx);
    if (typeof ctx?.inject === "function") {
      try {
        return ctx.inject([CONTEXT_FORGE_SERVICE], (child) => activate(child));
      } catch {
        /* 注入不上就保持静默（没装宿主的降级） */
      }
    }
    return undefined;
  }

  // v1.9：额外暴露 providers（按 kind 的已校验描述符）—— 给 conformance CLI / 测试用；DSH 只读 name/apply。
  const byKind = { compression: [], memory: [], extraction: [] };
  for (const spec of specs) byKind[spec.kind].push(spec.def);
  const providers = Object.freeze({
    compression: Object.freeze(byKind.compression),
    memory: Object.freeze(byKind.memory),
    extraction: Object.freeze(byKind.extraction),
  });

  return Object.freeze({ name: pluginName, apply, providers });
}

export default { defineAlgorithmPlugin };
