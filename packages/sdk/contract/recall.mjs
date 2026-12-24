/**
 * contract/recall.mjs —— 召回策略的封闭形状 + 归一化 + 校验（v1.9 起从 plugin/recall-inject 抽到契约层）。
 *
 * 形状：{ enabled:boolean, budgetTokens:positive int, limit:positive int, perClaimOnce:boolean }
 * 默认：开 / 300 tokens / 5 条 / 每会话同一 claim 只注入一次。
 * 纯函数：坏类型回落默认（normalize），save 级校验报 `recall/policy` + 字段路径（validate）。
 */

export const DEFAULT_RECALL_POLICY = Object.freeze({
  enabled: true,
  budgetTokens: 300,
  limit: 5,
  perClaimOnce: true,
});

/** @param {any} raw */
export function normalizeRecallPolicy(raw) {
  const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  return {
    enabled: typeof src.enabled === "boolean" ? src.enabled : DEFAULT_RECALL_POLICY.enabled,
    budgetTokens: Number.isInteger(src.budgetTokens) && src.budgetTokens > 0 ? src.budgetTokens : DEFAULT_RECALL_POLICY.budgetTokens,
    limit: Number.isInteger(src.limit) && src.limit > 0 ? src.limit : DEFAULT_RECALL_POLICY.limit,
    perClaimOnce: typeof src.perClaimOnce === "boolean" ? src.perClaimOnce : DEFAULT_RECALL_POLICY.perClaimOnce,
  };
}

/** @param {unknown} policy */
export function validateRecallPolicy(policy) {
  /** @type {{path:string, code:string, message:string}[]} */
  const errors = [];
  const bad = (path, message) => errors.push({ path, code: "recall/policy", message });
  if (!policy || typeof policy !== "object" || Array.isArray(policy)) {
    return { ok: false, errors: [{ path: "", code: "recall/policy", message: "recall policy must be an object" }] };
  }
  const p = /** @type {any} */ (policy);
  if (typeof p.enabled !== "boolean") bad("enabled", "enabled must be boolean");
  if (!Number.isInteger(p.budgetTokens) || p.budgetTokens <= 0) bad("budgetTokens", "budgetTokens must be a positive integer");
  if (!Number.isInteger(p.limit) || p.limit <= 0) bad("limit", "limit must be a positive integer");
  if (typeof p.perClaimOnce !== "boolean") bad("perClaimOnce", "perClaimOnce must be boolean");
  return errors.length === 0 ? { ok: true, errors, policy: p } : { ok: false, errors };
}

export default { DEFAULT_RECALL_POLICY, normalizeRecallPolicy, validateRecallPolicy };
