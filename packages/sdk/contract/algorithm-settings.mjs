/**
 * contract/algorithm-settings.mjs —— 每算法可调参数（v1.10）：描述符里的 `settings` schema + 取值解析/校验。
 *
 * 为什么放在契约层：`settings` 是算法描述符的一部分（`provider.mjs` 的 validateAlgorithmDescriptor 校验它），
 * 设置页只渲染 schema，不硬编码任何算法；第三方算法只要在描述符里写 `settings`，卡片详情页就会出现同样的表单。
 *
 * schema 形状（数组，顺序即页面顺序）：
 *   {
 *     key: "maxQuoteChars",            // camelCase（^[a-zA-Z][a-zA-Z0-9]*$），同一算法内唯一
 *     label: "引文最长字数",             // 页面显示
 *     type: "number" | "boolean" | "select",
 *     default: 200,                    // 必填；类型/范围/选项必须与 schema 相符
 *     min?: 20, max?: 2000, step?: 10, integer?: true,   // 仅 number
 *     options?: [{ value: 1, label: "…" }],              // 仅 select（value 为 string | number，不能重复）
 *     unit?: "字符", hint?: "…",
 *   }
 *
 * 取值：配置里的 `algorithmSettings[kind][id]` 是用户存过的值（可能只存了部分字段）。
 *   · normalizeAlgorithmSettings(schema, raw)  → 有效值 = 默认值 ← 合法(raw 里的值)。**从不抛**；坏值静默回落默认。
 *   · validateAlgorithmSettings(schema, values) → 保存前严格校验（未知 key / 类型 / 范围 / 选项），返回 settings/invalid。
 *   · validateSettingsSchema(settings)          → 描述符校验用（provider/invalid），给注册表/define* 用。
 */
import { SETTING_TYPES } from "./names.mjs";

export { SETTING_TYPES };
export const SETTING_KEY_PATTERN = /^[a-zA-Z][a-zA-Z0-9]*$/;

const FIELD_KEYS = new Set(["key", "label", "type", "default", "min", "max", "step", "integer", "unit", "options", "hint"]);

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 单个字段的错误形状（schema 级：provider/invalid；取值级：settings/invalid）。 */
function err(path, message, code) {
  return { path, code, message };
}

/** 一个值对这个字段是否合法：合法 → null；不合法 → 原因。 */
function valueProblem(field, value) {
  if (field.type === "number") {
    if (typeof value !== "number" || !Number.isFinite(value)) return "必须是数字";
    if (field.integer === true && !Number.isInteger(value)) return "必须是整数";
    if (typeof field.min === "number" && value < field.min) return `不能小于 ${field.min}`;
    if (typeof field.max === "number" && value > field.max) return `不能大于 ${field.max}`;
    return null;
  }
  if (field.type === "boolean") return typeof value === "boolean" ? null : "必须是布尔值（true / false）";
  const options = Array.isArray(field.options) ? field.options : [];
  const allowed = options.map((o) => String(o?.value));
  if (typeof value !== "string" && typeof value !== "number") return `必须是以下选项之一：${allowed.join(" / ")}`;
  return allowed.includes(String(value)) ? null : `必须是以下选项之一：${allowed.join(" / ")}`;
}

/**
 * 校验描述符里的 `settings` schema（不抛）。错误码固定 provider/invalid（描述符级）。
 * @param {unknown} settings
 * @returns {{ok:boolean, errors:{path:string, code:string, message:string}[]}}
 */
export function validateSettingsSchema(settings) {
  if (settings === undefined) return { ok: true, errors: [] };
  /** @type {{path:string, code:string, message:string}[]} */
  const errors = [];
  const bad = (path, message) => errors.push(err(path, message, "provider/invalid"));
  if (!Array.isArray(settings)) {
    bad("settings", "settings must be an array when present");
    return { ok: false, errors };
  }
  const seen = new Set();
  settings.forEach((field, index) => {
    const at = `settings[${index}]`;
    if (!isPlainObject(field)) {
      bad(at, "setting field must be an object");
      return;
    }
    for (const k of Object.keys(field)) if (!FIELD_KEYS.has(k)) bad(`${at}.${k}`, `unknown setting field property: ${k}`);
    if (typeof field.key !== "string" || !SETTING_KEY_PATTERN.test(field.key)) bad(`${at}.key`, "key must be a camelCase identifier (^[a-zA-Z][a-zA-Z0-9]*$)");
    else if (seen.has(field.key)) bad(`${at}.key`, `duplicate setting key: ${field.key}`);
    else seen.add(field.key);
    if (typeof field.label !== "string" || field.label.trim() === "") bad(`${at}.label`, "label must be a non-empty string");
    if (field.hint !== undefined && typeof field.hint !== "string") bad(`${at}.hint`, "hint must be a string when present");
    if (field.unit !== undefined && typeof field.unit !== "string") bad(`${at}.unit`, "unit must be a string when present");
    if (!SETTING_TYPES.includes(field.type)) {
      bad(`${at}.type`, `type must be one of ${SETTING_TYPES.join("|")}`);
      return;
    }
    if (field.type === "number") {
      for (const k of ["min", "max", "step"]) {
        if (field[k] !== undefined && (typeof field[k] !== "number" || !Number.isFinite(field[k]))) bad(`${at}.${k}`, `${k} must be a finite number when present`);
      }
      if (field.step !== undefined && !(field.step > 0)) bad(`${at}.step`, "step must be > 0");
      if (field.integer !== undefined && typeof field.integer !== "boolean") bad(`${at}.integer`, "integer must be a boolean when present");
      if (typeof field.min === "number" && typeof field.max === "number" && field.min > field.max) bad(`${at}.min`, "min must be <= max");
      if (typeof field.default !== "number" || !Number.isFinite(field.default)) bad(`${at}.default`, "default must be a finite number");
      else if (!errors.some((e) => e.path === `${at}.default`)) {
        const why = valueProblem(field, field.default);
        if (why) bad(`${at}.default`, `default ${why}`);
      }
      if (field.options !== undefined) bad(`${at}.options`, "options is only allowed for select settings");
    } else if (field.type === "boolean") {
      if (typeof field.default !== "boolean") bad(`${at}.default`, "default must be boolean");
      for (const k of ["min", "max", "step", "integer", "options"]) {
        if (field[k] !== undefined) bad(`${at}.${k}`, `${k} is only allowed for number/select settings`);
      }
    } else {
      if (!Array.isArray(field.options) || field.options.length === 0) {
        bad(`${at}.options`, "select settings need a non-empty options array");
      } else {
        const values = new Set();
        field.options.forEach((option, j) => {
          const oat = `${at}.options[${j}]`;
          if (!isPlainObject(option)) {
            bad(oat, "option must be an object");
            return;
          }
          if (typeof option.value !== "string" && typeof option.value !== "number") bad(`${oat}.value`, "option value must be a string or number");
          else if (values.has(String(option.value))) bad(`${oat}.value`, `duplicate option value: ${String(option.value)}`);
          else values.add(String(option.value));
          if (typeof option.label !== "string" || option.label.trim() === "") bad(`${oat}.label`, "option label must be a non-empty string");
        });
        if (!(typeof field.default === "string" || typeof field.default === "number") || !values.has(String(field.default))) {
          bad(`${at}.default`, "default must be one of options[].value");
        }
      }
      for (const k of ["min", "max", "step", "integer"]) {
        if (field[k] !== undefined) bad(`${at}.${k}`, `${k} is only allowed for number settings`);
      }
    }
  });
  return { ok: errors.length === 0, errors };
}

/** 一份 schema 的默认值表（顺序同 schema）。 */
export function defaultAlgorithmSettings(schema) {
  /** @type {Record<string, any>} */
  const out = {};
  for (const field of Array.isArray(schema) ? schema : []) {
    if (field && typeof field.key === "string") out[field.key] = field.default;
  }
  return out;
}

/**
 * 有效值：默认值 ← raw 里**合法**的值；未知 key / 坏值被忽略（回落默认）。从不抛。
 * @param {any} schema
 * @param {unknown} raw
 */
export function normalizeAlgorithmSettings(schema, raw) {
  const out = defaultAlgorithmSettings(schema);
  if (!isPlainObject(raw)) return out;
  for (const field of Array.isArray(schema) ? schema : []) {
    if (!field || typeof field.key !== "string") continue;
    if (!Object.prototype.hasOwnProperty.call(raw, field.key)) continue;
    if (valueProblem(field, raw[field.key]) === null) out[field.key] = raw[field.key];
  }
  return out;
}

/**
 * 保存前的严格校验：未知 key / 类型不对 / 超范围 / 不在选项里 → settings/invalid。
 * 允许只给部分字段（调用方与当前有效值合并）。
 * @param {any} schema
 * @param {unknown} values
 * @returns {{ok:boolean, errors:{path:string, code:string, message:string}[]}}
 */
export function validateAlgorithmSettings(schema, values) {
  if (!isPlainObject(values)) {
    return { ok: false, errors: [err("settings", "settings must be an object", "settings/invalid")] };
  }
  const fields = new Map();
  for (const field of Array.isArray(schema) ? schema : []) if (field && typeof field.key === "string") fields.set(field.key, field);
  /** @type {{path:string, code:string, message:string}[]} */
  const errors = [];
  for (const [key, value] of Object.entries(values)) {
    const field = fields.get(key);
    if (!field) {
      errors.push(err(`settings.${key}`, `unknown setting: ${key}`, "settings/invalid"));
      continue;
    }
    const why = valueProblem(field, value);
    if (why) errors.push(err(`settings.${key}`, `${key} ${why}`, "settings/invalid"));
  }
  return { ok: errors.length === 0, errors };
}

/** 两组值（都按同一 schema 归一后）是否逐字段相等（用于「是否已自定义」「是否等于默认」）。 */
export function sameAlgorithmSettings(schema, a, b) {
  const fields = Array.isArray(schema) ? schema : [];
  for (const field of fields) {
    if (!field || typeof field.key !== "string") continue;
    const av = a?.[field.key];
    const bv = b?.[field.key];
    if (av !== bv && !(Number.isNaN(av) && Number.isNaN(bv))) return false;
  }
  return true;
}
