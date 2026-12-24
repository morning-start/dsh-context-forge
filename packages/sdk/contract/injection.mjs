/**
 * contract/injection.mjs —— 注入贡献（Injection）契约（v2.1 领域服务层）。
 *
 * 压缩与记忆都会在「步前」往上下文里注入一条自制消息（压缩的失败事实/热清单、记忆的召回卡）。
 * 宿主插件负责把注入合并进 decision.messages；这里只定义**贡献的形状、校验与合并规则**：
 *
 *   Injection = {
 *     slot: string,                   // 本步内唯一的注入槽（去重键，例如 "compression:hot" / "memory:recall"）
 *     priority: number,               // 整数；大的先注入（同值保持输入顺序）
 *     placement: "append"|"prepend"|"after-claimed",
 *     tokens: number,                 // 估算 token（缺省按 text 用 contract/tokens.mjs 估算）
 *     message: { role, id?, content:[{type:"text", text}], source:{kind, form?, ...} }
 *   }
 *
 *   · source.kind 是来源身份（例如 "dsh-context-forge"），source.form 是形状（"recall" / "hot-ledger"）；
 *   · 合并规则：先按 priority 降序（稳定），再按 slot 去重（先到先得），再按共享 budgetTokens 截断；
 *     超出预算的整条丢弃（记入 dropped，不切半条）；
 *   · 跨步/跨重启幂等由 provider 自己的状态（或宿主的 slot 账本）负责，mergeInjections 只做单步内合并。
 *
 * 校验失败错误码：injection/invalid（path 指到字段）。
 */
import { ContractError } from "./provider.mjs";
import { estimateTokens } from "./tokens.mjs";

export const INJECTION_PLACEMENTS = Object.freeze(["append", "prepend", "after-claimed"]);
export const INJECTION_ROLES = Object.freeze(["user", "assistant", "system"]);
export const DEFAULT_INJECTION_PLACEMENT = "append";
export const MAX_INJECTION_TEXT = 200_000;

function isObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

/** @param {unknown} text */
function messageTextOf(message) {
  if (!isObject(message)) return "";
  const content = Array.isArray(message.content) ? message.content : [];
  return content.filter((p) => isObject(p) && p.type === "text" && typeof p.text === "string").map((p) => p.text).join("\n");
}

/**
 * 校验一条已规范化的 Injection。不抛。
 * @param {unknown} inj
 * @returns {{ok:boolean, errors:{path:string, code:string, message:string}[]}}
 */
export function validateInjection(inj) {
  /** @type {{path:string, code:string, message:string}[]} */
  const errors = [];
  const bad = (path, message) => errors.push({ path, code: "injection/invalid", message });
  if (!isObject(inj)) return { ok: false, errors: [{ path: "", code: "injection/invalid", message: "injection must be an object" }] };
  const x = /** @type {any} */ (inj);
  if (typeof x.slot !== "string" || x.slot.trim() === "" || x.slot.length > 160) bad("slot", "slot must be a non-empty string (≤160 chars)");
  if (!Number.isInteger(x.priority)) bad("priority", "priority must be an integer");
  if (!Number.isInteger(x.tokens) || x.tokens < 0) bad("tokens", "tokens must be a non-negative integer");
  if (!INJECTION_PLACEMENTS.includes(x.placement)) bad("placement", `placement must be one of ${INJECTION_PLACEMENTS.join("|")}`);
  if (!isObject(x.message)) {
    bad("message", "message must be an object");
  } else {
    const m = x.message;
    if (!INJECTION_ROLES.includes(m.role)) bad("message.role", `message.role must be one of ${INJECTION_ROLES.join("|")}`);
    if (m.id !== undefined && (typeof m.id !== "string" || m.id.trim() === "")) bad("message.id", "message.id must be a non-empty string when present");
    if (!Array.isArray(m.content) || m.content.length === 0) {
      bad("message.content", "message.content must be a non-empty array of text parts");
    } else {
      for (let i = 0; i < m.content.length; i += 1) {
        const part = m.content[i];
        if (!isObject(part) || part.type !== "text" || typeof part.text !== "string" || part.text.trim() === "") {
          bad(`message.content[${i}]`, "message.content[i] must be {type:'text', text:<non-empty string>}");
        }
      }
      const textLen = messageTextOf(m).length;
      if (textLen > MAX_INJECTION_TEXT) bad("message.content", `injection text too long (${textLen} > ${MAX_INJECTION_TEXT})`);
    }
    if (!isObject(m.source)) {
      bad("message.source", "message.source must be an object");
    } else {
      if (typeof m.source.kind !== "string" || m.source.kind.trim() === "") bad("message.source.kind", "message.source.kind must be a non-empty string");
      if (m.source.form !== undefined && (typeof m.source.form !== "string" || m.source.form.trim() === "")) bad("message.source.form", "message.source.form must be a non-empty string when present");
    }
  }
  return { ok: errors.length === 0, errors };
}

/**
 * 从一条「注入贡献」构造规范化的 Injection（不合格直接抛 ContractError）。
 *
 * @param {{slot:string, kind:string, form?:string, text:string, role?:"user"|"assistant"|"system",
 *          id?:string, priority?:number, tokens?:number, placement?:string, source?:object}} input
 */
export function makeInjection(input = {}) {
  const x = isObject(input) ? /** @type {any} */ (input) : {};
  const source = { ...(isObject(x.source) ? x.source : {}), kind: typeof x.kind === "string" ? x.kind : x.source?.kind };
  if (x.form !== undefined) source.form = x.form;
  const text = typeof x.text === "string" ? x.text : "";
  const inj = {
    slot: x.slot,
    priority: Number.isInteger(x.priority) ? x.priority : 0,
    placement: x.placement === undefined ? DEFAULT_INJECTION_PLACEMENT : x.placement,
    tokens: Number.isInteger(x.tokens) ? x.tokens : estimateTokens(text),
    message: {
      role: x.role === undefined ? "user" : x.role,
      ...(x.id !== undefined ? { id: x.id } : {}),
      content: [{ type: "text", text }],
      source,
    },
  };
  const check = validateInjection(inj);
  if (!check.ok) {
    const first = check.errors[0];
    throw new ContractError(first.code, `injection invalid: ${first.path || "<root>"} — ${first.message}`, first.path);
  }
  return Object.freeze({
    ...inj,
    message: Object.freeze({
      ...inj.message,
      content: Object.freeze(inj.message.content.map((p) => Object.freeze({ ...p }))),
      source: Object.freeze(inj.message.source),
    }),
  });
}

/**
 * 批量校验（不抛）；错误 path 带 `[i].` 前缀。
 * @param {unknown} injections
 */
export function validateInjections(injections) {
  /** @type {{path:string, code:string, message:string}[]} */
  const errors = [];
  if (!Array.isArray(injections)) {
    return { ok: false, errors: [{ path: "", code: "injection/invalid", message: "injections must be an array" }] };
  }
  const slots = new Set();
  for (let i = 0; i < injections.length; i += 1) {
    const inj = injections[i];
    const check = validateInjection(inj);
    for (const e of check.errors) errors.push({ path: `injections[${i}].${e.path}`.replace(/\.$/, ""), code: e.code, message: e.message });
    if (check.ok) {
      if (slots.has(inj.slot)) errors.push({ path: `injections[${i}].slot`, code: "injection/invalid", message: `duplicate slot: ${inj.slot}` });
      else slots.add(inj.slot);
    }
  }
  return { ok: errors.length === 0, errors };
}

/**
 * 单步合并：priority 降序（稳定）→ slot 去重 → budgetTokens 截断。
 * 输入可以是原始贡献（makeInjection 可接受的形状）或已规范化的 Injection。
 *
 * @param {any[]} injections
 * @param {{budgetTokens?:number|null, validate?:boolean}} [options]  budgetTokens 缺省/null = 不限
 * @returns {{ok:boolean, injections:any[], dropped:{slot:string, reason:string}[], tokensEstimate:number, errors:any[]}}
 */
export function mergeInjections(injections, { budgetTokens = null, validate: _validate = true } = {}) {
  const errors = [];
  const dropped = [];
  const normalized = [];
  const list = Array.isArray(injections) ? injections : [];
  for (let i = 0; i < list.length; i += 1) {
    let inj = list[i];
    if (!isObject(inj) || !isObject(inj.message)) {
      // 允许直接传 makeInjection 的贡献形状
      try {
        inj = makeInjection(inj);
      } catch (error) {
        errors.push({ path: `injections[${i}]`, code: error?.code ?? "injection/invalid", message: String(error?.message ?? error) });
        continue;
      }
    } else {
      const check = validateInjection(inj);
      if (!check.ok) {
        for (const e of check.errors) errors.push({ path: `injections[${i}].${e.path}`, code: e.code, message: e.message });
        continue;
      }
    }
    normalized.push({ inj, index: i });
  }
  normalized.sort((a, b) => b.inj.priority - a.inj.priority || a.index - b.index);
  const seen = new Set();
  const kept = [];
  let total = 0;
  const budget = Number.isFinite(budgetTokens) && budgetTokens >= 0 ? budgetTokens : null;
  for (const { inj } of normalized) {
    if (seen.has(inj.slot)) {
      dropped.push({ slot: inj.slot, reason: "duplicate-slot" });
      continue;
    }
    seen.add(inj.slot);
    if (budget !== null && total + inj.tokens > budget) {
      dropped.push({ slot: inj.slot, reason: "budget" });
      continue;
    }
    total += inj.tokens;
    kept.push(inj);
  }
  return { ok: errors.length === 0, injections: kept, dropped, tokensEstimate: total, errors };
}

export default { INJECTION_PLACEMENTS, INJECTION_ROLES, DEFAULT_INJECTION_PLACEMENT, validateInjection, validateInjections, makeInjection, mergeInjections };
