/**
 * contract/provider.mjs —— 算法提供方的契约（port）。
 *
 * 三种端口（compression / memory / extraction）各有一个定义函数；描述符（descriptor）就是"一个算法"的全部对外声明，
 * 宿主只通过 run(input) 调它，不关心内部实现。
 *
 *   compression: { id, version, title, description?, deterministic, usesModel, lossless?, run({events, graph, episode, budgetTokens, ...}) → digest }
 *   memory:      { id, version, title, description?, deterministic, usesModel, run({claims, query, scopeKey, budgetTokens, limit}) → recall }
 *
 * v2.1（领域服务层）：compression / memory 可以改用**对象形态** —— 提供
 *   createSession(context) → 会话对象（生命周期方法见 validateProviderSession），
 * 而不是纯函数 run；简单算法继续用 run，两种形态由同一份描述符校验接受（至少给一个）。
 * 对象会话由 SDK flows/session.mjs 的 openSession 驱动（observe / beforeStep / turnEnd / idle / archive / dispose）。
 *
 * 规则：
 *   · id = kebab-case（`^[a-z][a-z0-9]*(-[a-z0-9]+)*$`），全局唯一（由 registry 保证）；
 *   · version 是正整数；改语义 = 升 version（不升 = 契约违规，由使用方自己承担）；
 *   · `deterministic` 与 `usesModel` 必须显式声明（用户选择算法时最该先看的两件事）；
 *   · 描述符被 Object.freeze —— 注册后再改字段是不可能的。
 *
 * 校验失败一律抛 ContractError（code: provider/invalid，path 指到字段）。
 */
import { DIGEST_ROLES, DIGEST_MODES } from "./names.mjs";
import { validateSettingsSchema } from "./algorithm-settings.mjs";

export const PROVIDER_KINDS = Object.freeze(["compression", "memory", "extraction"]);
export const ID_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
export const LIFECYCLE_STAGES = Object.freeze(["experimental", "stable", "recommended", "deprecated", "retired"]);

export class ContractError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {string} [path]
   */
  constructor(code, message, path = "") {
    super(message);
    this.name = "ContractError";
    this.code = code;
    this.path = path;
  }
}

/**
 * @typedef {{path:string, code:string, message:string}} ProviderError
 */

/**
 * 校验一个描述符（不抛）。宿主与注册表都用它。
 * @param {"compression"|"memory"} kind
 * @param {unknown} def
 * @returns {{ok:boolean, errors:ProviderError[]}}
 */
export function validateAlgorithmDescriptor(kind, def) {
  /** @type {ProviderError[]} */
  const errors = [];
  const bad = (path, message) => errors.push({ path, code: "provider/invalid", message });
  if (!PROVIDER_KINDS.includes(kind)) {
    return { ok: false, errors: [{ path: "", code: "provider/unknown-kind", message: `unknown kind: ${String(kind)}` }] };
  }
  if (typeof def !== "object" || def === null || Array.isArray(def)) {
    return { ok: false, errors: [{ path: "", code: "provider/invalid", message: "algorithm descriptor must be an object" }] };
  }
  const d = /** @type {any} */ (def);
  if (typeof d.id !== "string" || !ID_PATTERN.test(d.id)) bad("id", `id must be kebab-case (${ID_PATTERN}), got ${JSON.stringify(d.id)}`);
  if (!Number.isInteger(d.version) || d.version < 1) bad("version", "version must be a positive integer");
  if (typeof d.title !== "string" || d.title.trim() === "") bad("title", "title must be a non-empty string");
  if (d.description !== undefined && typeof d.description !== "string") bad("description", "description must be a string when present");
  // v1.4：给设置页用的介绍字段（可选，但给了就要合形）
  if (d.summary !== undefined && (typeof d.summary !== "string" || d.summary.trim() === "")) bad("summary", "summary must be a non-empty string when present");
  if (d.bestFor !== undefined) {
    if (!Array.isArray(d.bestFor) || d.bestFor.some((x) => typeof x !== "string" || x.trim() === "")) bad("bestFor", "bestFor must be an array of non-empty strings when present");
  }
  // v2.5：算法生命周期 + 领域标签（设置页用来分组、显示推荐/弃用/退役与迁移信息）。
  if (d.lifecycle !== undefined) {
    const lc = d.lifecycle;
    if (typeof lc !== "object" || lc === null || Array.isArray(lc)) {
      bad("lifecycle", "lifecycle must be an object when present");
    } else {
      if (!LIFECYCLE_STAGES.includes(lc.stage)) bad("lifecycle.stage", `lifecycle.stage must be one of ${LIFECYCLE_STAGES.join("|")}`);
      if (typeof lc.since !== "string" || lc.since.trim() === "") bad("lifecycle.since", "lifecycle.since must be a non-empty string");
      if (lc.replacedBy !== undefined && lc.replacedBy !== null && (typeof lc.replacedBy !== "string" || !ID_PATTERN.test(lc.replacedBy))) {
        bad("lifecycle.replacedBy", "lifecycle.replacedBy must be a kebab-case id or null when present");
      }
      if (lc.removeAfter !== undefined && lc.removeAfter !== null && (typeof lc.removeAfter !== "string" || lc.removeAfter.trim() === "")) {
        bad("lifecycle.removeAfter", "lifecycle.removeAfter must be a non-empty string or null when present");
      }
      if (lc.note !== undefined && lc.note !== null && typeof lc.note !== "string") bad("lifecycle.note", "lifecycle.note must be a string when present");
      if (lc.stage === "deprecated" && !lc.replacedBy && !(typeof lc.note === "string" && lc.note.trim() !== "")) {
        bad("lifecycle.replacedBy", "deprecated algorithms need replacedBy or note");
      }
    }
  }
  if (d.tags !== undefined) {
    if (!Array.isArray(d.tags) || d.tags.some((x) => typeof x !== "string" || x.trim() === "")) bad("tags", "tags must be an array of non-empty strings when present");
  }
  if (d.avoidFor !== undefined) {
    if (!Array.isArray(d.avoidFor) || d.avoidFor.some((x) => typeof x !== "string" || x.trim() === "")) bad("avoidFor", "avoidFor must be an array of non-empty strings when present");
  }
  if (d.pairedWith !== undefined && d.pairedWith !== null && (typeof d.pairedWith !== "string" || !ID_PATTERN.test(d.pairedWith))) {
    bad("pairedWith", "pairedWith must be a kebab-case id or null when present");
  }
  const hasRun = typeof d.run === "function";
  const hasCreateSession = typeof d.createSession === "function";
  if (kind === "extraction") {
    // v2.1：写侧提取暂只支持纯函数 run（对象形态留给压缩/记忆）
    if (!hasRun) bad("run", "run must be a function");
  } else if (!hasRun && !hasCreateSession) {
    if (d.run !== undefined) bad("run", "run must be a function");
    else if (d.createSession !== undefined) bad("createSession", "createSession must be a function");
    else bad("run", "run must be a function (or provide createSession)");
  } else if (d.createSession !== undefined && !hasCreateSession) {
    bad("createSession", "createSession must be a function when present");
  }
  if (typeof d.deterministic !== "boolean") bad("deterministic", "deterministic must be declared (boolean)");
  if (typeof d.usesModel !== "boolean") bad("usesModel", "usesModel must be declared (boolean)");
  if (kind === "compression" && d.lossless !== undefined && typeof d.lossless !== "boolean") {
    bad("lossless", "lossless must be a boolean when present");
  }
  // v1.5：压缩算法可以自带自动触发阀位（没有就用全局默认 0.35）。
  if (kind === "compression" && d.autoTrigger !== undefined) {
    if (typeof d.autoTrigger !== "object" || d.autoTrigger === null || Array.isArray(d.autoTrigger)) {
      bad("autoTrigger", "autoTrigger must be an object when present");
    } else {
      const at = d.autoTrigger;
      if (at.pressureThreshold !== undefined) {
        if (typeof at.pressureThreshold !== "number" || !Number.isFinite(at.pressureThreshold) || !(at.pressureThreshold > 0 && at.pressureThreshold < 1)) {
          bad("autoTrigger.pressureThreshold", "autoTrigger.pressureThreshold must be a number in (0,1)");
        }
      }
      if (at.growthFloorTokens !== undefined && (!Number.isInteger(at.growthFloorTokens) || at.growthFloorTokens < 0)) {
        bad("autoTrigger.growthFloorTokens", "autoTrigger.growthFloorTokens must be a non-negative integer when present");
      }
    }
  }
  // v1.6-c：压缩算法的输出形态（缺省 extractive）。
  if (kind === "compression" && d.mode !== undefined && !DIGEST_MODES.includes(d.mode)) {
    bad("mode", `mode must be one of ${DIGEST_MODES.join("|")} when present`);
  }
  // v1.6-b：压缩算法可以声明它保证「至少保一条」的 digest 角色（重注入契约的机读版）。
  if (kind === "compression" && d.guarantees !== undefined) {
    if (!Array.isArray(d.guarantees) || d.guarantees.some((x) => typeof x !== "string" || !DIGEST_ROLES.includes(x)) || new Set(d.guarantees).size !== d.guarantees.length) {
      bad("guarantees", `guarantees must be an array of distinct digest roles (${DIGEST_ROLES.join("|")}) when present`);
    }
  }
  // v1.10：每算法可调参数 —— 描述符里声明的 settings schema（只声明；用户值在配置 algorithmSettings）。
  // 校验器把字段级错误原样带出（path=settings[i].…），错误码统一 provider/invalid（描述符不合格）。
  if (d.settings !== undefined) {
    const schemaCheck = validateSettingsSchema(d.settings);
    for (const e of schemaCheck.errors) errors.push({ path: e.path, code: "provider/invalid", message: e.message });
  }
  return { ok: errors.length === 0, errors };
}

/** @param {"compression"|"memory"} kind @param {unknown} def */
function define(kind, def) {
  const check = validateAlgorithmDescriptor(kind, def);
  if (!check.ok) {
    const first = check.errors[0];
    throw new ContractError(first.code, `${kind} descriptor invalid: ${first.path || "<root>"} — ${first.message}`, first.path);
  }
  return Object.freeze({ .../** @type {any} */ (def) });
}

/** @param {any} def */
export function defineCompressionAlgorithm(def) {
  return define("compression", def);
}

/** @param {any} def */
export function defineMemoryAlgorithm(def) {
  return define("memory", def);
}

/**
 * 写侧（v1.7）：记忆提取算法 —— 把会话事件变成待写入记忆的 claims[]。
 *   extraction: { id, version, title, summary?, description?, bestFor?, deterministic, usesModel, run({events, episode, scopeKey, budgetTokens, limit, now}) → claims[] }
 * 每条 claim 走既有 claim 形状（id, kind, scopeKey, support[{episode,seq,quote}]）；support.quote 必须逐字来自事件原文。
 * @param {any} def
 */
export function defineExtractionAlgorithm(def) {
  return define("extraction", def);
}

/** v2.1：对象形态会话的必需/可选方法（由 flows/session.mjs 调用；宿主只按这里列出的名字调）。 */
export const COMPRESSION_SESSION_METHODS = Object.freeze({
  required: Object.freeze(["compress"]),
  optional: Object.freeze(["observe", "shouldCompress", "reinject", "turnEnd", "idle", "archive", "dispose"]),
});

export const MEMORY_SESSION_METHODS = Object.freeze({
  required: Object.freeze(["recall"]),
  optional: Object.freeze(["observe", "inject", "turnEnd", "refresh", "consolidate", "idle", "archive", "dispose"]),
});

/**
 * v2.1：校验 createSession(context) 返回的对象（不抛）。
 * 必需方法缺失 / 存在但非函数 → provider/invalid（path = session.<method>）。
 * @param {"compression"|"memory"} kind
 * @param {unknown} session
 */
export function validateProviderSession(kind, session) {
  const spec = kind === "compression" ? COMPRESSION_SESSION_METHODS : kind === "memory" ? MEMORY_SESSION_METHODS : null;
  if (!spec) return { ok: false, errors: [{ path: "", code: "provider/unknown-kind", message: `unknown kind: ${String(kind)}` }] };
  if (typeof session !== "object" || session === null || Array.isArray(session)) {
    return { ok: false, errors: [{ path: "session", code: "provider/invalid", message: "createSession must return an object" }] };
  }
  /** @type {{path:string, code:string, message:string}[]} */
  const errors = [];
  const bad = (method, message) => errors.push({ path: `session.${method}`, code: "provider/invalid", message });
  for (const m of spec.required) if (typeof session[m] !== "function") bad(m, `session.${m} must be a function (required)`);
  for (const m of spec.optional) if (session[m] !== undefined && typeof session[m] !== "function") bad(m, `session.${m} must be a function when present`);
  return { ok: errors.length === 0, errors };
}
