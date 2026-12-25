/**
 * plugin/extract-core.mjs —— 宿主适配层：提取核心（v1.8）。
 *
 * 编排已下沉到 SDK 独立半 `@morning-start/dsh-context-forge-sdk/engine/extract.mjs`
 * （provider.run + checkExtractionConformance）。本文件只补宿主侧的选择与配置：
 *   校验 registry/episode/scopeKey/providerId → registry.select("extraction", providerId) →
 *   effectiveSettingsFor(home, "extraction", provider) → SDK runExtraction。
 * 旧签名与返回形状保持不变。
 */
import { runExtraction, episodeIdForSession } from "@morning-start/dsh-context-forge-sdk/engine/extract.mjs";
import { effectiveSettingsFor } from "@morning-start/dsh-context-forge-sdk/infra/algorithm-settings.mjs";

export { episodeIdForSession };

/**
 * @param {{home?:string|null, events?:any[], episode:string, scopeKey:string, limit?:number, providerId?:string|null, registry:any, now?:number}} input
 * @returns {Promise<{ok:boolean, provider:string|null, episode:string|null, scopeKey:string|null, limit:number|null,
 *   claims:any[], accepted:number, errors:{code:string,path:string,message:string}[], error?:string}>}
 */
export async function runExtractionCore({ home = null, events, episode, scopeKey, limit = 12, providerId = null, registry, now = Date.now(), model = null } = {}) {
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
  const settings = home ? effectiveSettingsFor(home, "extraction", provider) : {};
  const result = await runExtraction({ provider, events, episode, scopeKey, limit, settings, now, model });
  return {
    ...result,
    provider: providerId,
    episode: episode ?? null,
    scopeKey: scopeKey ?? null,
  };
}

export default { episodeIdForSession, runExtractionCore };
