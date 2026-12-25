/**
 * contract/selection.mjs —— 把"用户选了哪个算法"解析成注册表里的描述符。
 *
 * 这是"让用户自行选择"的契约面：
 *   selection = { compression: "<id>", memory: "<id>", extraction?: "<id>" }   （v1.7-b：extraction 可选）
 *
 *   validate("selection", selection)    → 形状（两个 kebab-case id）
 *   resolveSelection(selection, registry) → { compression: descriptor, memory: descriptor, extraction?: descriptor }
 *     形状不对 → 抛 ContractError（code 来自 validate：selection/compression 或 selection/memory）
 *     形状对但 id 不存在 → 抛 ContractError（selection/unknown，来自 registry.select）
 *   defaultSelection(registry)          → 不指定时用的：每类优先 lifecycle.stage==="recommended"，
 *                                          其次 stable（没有 lifecycle 的第三方算法按 stable 兼容），
 *                                          再不行才退回第一个非 retired 的
 *
 * 不给"自动挑一个"的魔法：默认选择是确定的规则 + id 词法序，报错信息里会列出已知 id。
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
  const sel = /** @type {{compression:string, memory:string, extraction?:string|null}} */ (selection);
  const out = {
    compression: registry.select("compression", sel.compression),
    memory: registry.select("memory", sel.memory),
  };
  // v1.7-b：extraction 是可选字段（缺省 / null / "" = 不提取）；给了就必须在 extraction 表里存在。
  if (typeof sel.extraction === "string" && sel.extraction !== "") out.extraction = registry.select("extraction", sel.extraction);
  return out;
}

/**
 * 不指定时用的默认选择：每类优先 lifecycle.stage==="recommended"，其次 stable；没有 lifecycle 的按 stable。
 * 一个实现都没有时抛 selection/unknown（并说清"none registered"）。
 * v1.8：extraction 也参与默认（有 provider 就取第一个 —— 默认选中内置 user-constraint-extractive，
 * 与压缩默认选 FFE 同理；这样"记忆写侧自动触发"开箱即用）。没有 extraction provider 时不加字段（不抛）。
 * v2.5：默认不再由 id 字母序决定，而是优先 recommended；stable 里仍按 id 排序。
 * @param {{list:(kind:string)=>any[]}} registry
 * @returns {{compression:string, memory:string, extraction?:string}}
 */
export function defaultSelection(registry) {
  const stageOf = (d) => d?.lifecycle?.stage ?? "stable";
  const pick = (kind) => {
    const list = registry.list(kind);
    if (list.length === 0) throw new ContractError("selection/unknown", `no ${kind} algorithm registered`, kind);
    const chosen = list.find((d) => stageOf(d) === "recommended")
      ?? list.find((d) => stageOf(d) === "stable")
      ?? list.find((d) => stageOf(d) === "experimental")
      ?? list.find((d) => stageOf(d) !== "deprecated" && stageOf(d) !== "retired")
      ?? list[0];
    return chosen.id;
  };
  const out = { compression: pick("compression"), memory: pick("memory") };
  try {
    const list = registry.list("extraction");
    if (Array.isArray(list) && list.length > 0) out.extraction = pick("extraction");
  } catch {
    /* 注册表没有 extraction 类（部分注册的宿主）→ 不默认提取 */
  }
  return out;
}