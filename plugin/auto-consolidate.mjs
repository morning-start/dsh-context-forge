/**
 * plugin/auto-consolidate.mjs —— LightMem-lite 的「离线整合」自动触发。
 *
 * 手动整合入口仍是 memory_consolidate 工具；这里在会话结束（agent/disposed）时，
 * 在自动提取之后按配置跑一次 consolidateClaims（同 scope 合并相似候选，人工/工具可再查）。
 *
 * 配置（<home>/context-forge.json 的 autoConsolidate 字段）：
 *   { enabled:false, limit:5, threshold:0.45, maxClaims:60 }
 * 默认关闭（opt-in）：避免后台模型调用在用户不知情时消耗额度。
 * 失败不抛、不阻塞会话结束；同一 scope 同时只跑一份。
 */
import { createHostPorts, modelPortFor } from "@morning-start/dsh-context-forge-sdk/ports/index.mjs";
import { readConfigObject } from "./paths.mjs";
import { workspaceScopeKey } from "@morning-start/dsh-context-forge-sdk/contract/scope.mjs";
import { consolidateClaims } from "./memory-consolidate.mjs";

export const DEFAULT_AUTO_CONSOLIDATE = Object.freeze({
  enabled: false,
  limit: 5,
  threshold: 0.45,
  maxClaims: 60,
});

export function normalizeAutoConsolidatePolicy(raw) {
  const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  return {
    enabled: typeof src.enabled === "boolean" ? src.enabled : DEFAULT_AUTO_CONSOLIDATE.enabled,
    limit: Number.isInteger(src.limit) && src.limit > 0 ? src.limit : DEFAULT_AUTO_CONSOLIDATE.limit,
    threshold: Number.isFinite(src.threshold) && src.threshold > 0 && src.threshold <= 1 ? src.threshold : DEFAULT_AUTO_CONSOLIDATE.threshold,
    maxClaims: Number.isInteger(src.maxClaims) && src.maxClaims > 0 ? src.maxClaims : DEFAULT_AUTO_CONSOLIDATE.maxClaims,
  };
}

export function readAutoConsolidatePolicy(home) {
  const cfg = readConfigObject(home);
  return normalizeAutoConsolidatePolicy(cfg?.autoConsolidate);
}

/**
 * @param {{home:string, model?:any, now?:()=>number, consolidate?:Function}} deps
 */
export function createAutoConsolidate({ home, model = null, now = () => Date.now(), consolidate = consolidateClaims } = {}) {
  const p = createHostPorts({ clock: { now }, model });
  const running = new Set();

  async function runOnce({ scopeKey } = {}) {
    const policy = readAutoConsolidatePolicy(home);
    if (!policy.enabled) return { ok: true, consolidated: 0, skipped: [{ reason: "disabled" }] };
    if (typeof scopeKey !== "string" || scopeKey.trim() === "") {
      return { ok: false, error: { code: "memory/no-scope", message: "没有工作区 scope" } };
    }
    if (running.has(scopeKey)) return { ok: true, consolidated: 0, skipped: [{ reason: "running" }] };
    running.add(scopeKey);
    try {
      return await consolidate({
        home,
        scopeKey,
        model: modelPortFor(p, "memory"),
        now: now(),
        limit: policy.limit,
        threshold: policy.threshold,
        maxClaims: policy.maxClaims,
      });
    } catch (error) {
      return { ok: false, error: { code: "memory/consolidate-failed", message: String(error?.message ?? error) } };
    } finally {
      running.delete(scopeKey);
    }
  }

  /** agent/disposed：在自动提取之后调用；关闭时立即返回。 */
  async function onSessionEnd(payload) {
    const policy = readAutoConsolidatePolicy(home);
    if (!policy.enabled) return { ok: true, skipped: "disabled" };
    const session = payload?.agent?.session;
    const scopeKey = workspaceScopeKey(session?.header?.cwd ?? session?.cwd);
    if (!scopeKey) return { ok: false, skipped: "no-scope" };
    return runOnce({ scopeKey });
  }

  return { onSessionEnd, runOnce };
}

export default { createAutoConsolidate, readAutoConsolidatePolicy, normalizeAutoConsolidatePolicy, DEFAULT_AUTO_CONSOLIDATE };
