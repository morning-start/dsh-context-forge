/**
 * engine/extract.mjs —— 一次记忆提取的宿主机无关编排（SDK 独立半）。
 *
 * 输入：一个已选中的 extraction provider + 事件样本 + episode/scopeKey/limit/settings。
 * 流程：provider.run(sample) → checkExtractionConformance(provider, sample)。
 * 不读配置、不选算法、不写库（这些在 flows / 宿主适配层）。
 */
import { checkExtractionConformance } from "../contract/conformance.mjs";

/** 会话 id → episode id：去掉 `session-` 前缀、取字母数字前 8 位小写；空 → `ep-unknown`。 */
export function episodeIdForSession(sessionId) {
  const raw = typeof sessionId === "string" ? sessionId : String(sessionId ?? "");
  const bare = raw.startsWith("session-") ? raw.slice("session-".length) : raw;
  const short = bare.replace(/[^0-9a-zA-Z]/g, "").slice(0, 8).toLowerCase();
  return `ep-${short === "" ? "unknown" : short}`;
}

/**
 * @param {{provider:any, events?:any[], episode:string, scopeKey:string, limit?:number,
 *          settings?:object, now?:number, model?:any}} input
 * @returns {Promise<{ok:boolean, provider:string|null, episode:string|null, scopeKey:string|null, limit:number|null,
 *   claims:any[], accepted:number, errors:{code:string,path:string,message:string}[], error?:string}>}
 */
export async function runExtraction({ provider, events = [], episode, scopeKey, limit = 12, settings = {}, now = Date.now(), model = null } = {}) {
  const base = {
    ok: false,
    provider: provider?.id ?? null,
    episode: episode ?? null,
    scopeKey: scopeKey ?? null,
    limit,
    claims: [],
    accepted: 0,
    errors: [],
  };
  if (!provider || typeof provider.run !== "function") return { ...base, error: "没有可用的 extraction provider" };
  const sample = { events: Array.isArray(events) ? events : [], episode, scopeKey, limit, settings: settings ?? {}, now, model };
  let claims;
  try {
    claims = await provider.run(sample);
  } catch (error) {
    return { ...base, error: `provider.run 抛错：${String(error?.message ?? error)}` };
  }
  const arr = Array.isArray(claims) ? claims : [];
  let check;
  try {
    check = await checkExtractionConformance(provider, sample);
  } catch (error) {
    return { ...base, claims: arr, error: `checkExtractionConformance 抛错：${String(error?.message ?? error)}` };
  }
  return {
    ...base,
    ok: check.ok === true,
    claims: arr,
    accepted: check.ok === true ? arr.length : 0,
    errors: check.errors ?? [],
  };
}

export default { episodeIdForSession, runExtraction };
