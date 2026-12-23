/**
 * service.mjs —— Context Forge 宿主暴露给第三方算法插件的服务对象（v1.9.3 SDK）。
 *
 * 宿主（根主包 @morning-start/dsh-context-forge）在 apply 时 `ctx.provide("contextForge", service)`；
 * 第三方插件经 `ctx.get("contextForge")` 拿到它，把自己的 provider 注册进**同一个** registry ——
 * 随后设置页的算法目录、选中（selection）、自动压缩（agent/pre-step）、自动召回（agent/pre-step）、
 * 自动提取（agent/turn-stopping）都会走自己的算法，与内置算法同一套契约/闸门/编排。
 *
 * 为什么走 Cordis 服务而不是共享模块单例：插件各带各的 SDK 副本（不同版本）时，模块级单例不是同一个对象；
 * 结构化服务对象 + `apiVersion` 是唯一的对接面，不依赖 instanceof / 同一份模块缓存。
 *
 * 服务形状（apiVersion 1）：
 *   { apiVersion, contractVersion, pluginVersion,
 *     register(kind, def) → { kind, id, version, unregister() }   // def 先过 define*（同 registry.register）
 *     unregister(kind, id) → boolean
 *     list(kind) → descriptor[]（按 id 排序）
 *     get(kind, id) → descriptor | null
 *     ids(kind) → string[] }
 */
import { CONTRACT_VERSION } from "./contract/names.mjs";

export const CONTEXT_FORGE_SERVICE = "contextForge";
export const PROVIDER_SERVICE_API_VERSION = 1;

/**
 * @param {{registry:any, pluginVersion?:string|null}} deps
 */
export function createProviderService({ registry, pluginVersion = null } = {}) {
  if (!registry || typeof registry.register !== "function" || typeof registry.unregister !== "function") {
    throw new Error("createProviderService({registry}) 需要带 register/unregister 的注册表");
  }
  const service = {
    apiVersion: PROVIDER_SERVICE_API_VERSION,
    contractVersion: CONTRACT_VERSION,
    pluginVersion: pluginVersion ?? null,
    /** @param {"compression"|"memory"|"extraction"} kind @param {any} def */
    register(kind, def) {
      const d = registry.register(kind, def);
      let active = true;
      return Object.freeze({
        kind,
        id: d.id,
        version: d.version,
        unregister() {
          if (!active) return false;
          active = false;
          return registry.unregister(kind, d.id);
        },
      });
    },
    /** @param {"compression"|"memory"|"extraction"} kind @param {string} id */
    unregister(kind, id) {
      return registry.unregister(kind, id);
    },
    /** @param {"compression"|"memory"|"extraction"} kind */
    list(kind) {
      return registry.list(kind);
    },
    /** @param {"compression"|"memory"|"extraction"} kind @param {string} id */
    get(kind, id) {
      return registry.get(kind, id) ?? null;
    },
    /** @param {"compression"|"memory"|"extraction"} kind */
    ids(kind) {
      return registry.list(kind).map((d) => d.id);
    },
  };
  return Object.freeze(service);
}
