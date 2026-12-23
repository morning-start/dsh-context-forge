/**
 * contract/auto.mjs —— 自动压缩的触发与限制（策略 + 纯判定）。不读盘、不读时钟。
 *
 * 用户定的目标（2026-12-22）：上下文占用率一般维持在 **30%~50%**；默认压力阀位 **35%**；
 * 每个压缩算法可以带自己的阀位（`autoTrigger.pressureThreshold`），没有就用默认 0.35；
 * 也可以带自己的增长闸上限（`autoTrigger.growthFloorTokens`），没有就用策略的 growthFloorTokens。
 * （2026-12-23：修掉「provider 校验接受 growthFloorTokens 但 shouldAutoCompress 不消费」的缺口。）
 *
 * 于是判定是「两道闸 + 一道保险丝」（与 Haystack CompactionHook 的 compact_at / grow_by / 硬顶
 * 及 "target < trigger < window" 的水位纪律同构，见 docs/design/04）：
 *
 *   闸 A（压力阀）  usageRatio ≥ 阀位 P                 —— P = 算法自带 ?? 默认 0.35
 *   闸 B（增长闸）  距上次自动压缩以来新增 tokens ≥ G    —— G = min(growthFloorTokens, windowTokens × growthFloorRatio)
 *   保险丝（硬顶）  usageRatio ≥ ceilingRatio (0.50) 时**不等增长闸**，立刻压
 *   让路（天花板）  usageRatio ≥ yieldWatermark (0.80)  → 让给原生 compaction，自动压缩不碰
 *
 * 其它守门（沿用上一版，顺序见 shouldAutoCompress）：
 *   · enabled 默认 true（2026-12-23 用户要求：默认开启；enabled=false 才走 disabled）；usesModel=true 的算法默认不进自动通道；
 *   · 每会话最多 maxPerSession 次；两次之间至少 minStepsBetween 步；
 *   · 连续两次无收益 → 本会话自动压缩挂起（suspended-no-benefit）；
 *   · 目标保留比 targetRetention = 0.30（压完回落到 30% 附近，留在 30–50% 带内）。
 *
 * 「旧的基础」= 上一次自动压缩之后（autoRuns > 0）。第一次（autoRuns === 0）没有旧基线，
 * 只由压力阀与天花板决定 —— 否则首次永远要等"增长"，会漏掉本来就压着线的情况。
 */

/** @typedef {{
 * enabled:boolean, defaultPressureThreshold:number, targetRetention:number, ceilingRatio:number, yieldWatermark:number,
 * growthFloorTokens:number, growthFloorRatio:number, keepRecentTurns:number, maxPerSession:number, minStepsBetween:number,
 * timeoutMs:number, modelAlgorithmsAllowed:boolean, maxDropRatio:number, minRetainRatio:number }} AutoPolicy */

/** 用户给的默认阀位：35%。 */
export const DEFAULT_PRESSURE_THRESHOLD = 0.35;

/** 默认策略：开（2026-12-23 用户要求默认开启）；阀位 35%；带 30–50% 的水位纪律。 */
export const DEFAULT_AUTO_POLICY = Object.freeze({
  enabled: true,
  defaultPressureThreshold: DEFAULT_PRESSURE_THRESHOLD,
  targetRetention: 0.30,
  ceilingRatio: 0.50,
  yieldWatermark: 0.80,
  growthFloorTokens: 40000,
  growthFloorRatio: 0.05,
  keepRecentTurns: 2,
  maxPerSession: 3,
  minStepsBetween: 5,
  timeoutMs: 80,
  modelAlgorithmsAllowed: false,
  maxDropRatio: 0.5,
  minRetainRatio: 0.4,
});

/**
 * 三档只是把「保守/激进」的几颗数字拨一拨：阀位与增长闸。
 * （用户要的默认 = standard，阀位 35%。）
 */
export const AUTO_PRESETS = Object.freeze({
  conservative: Object.freeze({ ...DEFAULT_AUTO_POLICY, defaultPressureThreshold: 0.45, targetRetention: 0.38, ceilingRatio: 0.55, growthFloorTokens: 60000, growthFloorRatio: 0.08, maxPerSession: 1, minStepsBetween: 10, keepRecentTurns: 3 }),
  standard: Object.freeze({ ...DEFAULT_AUTO_POLICY }),
  aggressive: Object.freeze({ ...DEFAULT_AUTO_POLICY, defaultPressureThreshold: 0.30, targetRetention: 0.25, ceilingRatio: 0.45, growthFloorTokens: 20000, growthFloorRatio: 0.03, maxPerSession: 5, minStepsBetween: 3, keepRecentTurns: 1 }),
});

const FRACTIONS_OPEN = ["targetRetention", "growthFloorRatio"]; // [0,1] 里更严的另判
const FRACTIONS = ["defaultPressureThreshold", "ceilingRatio", "yieldWatermark", "growthFloorRatio", "maxDropRatio", "minRetainRatio", "targetRetention"];
const INTS = ["growthFloorTokens", "keepRecentTurns", "maxPerSession", "minStepsBetween", "timeoutMs"];
const BOOLS = ["enabled", "modelAlgorithmsAllowed"];

/**
 * 校验策略（不抛）。错误码 auto/policy + 字段路径。
 * @param {unknown} policy
 */
export function validateAutoPolicy(policy) {
  /** @type {{path:string, code:string, message:string}[]} */
  const errors = [];
  const bad = (path, message) => errors.push({ path, code: "auto/policy", message });
  if (typeof policy !== "object" || policy === null || Array.isArray(policy)) {
    return { ok: false, errors: [{ path: "", code: "auto/policy", message: "auto policy must be an object" }] };
  }
  const p = /** @type {any} */ (policy);
  for (const f of BOOLS) if (typeof p[f] !== "boolean") bad(f, `${f} must be boolean`);
  for (const f of FRACTIONS) if (typeof p[f] !== "number" || !Number.isFinite(p[f]) || p[f] < 0 || p[f] > 1) bad(f, `${f} must be a number in [0,1]`);
  for (const f of INTS) if (!Number.isInteger(p[f]) || p[f] < 0) bad(f, `${f} must be a non-negative integer`);
  for (const f of FRACTIONS_OPEN) if (!errors.some((e) => e.path === f) && !(p[f] > 0)) bad(f, `${f} must be > 0`);
  if (!errors.some((e) => ["defaultPressureThreshold", "yieldWatermark"].includes(e.path))) {
    if (!(p.defaultPressureThreshold < p.yieldWatermark)) bad("defaultPressureThreshold", "defaultPressureThreshold must be < yieldWatermark");
  }
  if (!errors.some((e) => ["targetRetention", "defaultPressureThreshold"].includes(e.path))) {
    if (!(p.targetRetention < p.defaultPressureThreshold)) bad("targetRetention", "targetRetention must be < defaultPressureThreshold (hysteresis)");
  }
  if (!errors.some((e) => ["ceilingRatio", "yieldWatermark"].includes(e.path))) {
    if (!(p.ceilingRatio > 0 && p.ceilingRatio <= p.yieldWatermark)) bad("ceilingRatio", "ceilingRatio must be in (0, yieldWatermark]");
  }
  if (!errors.some((e) => e.path === "ceilingRatio" || e.path === "defaultPressureThreshold")) {
    if (!(p.ceilingRatio >= p.defaultPressureThreshold)) bad("ceilingRatio", "ceilingRatio must be >= defaultPressureThreshold");
  }
  if (!errors.some((e) => ["minRetainRatio", "maxDropRatio"].includes(e.path))) {
    if (!(p.maxDropRatio > 0 && p.maxDropRatio <= 1)) bad("maxDropRatio", "maxDropRatio must be in (0,1]");
    if (!(p.minRetainRatio > 0 && p.minRetainRatio < 1)) bad("minRetainRatio", "minRetainRatio must be in (0,1)");
    if (p.maxDropRatio + p.minRetainRatio > 1.0000001) bad("minRetainRatio", "maxDropRatio + minRetainRatio must be <= 1");
  }
  if (!errors.some((e) => e.path === "timeoutMs") && !(p.timeoutMs > 0)) bad("timeoutMs", "timeoutMs must be > 0");
  return errors.length === 0 ? { ok: true, errors, policy: p } : { ok: false, errors };
}

/**
 * 某个压缩算法的有效阀位：算法自带 `autoTrigger.pressureThreshold` 优先，否则用策略默认（0.35）。
 * @param {AutoPolicy} policy
 * @param {{autoTrigger?: {pressureThreshold?: number}|null}} [algorithm]
 * @returns {{pressureThreshold:number, source:"algorithm"|"default"}}
 */
export function effectivePressureThreshold(policy, algorithm = null) {
  const own = algorithm?.autoTrigger?.pressureThreshold;
  if (typeof own === "number" && Number.isFinite(own) && own > 0 && own < 1) return { pressureThreshold: own, source: "algorithm" };
  const fallback = policy?.defaultPressureThreshold ?? DEFAULT_PRESSURE_THRESHOLD;
  return { pressureThreshold: fallback, source: "default" };
}

/**
 * 有效增长闸：`min(绝对上限, ceil(windowTokens × growthFloorRatio))`。
 * 绝对上限 = 算法自带 `autoTrigger.growthFloorTokens`（非负整数）优先，否则策略的 `growthFloorTokens`。
 * 窗口缩放比例 growthFloorRatio 始终用策略的（算法只覆盖那个绝对 token 数）。
 * 窗口未知（没给 windowTokens）时只用绝对上限。ratio=0 表示不按窗口缩放。
 * 算法自带 0 = 把增长闸关掉（与策略 growthFloorTokens:0 同义）。
 * @param {AutoPolicy} policy
 * @param {number|null|undefined} windowTokens
 * @param {{autoTrigger?: {growthFloorTokens?: number}|null}} [algorithm]
 */
export function effectiveGrowthFloor(policy, windowTokens, algorithm = null) {
  const own = algorithm?.autoTrigger?.growthFloorTokens;
  const abs = typeof own === "number" && Number.isInteger(own) && own >= 0
    ? own
    : Math.max(0, Number(policy?.growthFloorTokens) || 0);
  const ratio = Number(policy?.growthFloorRatio) || 0;
  const w = Number(windowTokens);
  if (!Number.isFinite(w) || w <= 0 || ratio <= 0) return abs;
  return Math.min(abs, Math.ceil(w * ratio));
}

/**
 * 自动压缩该不该跑：返回"第一个不过的理由"。纯函数。
 *
 * @param {AutoPolicy} policy
 * @param {{usageRatio:number, windowTokens?:number, autoRuns?:number, stepsSinceLast?:number, tokensGrownSinceLast?:number,
 *          consecutiveNoBenefit?:number, algorithmUsesModel?:boolean, algorithmAutoTrigger?:{pressureThreshold?:number, growthFloorTokens?:number}|null}} state
 * @returns {{run:boolean, reason:string, pressureThreshold:number, source:"algorithm"|"default", targetRetention?:number,
 *            growthFloorTokens?:number, ceilingBypassed?:boolean}}
 */
export function shouldAutoCompress(policy, state = {}) {
  const s = state ?? {};
  const pr = effectivePressureThreshold(policy, { autoTrigger: s.algorithmAutoTrigger ?? null });
  const base = { run: false, reason: "", pressureThreshold: pr.pressureThreshold, source: pr.source };
  if (!policy || policy.enabled !== true) return { ...base, reason: "disabled" };
  if (s.algorithmUsesModel === true && policy.modelAlgorithmsAllowed !== true) return { ...base, reason: "model-algorithm-not-allowed" };

  const usage = Number(s.usageRatio);
  if (!Number.isFinite(usage)) return { ...base, reason: "usage-unknown" };
  if (usage >= policy.yieldWatermark) return { ...base, reason: "yield-to-native-compaction" };
  if (usage < pr.pressureThreshold) return { ...base, reason: "below-pressure-threshold" };

  const autoRuns = Number.isFinite(s.autoRuns) ? s.autoRuns : 0;
  if (autoRuns >= policy.maxPerSession) return { ...base, reason: "max-runs-reached" };
  const noBenefit = Number.isFinite(s.consecutiveNoBenefit) ? s.consecutiveNoBenefit : 0;
  if (noBenefit >= 2) return { ...base, reason: "suspended-no-benefit" };
  if (autoRuns > 0 && Number.isFinite(s.stepsSinceLast) && s.stepsSinceLast < policy.minStepsBetween) {
    return { ...base, reason: "min-steps-cooldown" };
  }

  const algorithm = { autoTrigger: s.algorithmAutoTrigger ?? null };
  const growthFloorTokens = effectiveGrowthFloor(policy, s.windowTokens, algorithm);
  const aboveCeiling = usage >= policy.ceilingRatio;
  if (autoRuns > 0 && growthFloorTokens > 0) {
    const grown = Number.isFinite(s.tokensGrownSinceLast) ? s.tokensGrownSinceLast : 0;
    if (grown < growthFloorTokens) {
      if (!aboveCeiling) return { ...base, reason: "growth-floor-not-met", targetRetention: policy.targetRetention, growthFloorTokens };
      // 硬顶保险丝：已经到 50% 了，不等增长闸，立刻压。
      return { ...base, run: true, reason: "ok", targetRetention: policy.targetRetention, growthFloorTokens, ceilingBypassed: true };
    }
  }
  return { ...base, run: true, reason: "ok", targetRetention: policy.targetRetention, growthFloorTokens, ceilingBypassed: false };
}

/**
 * 一次自动压缩之后怎么记账：有收益吗？要不要挂起？
 * @param {AutoPolicy} policy
 * @param {{error?:unknown, droppedTokens?:number, compressibleTokens?:number, elapsedMs?:number, previousNoBenefit?:number, resultingUsageRatio?:number}} run
 */
export function recordAutoRun(policy, run = {}) {
  const noBenefitBefore = Number.isFinite(run.previousNoBenefit) ? run.previousNoBenefit : 0;
  const elapsedOk = run.elapsedMs === undefined || run.elapsedMs <= policy.timeoutMs;
  const dropped = Number(run.droppedTokens) || 0;
  const compressible = Number(run.compressibleTokens) || 0;
  const withinDropCap = compressible === 0 ? true : dropped / compressible <= policy.maxDropRatio + 1e-9;
  const retainedEnough = compressible === 0 ? true : dropped / compressible <= 1 - policy.minRetainRatio + 1e-9;
  const targetOk = run.resultingUsageRatio === undefined || run.resultingUsageRatio <= policy.targetRetention + 1e-9;
  const benefit = !run.error && elapsedOk && dropped > 0 && withinDropCap && retainedEnough && targetOk;
  const consecutiveNoBenefit = benefit ? 0 : noBenefitBefore + 1;
  return {
    benefit,
    consecutiveNoBenefit,
    suspended: consecutiveNoBenefit >= 2,
    reasons: [
      ...(run.error ? ["error"] : []),
      ...(!elapsedOk ? ["timeout"] : []),
      ...(dropped <= 0 ? ["no-drop"] : []),
      ...(dropped > 0 && !withinDropCap ? ["drop-cap-exceeded"] : []),
      ...(dropped > 0 && !retainedEnough ? ["retain-floor-broken"] : []),
      ...(dropped > 0 && !targetOk ? ["above-target"] : []),
    ],
  };
}