/**
 * plugin/extract-core.mjs —— 提取核心（v1.8）：给 events / episode / scopeKey → 选中的 extraction provider →
 * run → checkExtractionConformance。手动（extract:once）与自动（plugin/memory-auto.mjs）共用这一份，不再各写一遍。
 */
import { checkExtractionConformance } from "@morning-start/dsh-context-forge-sdk/contract/conformance.mjs";
import { effectiveSettingsFor } from "./algorithm-settings.mjs";

/**
 * 会话 id → episode id：去掉可选 `session-` 前缀、只留字母数字、取前 8 位、小写（与 longmemory R00
 * `shortSessionId` 完全同口径）。拿不到 → `ep-unknown`。
 * @param {unknown} sessionId
 */
export function episodeIdForSession(sessionId) {
  const raw = typeof sessionId === "string" ? sessionId : String(sessionId ?? "");
  const bare = raw.startsWith("session-") ? raw.slice("session-".length) : raw;
  const short = bare.replace(/[^0-9a-zA-Z]/g, "").slice(0, 8).toLowerCase();
  return `ep-${short === "" ? "unknown" : short}`;
}

/**
 * @param {{home?:string|null, events?:any[], episode:string, scopeKey:string, limit?:number, providerId?:string|null, registry:any, now?:number}} input
 * @returns {Promise<{ok:boolean, provider:string|null, episode:string|null, scopeKey:string|null, limit:number|null,
 *   claims:any[], accepted:number, errors:{code:string,path:string,message:string}[], error?:string}>}
 */
export async function runExtractionCore({ home = null, events, episode, scopeKey, limit = 12, providerId = null, registry, now = Date.now() } = {}) {
  const base = { ok: false, provider: providerId ?? null, episode: episode ?? null, scopeKey: scopeKey ?? null, limit, claims: [], accepted: 0, errors: [] };
  if (!registry || typeof registry.select !== "function") return { ...base, error: "没有 registry" };
  if (typeof scopeKey !== "string" || scopeKey.trim() === "") return { ...base, error: "缺少 scopeKey：extraction 需要 scopeKey（例如 w:e:/your/workspace）" };
  if (typeof providerId !== "string" || providerId === "") return { ...base, error: "没有选中 extraction provider（设置页「记忆提取」里选一个，或加 --provider <id>）" };
  let provider;
  try {
    provider = registry.select("extraction", providerId);
  } catch (error) {
    return { ...base, error: String(error?.message ?? error) };
  }
  // v1.10：这个提取算法自己的可调参数（配置 algorithmSettings.extraction[id]，schema 默认值兜底）。
  // 没给 home（直接调 runExtractionCore 的测试/库调用）→ 用 schema 默认值。
  const settings = home ? effectiveSettingsFor(home, "extraction", provider) : {};
  const sample = { events: Array.isArray(events) ? events : [], episode, scopeKey, limit, settings, now };
  let claims;
  try {
    claims = await provider.run(sample);
  } catch (error) {
    return { ...base, provider: providerId, error: `provider.run 抛错：${String(error?.message ?? error)}` };
  }
  const arr = Array.isArray(claims) ? claims : [];
  let check;
  try {
    check = await checkExtractionConformance(provider, sample);
  } catch (error) {
    return { ...base, provider: providerId, claims: arr, error: `checkExtractionConformance 抛错：${String(error?.message ?? error)}` };
  }
  return {
    ok: check.ok === true,
    provider: providerId,
    episode,
    scopeKey,
    limit,
    claims: arr,
    accepted: check.ok === true ? arr.length : 0,
    errors: check.errors ?? [],
  };
}

export default { episodeIdForSession, runExtractionCore };
