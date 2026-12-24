/**
 * contract/registry.mjs —— 算法注册表（按 kind 分表）。
 *
 * 为什么是"每个宿主自己 createRegistry()"而不是模块级单例：
 * 测试、插件、第三方包各注册各的，互不污染；本 SDK 只提供 createRegistry，不含任何内置实现。
 * 本仓的内置算法由根主包 `algorithms/index.mjs` 显式注册进去（那是插件自己的 provider，不属于 SDK）。
 *
 * 规则：
 *   · register(kind, def)：def 先过 define* 校验（provider/invalid），再查重（provider/duplicate）；
 *   · unregister(kind, id)：移除并按是否移到返回布尔（第三方插件卸载/热重载时取消自己的注册；内置一般不会被移除）；
 *   · select(kind, id)：找不到抛 ContractError（selection/unknown）；
 *   · list(kind)：返回按 id 排好序的描述符数组（浅拷贝，不可被调用方改内部表）；
 *   · 不提供"注册后修改"——要改就重新定义、重新注册（version 也应跟着变）。
 */
import { ContractError, PROVIDER_KINDS, defineCompressionAlgorithm, defineMemoryAlgorithm, defineExtractionAlgorithm } from "./provider.mjs";

const DEFINE = { compression: defineCompressionAlgorithm, memory: defineMemoryAlgorithm, extraction: defineExtractionAlgorithm };

/**
 * @param {{compression?: any[], memory?: any[], extraction?: any[]}} [seed]
 */
export function createRegistry(seed = {}) {
  /** @type {Record<string, Map<string, any>>} */
  const tables = Object.fromEntries(PROVIDER_KINDS.map((kind) => [kind, new Map()]));

  /** @param {"compression"|"memory"} kind @param {any} def */
  function register(kind, def) {
    const define = DEFINE[kind];
    if (!define) throw new ContractError("provider/unknown-kind", `unknown kind: ${String(kind)}`);
    const descriptor = define(def);
    if (tables[kind].has(descriptor.id)) {
      throw new ContractError("provider/duplicate", `duplicate ${kind} id: ${descriptor.id}`, "id");
    }
    tables[kind].set(descriptor.id, descriptor);
    return descriptor;
  }

  /** @param {"compression"|"memory"} kind */
  function list(kind) {
    if (!PROVIDER_KINDS.includes(kind)) throw new ContractError("provider/unknown-kind", `unknown kind: ${String(kind)}`);
    return [...tables[kind].values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  /** @param {"compression"|"memory"} kind @param {string} id */
  function get(kind, id) {
    if (!PROVIDER_KINDS.includes(kind)) throw new ContractError("provider/unknown-kind", `unknown kind: ${String(kind)}`);
    return tables[kind].get(id);
  }

  /** @param {"compression"|"memory"|"extraction"} kind @param {string} id @returns {boolean} */
  function unregister(kind, id) {
    if (!PROVIDER_KINDS.includes(kind)) throw new ContractError("provider/unknown-kind", `unknown kind: ${String(kind)}`);
    return tables[kind].delete(id);
  }

  /** @param {"compression"|"memory"} kind @param {string} id */
  function select(kind, id) {
    const found = get(kind, id);
    if (!found) {
      throw new ContractError("selection/unknown", `no ${kind} algorithm with id "${id}" (known: ${[...tables[kind].keys()].sort().join(", ") || "none"})`, kind);
    }
    return found;
  }

  /** @param {"compression"|"memory"} kind */
  function ids(kind) {
    return list(kind).map((d) => d.id);
  }

  const registry = { register, unregister, list, get, ids, select };
  for (const kind of PROVIDER_KINDS) {
    for (const def of seed?.[kind] ?? []) register(kind, def);
  }
  return Object.freeze(registry);
}
