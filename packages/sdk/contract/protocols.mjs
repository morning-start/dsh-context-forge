/**
 * contract/protocols.mjs —— 跨算法协同的三个小协议（v2.2）：roots / settled / budget。
 *
 * 这几份形状原本只为核对旧实现的数据而存在（validate.mjs 的 validateRoots / validateSettled /
 * validateBudget）；现在补上**构造器 + 统一入口**，让它们不只是“可校验”，而是可生产、可消费：
 *
 *   roots   { graphRoot, dshHome, writtenAt, version }              —— 图/宿主根坐标
 *   settled { edgeId, settledAt, by, episode }                      —— 某条边已结算
 *   budget  { stepCapTokens, owner, updatedAt }                     —— 某归属方的注入预算
 *
 * 这里只负责**形状与时间戳的机械补齐**，不规定什么时候写 roots、何时结算、预算怎么花；
 * 那些是算法/宿主策略。运行入口见 SessionContext.protocols（flows/session.mjs）。
 *
 * 校验失败一律抛 ContractError（沿用 validate.mjs 的具体 code/path）。
 */
import { ContractError } from "./provider.mjs";
import { validate } from "./validate.mjs";
import { PROTOCOL_KINDS, GRAPH_VERSION } from "./names.mjs";

/** @param {"roots"|"settled"|"budget"} kind @param {unknown} value */
export function validateProtocol(kind, value) {
  if (!PROTOCOL_KINDS.includes(kind)) {
    return { ok: false, errors: [{ path: "", code: "contract/unknown-shape", message: `unknown protocol: ${String(kind)}` }] };
  }
  return validate(kind, value);
}

/**
 * @param {{graphRoot:string, dshHome:string, writtenAt?:number, version?:number}} [input]
 * @param {{now?:number}} [opts]
 */
export function makeRoots(input = {}, { now = Date.now() } = {}) {
  const value = {
    graphRoot: input?.graphRoot,
    dshHome: input?.dshHome,
    writtenAt: input?.writtenAt ?? now,
    version: input?.version ?? GRAPH_VERSION,
  };
  return validateOrFail(value, "roots");
}

/** @param {{edgeId:string, by:string, episode:string, settledAt?:number}} [input] @param {{now?:number}} [opts] */
export function makeSettled(input = {}, { now = Date.now() } = {}) {
  const value = {
    edgeId: input?.edgeId,
    settledAt: input?.settledAt ?? now,
    by: input?.by,
    episode: input?.episode,
  };
  return validateOrFail(value, "settled");
}

/** @param {{owner:string, stepCapTokens:number, updatedAt?:number}} [input] @param {{now?:number}} [opts] */
export function makeBudget(input = {}, { now = Date.now() } = {}) {
  const value = {
    stepCapTokens: input?.stepCapTokens,
    owner: input?.owner,
    updatedAt: input?.updatedAt ?? now,
  };
  return validateOrFail(value, "budget");
}

/**
 * 把一个协议值规范化并校验；返回冻结副本。
 * @param {any} value
 * @param {string} kind
 */
function validateOrFail(value, kind) {
  const check = validateProtocol(kind, value);
  if (!check.ok) {
    const first = check.errors[0];
    throw new ContractError(
      first.code,
      `${kind} protocol invalid: ${first.path || "<root>"} — ${first.message}`,
      first.path,
    );
  }
  return Object.freeze({ ...value });
}

export default { validateProtocol, makeRoots, makeSettled, makeBudget };
