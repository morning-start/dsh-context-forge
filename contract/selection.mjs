/**
 * contract/selection.mjs —— 把"用户选了哪个算法"解析成注册表里的描述符。
 *
 * 这是"让用户自行选择"的契约面：
 *   selection = { compression: "<id>", memory: "<id>" }
 *
 *   validate("selection", selection)    → 形状（两个 kebab-case id）
 *   resolveSelection(selection, registry) → { compression: descriptor, memory: descriptor }
 *     形状不对 → 抛 ContractError（code 来自 validate：selection/compression 或 selection/memory）
 *     形状对但 id 不存在 → 抛 ContractError（selection/unknown，来自 registry.select）
 *   defaultSelection(registry)          → 不指定时用的：每类取**按 id 排序的第一个**（内置只有一个时就是它）
 *
 * 不给"自动挑一个"的魔法：默认选择是确定的词法序，报错信息里会列出已知 id。
 */
import { ContractError } from "./provider.mjs";
import { validate } from "./validate.mjs";

/**
 * @param {unknown} selection
 * @param {{select:(kind:string,id:string)=>any}} registry
 * @returns {{compression:any, memory:any}}
 */
export function resolveSelection(selection, registry) {
  const check = validate("selection", selection);
  if (!check.ok) {
    const first = check.errors[0];
    throw new ContractError(first.code, first.message, first.path);
  }
  const sel = /** @type {{compression:string, memory:string}} */ (selection);
  return {
    compression: registry.select("compression", sel.compression),
    memory: registry.select("memory", sel.memory),
  };
}

/**
 * 不指定时用的默认选择：每类取 list() 里按 id 排序的第一个。
 * 一个实现都没有时抛 selection/unknown（并说清"none registered"）。
 * @param {{list:(kind:string)=>any[]}} registry
 * @returns {{compression:string, memory:string}}
 */
export function defaultSelection(registry) {
  const pick = (kind) => {
    const list = registry.list(kind);
    if (list.length === 0) throw new ContractError("selection/unknown", `no ${kind} algorithm registered`, kind);
    return list[0].id;
  };
  return { compression: pick("compression"), memory: pick("memory") };
}