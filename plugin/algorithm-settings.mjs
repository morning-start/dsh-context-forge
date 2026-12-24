/**
 * plugin/algorithm-settings.mjs —— 每算法可调参数（v1.10）的宿主侧存取。
 *
 * 配置位置：`<DSH_HOME>/context-forge.json` 的顶层 `algorithmSettings`：
 *   { "compression": { "<algorithm id>": { "<setting key>": <value> } },
 *     "memory": { ... }, "extraction": { ... } }
 * 只存「用户动过的算法」；值用 SDK 的 normalizeAlgorithmSettings 与描述符 schema 合并（坏值/未知键回落默认/被忽略）。
 * 算法在 run(input) 里读 `input.settings`（宿主在三条通道都传了：compress-core / recall-inject / extract-core）。
 */
import { readConfigObject } from "./paths.mjs";
import {
  normalizeAlgorithmSettings,
  validateAlgorithmSettings,
  defaultAlgorithmSettings,
  sameAlgorithmSettings,
} from "@morning-start/dsh-context-forge-sdk/contract/algorithm-settings.mjs";

export const ALGORITHM_KINDS = Object.freeze(["compression", "memory", "extraction"]);

/** 读配置里的 algorithmSettings 原样（形状不对 → {}）。 */
export function readAlgorithmSettings(home) {
  const cfg = readConfigObject(home);
  const raw = cfg && typeof cfg === "object" && !Array.isArray(cfg) ? cfg.algorithmSettings : null;
  return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
}

/**
 * 一个算法这次运行时的有效参数：schema 默认值 ← 配置里合法的值。
 * @param {string} home
 * @param {"compression"|"memory"|"extraction"} kind
 * @param {any} descriptor
 */
export function effectiveSettingsFor(home, kind, descriptor) {
  const schema = Array.isArray(descriptor?.settings) ? descriptor.settings : [];
  if (schema.length === 0) return {};
  const saved = readAlgorithmSettings(home);
  const raw = saved?.[kind]?.[descriptor?.id];
  return normalizeAlgorithmSettings(schema, raw);
}

/** 所有已注册算法的有效参数：{ compression: { [id]: values }, memory: {...}, extraction: {...} }。 */
export function allEffectiveAlgorithmSettings(home, registry) {
  const saved = readAlgorithmSettings(home);
  /** @type {Record<string, Record<string, any>>} */
  const out = {};
  for (const kind of ALGORITHM_KINDS) {
    out[kind] = {};
    let list = [];
    try {
      list = registry?.list ? registry.list(kind) : [];
    } catch {
      list = [];
    }
    for (const d of Array.isArray(list) ? list : []) {
      const schema = Array.isArray(d?.settings) ? d.settings : [];
      out[kind][d.id] = normalizeAlgorithmSettings(schema, saved?.[kind]?.[d.id]);
    }
  }
  return out;
}

export { normalizeAlgorithmSettings, validateAlgorithmSettings, defaultAlgorithmSettings, sameAlgorithmSettings };

export default {
  ALGORITHM_KINDS,
  readAlgorithmSettings,
  effectiveSettingsFor,
  allEffectiveAlgorithmSettings,
  normalizeAlgorithmSettings,
  validateAlgorithmSettings,
  defaultAlgorithmSettings,
  sameAlgorithmSettings,
};
