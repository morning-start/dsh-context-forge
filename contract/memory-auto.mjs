/**
 * contract/memory-auto.mjs —— 记忆写侧自动提取的**策略 + 纯判定**（v1.8，设计 10 §1）。
 * 不读盘、不读时钟：状态与时间由调用方传进来（插件侧负责持久化与时钟）。
 *
 * 触发器 = 「距上次成功记忆写入（一次 ok:true 的提取，含 0 条）以来的累计量」的 OR：
 *   turns ≥ afterTurns  ||  steps ≥ afterSteps  ||  compressions ≥ afterCompressions  ||  minutes ≥ afterMinutes
 * 默认（用户 2026-12-23 定）：10 轮 / 100 步 / 5 次压缩；afterMinutes 默认 0（关）。
 * 任何阈值设 0 = 关掉这个条件；全部为 0 或 enabled=false ⇒ 永不自动触发。
 *
 * 计数在哪加由插件做（turn-stopping 加轮、pre-step 加步、自动压缩成功加压缩次数）；
 * 跑成功后 `applyMemoryRunOutcome(state,{ok:true,…})` 清零并前移游标；失败（ok:false）不清零、不前移（下次再试）。
 */
export const DEFAULT_MEMORY_POLICY = Object.freeze({
  enabled: true,
  afterTurns: 10,
  afterSteps: 100,
  afterCompressions: 5,
  afterMinutes: 0,
  onSessionEnd: true,
  onAgentCall: true,
});

export const EMPTY_MEMORY_SINCE = Object.freeze({ turns: 0, steps: 0, compressions: 0 });

const INTS = ["afterTurns", "afterSteps", "afterCompressions", "afterMinutes"];
const BOOLS = ["enabled", "onSessionEnd", "onAgentCall"];
const COUNTERS = ["turns", "steps", "compressions"];

/**
 * 校验策略（不抛）。错误码 memory/policy + 字段路径（与 compressing 的 auto/policy 同风格）。
 * @param {unknown} policy
 * @returns {{ok:boolean, errors:{path:string, code:string, message:string}[]}}
 */
export function validateMemoryPolicy(policy) {
  /** @type {{path:string, code:string, message:string}[]} */
  const errors = [];
  const bad = (path, message) => errors.push({ path, code: "memory/policy", message });
  if (typeof policy !== "object" || policy === null || Array.isArray(policy)) {
    return { ok: false, errors: [{ path: "", code: "memory/policy", message: "memory policy must be an object" }] };
  }
  const p = /** @type {any} */ (policy);
  for (const f of BOOLS) if (typeof p[f] !== "boolean") bad(f, `${f} must be boolean`);
  for (const f of INTS) if (!Number.isInteger(p[f]) || p[f] < 0) bad(f, `${f} must be a non-negative integer`);
  return { ok: errors.length === 0, errors };
}

/** 每会话自动记忆状态（持久化在 <home>/compress-memory-container/memory-auto/<sid>.json 的纯部分）。 */
export function emptyMemoryRunState() {
  return { lastSeq: null, sinceLast: { ...EMPTY_MEMORY_SINCE }, lastRunAt: null };
}

/** 计数器 +1（不可变返回；不认识的名字原样返回）。`which` ∈ turns | steps | compressions。 */
export function tickMemoryCounter(state, which) {
  if (!COUNTERS.includes(which)) return state;
  const base = state && typeof state === "object" ? state : emptyMemoryRunState();
  const since = base.sinceLast && typeof base.sinceLast === "object" ? base.sinceLast : {};
  return {
    ...base,
    sinceLast: {
      turns: Number.isInteger(since.turns) && since.turns >= 0 ? since.turns : 0,
      steps: Number.isInteger(since.steps) && since.steps >= 0 ? since.steps : 0,
      compressions: Number.isInteger(since.compressions) && since.compressions >= 0 ? since.compressions : 0,
      [which]: (Number.isInteger(since[which]) && since[which] >= 0 ? since[which] : 0) + 1,
    },
  };
}

/**
 * 到点了吗？只看策略与累计量（纯函数）。
 * @param {{turns?:number, steps?:number, compressions?:number}} sinceLast
 * @param {{policy?:any, now?:number, lastRunAt?:number|null}} [input]
 * @returns {{due:boolean, reasons:string[]}}
 */
export function memoryDue(sinceLast, { policy = DEFAULT_MEMORY_POLICY, now = null, lastRunAt = null } = {}) {
  const p = policy && typeof policy === "object" ? { ...DEFAULT_MEMORY_POLICY, ...policy } : DEFAULT_MEMORY_POLICY;
  if (p.enabled !== true) return { due: false, reasons: [] };
  const s = sinceLast && typeof sinceLast === "object" ? sinceLast : {};
  const reasons = [];
  const at = (name, value, threshold) => {
    if (Number.isInteger(threshold) && threshold > 0 && Number(value ?? 0) >= threshold) reasons.push(name);
  };
  at("turns", s.turns, p.afterTurns);
  at("steps", s.steps, p.afterSteps);
  at("compressions", s.compressions, p.afterCompressions);
  if (Number.isInteger(p.afterMinutes) && p.afterMinutes > 0 && Number.isFinite(now) && Number.isFinite(lastRunAt) && now - lastRunAt >= p.afterMinutes * 60_000) {
    reasons.push("minutes");
  }
  return { due: reasons.length > 0, reasons };
}

/**
 * 一次提取跑完后更新状态（纯）：
 *   ok:true  ⇒ 清零 sinceLast、记 lastRunAt、前移游标（lastSeq 取较大值；不倒退）
 *   ok:false ⇒ 什么都不动（计数保留、游标不动，下次再试）
 * @param {any} state
 * @param {{ok:boolean, at?:number, lastSeq?:number}} outcome
 */
export function applyMemoryRunOutcome(state, { ok, at = null, lastSeq = null } = {}) {
  const base = state && typeof state === "object" ? state : emptyMemoryRunState();
  if (!ok) {
    const since = base.sinceLast && typeof base.sinceLast === "object" ? base.sinceLast : {};
    return {
      ...base,
      sinceLast: { turns: Number(since.turns) || 0, steps: Number(since.steps) || 0, compressions: Number(since.compressions) || 0 },
    };
  }
  const prevSeq = Number.isInteger(base.lastSeq) ? base.lastSeq : -1;
  const nextSeq = Number.isInteger(lastSeq) ? Math.max(prevSeq, lastSeq) : base.lastSeq;
  return {
    ...base,
    lastSeq: nextSeq,
    sinceLast: { ...EMPTY_MEMORY_SINCE },
    lastRunAt: Number.isFinite(at) ? at : base.lastRunAt,
  };
}

export default {
  DEFAULT_MEMORY_POLICY,
  EMPTY_MEMORY_SINCE,
  validateMemoryPolicy,
  emptyMemoryRunState,
  tickMemoryCounter,
  memoryDue,
  applyMemoryRunOutcome,
};
