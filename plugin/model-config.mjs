/**
 * plugin/model-config.mjs —— 设置页「模型配置」的持久化形状。
 *
 * 只存**选哪个模型**，不存 API key / endpoint：模型列表与鉴权由 DSH 自己的 llm / agentDefaultModel
 * 服务负责。按用途分成两个角色：
 *   compression —— 生成式压缩（压缩算法调用模型）
 *   memory      —— 记忆提取 / 记忆侧 provider（写入与整理调用模型）
 * 每个角色都可以：
 *   follow —— 跟随当前 Agent 默认模型（每次调用现读 agentDefaultModel.currentSelection()）
 *   fixed  —— 固定 provider + model（适合把压缩/记忆固定到便宜或快一点的模型）
 *
 * 兼容旧配置：顶层平铺的 { mode, provider, model, maxTokens, temperature } 视为两个角色共用同一份。
 * 这是宿主产品层的设置，不是 SDK 契约；SDK 只认 ModelPort 的 invoke(input)。
 */
export const MODEL_ROLES = Object.freeze(["compression", "memory"]);

/** 单个角色的默认模型配置。 */
export const DEFAULT_MODEL_ROLE_CONFIG = Object.freeze({
  mode: "follow",
  provider: "",
  model: "",
  maxTokens: 1024,
  temperature: 0,
});

/** 两个角色的默认模型配置（新形状）。 */
export const DEFAULT_MODEL_CONFIG = Object.freeze({
  compression: DEFAULT_MODEL_ROLE_CONFIG,
  memory: DEFAULT_MODEL_ROLE_CONFIG,
});

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasRoleKeys(src) {
  return isPlainObject(src) && (Object.prototype.hasOwnProperty.call(src, "compression") || Object.prototype.hasOwnProperty.call(src, "memory"));
}

/** 缺/坏字段回落默认；provider/model 只在 fixed 模式下必须非空。 */
export function normalizeModelRoleConfig(raw) {
  const src = isPlainObject(raw) ? raw : {};
  const mode = src.mode === "fixed" ? "fixed" : "follow";
  const maxTokens = Number.isInteger(src.maxTokens) && src.maxTokens > 0 ? src.maxTokens : DEFAULT_MODEL_ROLE_CONFIG.maxTokens;
  const temperature = typeof src.temperature === "number" && Number.isFinite(src.temperature) && src.temperature >= 0 && src.temperature <= 2
    ? src.temperature
    : DEFAULT_MODEL_ROLE_CONFIG.temperature;
  return {
    mode,
    provider: typeof src.provider === "string" ? src.provider.trim() : "",
    model: typeof src.model === "string" ? src.model.trim() : "",
    maxTokens,
    temperature,
  };
}

/**
 * 新形状 { compression, memory }；旧平铺形状复制到两个角色。
 * 某个角色缺失时用旧平铺字段（若有）或默认值补齐。
 */
export function normalizeModelConfig(raw) {
  const src = isPlainObject(raw) ? raw : {};
  const legacy = normalizeModelRoleConfig(src);
  if (!hasRoleKeys(src)) {
    return { compression: legacy, memory: { ...legacy } };
  }
  const compression = normalizeModelRoleConfig(src.compression !== undefined ? src.compression : src);
  const memory = normalizeModelRoleConfig(src.memory !== undefined ? src.memory : src);
  return { compression, memory };
}

function validateRoleConfig(raw, prefix, errors) {
  const at = (path) => (prefix ? `${prefix}.${path}` : path);
  const bad = (path, message) => errors.push({ path: at(path), code: "model/config", message });
  if (!isPlainObject(raw)) {
    errors.push({ path: prefix || "", code: "model/config", message: "model config must be an object" });
    return;
  }
  if (raw.mode !== "follow" && raw.mode !== "fixed") bad("mode", "mode must be follow or fixed");
  if (typeof raw.provider !== "string") bad("provider", "provider must be a string");
  if (typeof raw.model !== "string") bad("model", "model must be a string");
  if (!Number.isInteger(raw.maxTokens) || raw.maxTokens <= 0) bad("maxTokens", "maxTokens must be a positive integer");
  if (typeof raw.temperature !== "number" || !Number.isFinite(raw.temperature) || raw.temperature < 0 || raw.temperature > 2) bad("temperature", "temperature must be a number in [0,2]");
  if (raw.mode === "fixed" && (!raw.provider || !raw.model)) {
    if (!raw.provider) bad("provider", "fixed mode requires provider");
    if (!raw.model) bad("model", "fixed mode requires model");
  }
}

/** @returns {{ok:boolean, errors:{path:string,code:string,message:string}[], config?:any}} */
export function validateModelConfig(raw) {
  /** @type {{path:string,code:string,message:string}[]} */
  const errors = [];
  if (!isPlainObject(raw)) return { ok: false, errors: [{ path: "", code: "model/config", message: "model config must be an object" }] };
  if (hasRoleKeys(raw)) {
    for (const role of MODEL_ROLES) {
      if (raw[role] === undefined) continue;
      validateRoleConfig(raw[role], role, errors);
    }
    if (raw.compression === undefined && raw.memory === undefined) {
      errors.push({ path: "", code: "model/config", message: "model config needs compression or memory" });
    }
  } else {
    validateRoleConfig(raw, "", errors);
  }
  return errors.length === 0 ? { ok: true, errors, config: normalizeModelConfig(raw) } : { ok: false, errors };
}

/** 从 context-forge.json 读 model 字段；读不到/坏 → 默认（两个角色都 follow）。 */
export function readModelConfig(readConfig) {
  let raw = null;
  try {
    raw = typeof readConfig === "function" ? readConfig() : null;
  } catch {
    raw = null;
  }
  return normalizeModelConfig(raw?.model);
}

export default {
  MODEL_ROLES,
  DEFAULT_MODEL_ROLE_CONFIG,
  DEFAULT_MODEL_CONFIG,
  normalizeModelRoleConfig,
  normalizeModelConfig,
  validateModelConfig,
  readModelConfig,
};
