/**
 * engine/recall.mjs —— 一次长期记忆召回的宿主机无关编排（SDK 独立半）。
 *
 * 输入：已选中的 memory provider + 候选 claims + 查询 + scope + 预算。
 * 流程：claim 有效性过滤（默认 file-exists + 可选 validity 检查器）→ 已注入去重 → provider.run → validateRecall。
 * 读库、读策略、选算法、写消息注入由 flows / 宿主适配层负责。
 */
import { validateRecall } from "../contract/validate.mjs";
import { baseDirFromScope, checkClaimValidity } from "../infra/claim-validity.mjs";
import { recordedByOf } from "../infra/claim-provenance.mjs";

function checkerSaysValid(result) {
  if (result === false) return false;
  if (result && typeof result === "object" && (result.ok === false || result.valid === false)) return false;
  return true;
}

/**
 * @param {{provider:any, claims:any[], totalClaims?:number, query:string, scopeKey:string,
 *          budgetTokens?:number, limit?:number, perClaimOnce?:boolean, injectedIds?:string[],
 *          settings?:object, now?:number, baseDir?:string|null, validityFilter?:boolean,
 *          claimValidity?:Function|{check?:Function,validators?:object}|null,
 *          graph?:any, embedding?:any, rerank?:any}} input
 * @returns {Promise<{ok:boolean, skipped?:string, error?:string, errors?:any[], algorithm?:string,
 *   algorithmVersion?:any, totalClaims?:number, candidates?:number, hits?:any[], result?:any}>}
 */
export async function runRecall({
  provider,
  claims,
  totalClaims = Array.isArray(claims) ? claims.length : 0,
  query,
  scopeKey,
  budgetTokens = 300,
  limit = 5,
  perClaimOnce = true,
  injectedIds = [],
  settings = {},
  now = Date.now(),
  baseDir = undefined,
  validityFilter = true,
  claimValidity = null,
  graph = null,
  embedding = null,
  rerank = null,
} = {}) {
  if (!provider || typeof provider.run !== "function") return { ok: false, skipped: "no-memory-runner" };
  const scope = typeof scopeKey === "string" && scopeKey !== "" ? scopeKey : null;
  if (!scope) return { ok: false, skipped: "no-scope" };
  if (!query || String(query).trim() === "") return { ok: false, skipped: "no-query" };
  const all = Array.isArray(claims) ? claims : [];

  // 召回前核验 claim 的适用条件/有效期（方向感知；无法核验的放行）。
  // 默认行为与旧版完全一致（file-exists precondition）；第三方可以注入 claimValidity
  // 来支持 commit/version 等实现特定的有效期类型。
  const dir = baseDir === undefined ? baseDirFromScope(scope) : baseDir;
  const customCheck = typeof claimValidity === "function"
    ? claimValidity
    : claimValidity && typeof claimValidity.check === "function"
      ? claimValidity.check
      : null;
  const validators = claimValidity && typeof claimValidity === "object" && claimValidity.validators
    ? claimValidity.validators
    : null;
  const usable = validityFilter
    ? all.filter((claim) => {
        try {
          if (customCheck) return checkerSaysValid(customCheck(claim, { baseDir: dir, scopeKey: scope, now }));
          return checkClaimValidity(claim, { baseDir: dir, validators, now });
        } catch {
          return true; // 检查器坏了不误杀
        }
      })
    : all;
  if (usable.length === 0) {
    return { ok: true, skipped: "no-usable-claims", totalClaims, candidates: 0, hits: [], result: null };
  }
  const already = new Set((Array.isArray(injectedIds) ? injectedIds : []).map((x) => String(x)));
  const candidates = perClaimOnce ? usable.filter((c) => !already.has(String(c?.id ?? ""))) : usable;
  if (candidates.length === 0) {
    return { ok: true, skipped: "all-injected", totalClaims, candidates: 0, hits: [], result: null };
  }

  let result;
  try {
    result = await provider.run({
      claims: candidates,
      query: String(query),
      scopeKey: scope,
      budgetTokens,
      limit,
      settings: settings ?? {},
      now,
      graph,
      embedding,
      rerank,
    });
  } catch (error) {
    return { ok: false, skipped: "algorithm-error", error: String(error?.message ?? error) };
  }
  const check = validateRecall(result);
  if (!check.ok) {
    return {
      ok: false,
      skipped: "invalid-recall",
      error: check.errors?.[0]?.code ?? "recall/invalid",
      errors: check.errors,
    };
  }
  const byId = new Map(usable.map((claim) => [String(claim?.id ?? ""), recordedByOf(claim)]));
  const hits = (Array.isArray(result.hits) ? result.hits : []).map((hit) => {
    const recordedBy = hit?.recordedBy ?? byId.get(String(hit?.claimId ?? "")) ?? null;
    return recordedBy ? { ...hit, recordedBy } : hit;
  });
  return {
    ok: true,
    algorithm: String(result.algorithm ?? provider.id ?? ""),
    algorithmVersion: result.version ?? null,
    totalClaims,
    candidates: candidates.length,
    hits,
    result: { ...result, hits },
  };
}

export default { runRecall };
