/**
 * contract/auto.mjs —— 自动压缩的"限制范围"（策略 + 判定）。纯函数，不读盘、不调模型。
 *
 * 为什么单独一份：这一层回答的是"**什么时候、对什么、压多少、几次、花多久**"，
 * 是用户最该先看懂的安全边界，不能散在某个算法的实现里。
 *
 * 四道闸（缺一不可，按顺序判，`shouldAutoCompress` 返回第一个不过的理由）：
 *   ① 开关      policy.enabled 默认 false —— 自动压缩不默认开。
 *   ② 触发水位  usage ∈ [lowWatermark, highWatermark)：低于低水位不动；≥ 高水位让路给原生压缩。
 *               触发后要压到 targetRetention（占"已路由窗口"的比例）以下；压不到就不算数。
 *   ③ 作用范围  只有 keepRecentTurns 之前的"历史中段"能被抽；单次最多丢 maxDropRatio 的可压区 token，
 *               且保留至少 minRetainRatio。谁都不能碰的名单（system/工具/当前 user/未闭合 tool 对）在宿主侧。
 *   ④ 频率代价  每会话最多 maxPerSession 次；两次之间间隔 ≥ minStepsBetween 步且新增 ≥ minGrowthTokens；
 *               单次超时 timeoutMs；连续两次无收益 → 本会话自动压缩挂起；
 *               usesModel=true 的算法默认不进自动通道（modelAlgorithmsAllowed=false）。
 *
 * 这些数字是"默认档"，不是真理：三档预设（conservative / standard / aggressive）只改数字，不改判定逻辑。
 */

/** @typedef {{enabled:boolean, lowWatermark:number, highWatermark:number, targetRetention:number, maxDropRatio:number, minRetainRatio:number, keepRecentTurns:number, maxPerSession:number, minStepsBetween:number, minGrowthTokens:number, timeoutMs:number, modelAlgorithmsAllowed:boolean}} AutoPolicy */

/** 三档预设（都不含 enabled —— 开关单独给，默认关）。 */
export const AUTO_PRESETS = Object.freeze({
  conservative: Object.freeze({ lowWatermark: 0.65, highWatermark: 0.8, targetRetention: 0.55, maxDropRatio: 0.3, minRetainRatio: 0.6, keepRecentTurns: 3, maxPerSession: 1, minStepsBetween: 10, minGrowthTokens: 16000, timeoutMs: 60, modelAlgorithmsAllowed: false }),
  standard: Object.freeze({ lowWatermark: 0.55, highWatermark: 0.8, targetRetention: 0.45, maxDropRatio: 0.5, minRetainRatio: 0.4, keepRecentTurns: 2, maxPerSession: 3, minStepsBetween: 5, minGrowthTokens: 8000, timeoutMs: 80, modelAlgorithmsAllowed: false }),
  aggressive: Object.freeze({ lowWatermark: 0.45, highWatermark: 0.8, targetRetention: 0.35, maxDropRatio: 0.6, minRetainRatio: 0.3, keepRecentTurns: 1, maxPerSession: 5, minStepsBetween: 3, minGrowthTokens: 4000, timeoutMs: 120, modelAlgorithmsAllowed: false }),
});

/** 默认策略：standard + 关闭。 */
export const DEFAULT_AUTO_POLICY = Object.freeze({ enabled: false, ...AUTO_PRESETS.standard });

const FRACTION_FIELDS = ["lowWatermark", "highWatermark", "targetRetention", "maxDropRatio", "minRetainRatio"];
const INT_FIELDS = ["keepRecentTurns", "maxPerSession", "minStepsBetween", "minGrowthTokens", "timeoutMs"];
const BOOL_FIELDS = ["enabled", "modelAlgorithmsAllowed"];

/**
 * 校验策略（不抛）。错误码统一 auto/policy，path 指到字段。
 * @param {unknown} policy
 * @returns {{ok:boolean, errors:{path:string, code:string, message:string}[], policy?:AutoPolicy}}
 */
export function validateAutoPolicy(policy) {
  /** @type {{path:string, code:string, message:string}[]} */
  const errors = [];
  const bad = (path, message) => errors.push({ path, code: "auto/policy", message });
  if (typeof policy !== "object" || policy === null || Array.isArray(policy)) {
    return { ok: false, errors: [{ path: "", code: "auto/policy", message: "auto policy must be an object" }] };
  }
  const p = /** @type {any} */ (policy);
  for (const f of BOOL_FIELDS) if (typeof p[f] !== "boolean") bad(f, `${f} must be boolean`);
  for (const f of FRACTION_FIELDS) if (typeof p[f] !== "number" || !Number.isFinite(p[f]) || p[f] < 0 || p[f] > 1) bad(f, `${f} must be a number in [0,1]`);
  for (const f of INT_FIELDS) if (!Number.isInteger(p[f]) || p[f] < 0) bad(f, `${f} must be a non-negative integer`);
  if (!errors.some((e) => e.path === "lowWatermark" || e.path === "highWatermark")) {
    if (!(p.lowWatermark > 0)) bad("lowWatermark", "lowWatermark must be > 0");
    if (!(p.lowWatermark < p.highWatermark)) bad("lowWatermark", "lowWatermark must be < highWatermark");
  }
  if (!errors.some((e) => e.path === "targetRetention" || e.path === "lowWatermark")) {
    if (!(p.targetRetention > 0 && p.targetRetention < p.lowWatermark)) bad("targetRetention", "targetRetention must be in (0, lowWatermark)");
  }
  if (!errors.some((e) => e.path === "minRetainRatio" || e.path === "maxDropRatio")) {
    if (!(p.maxDropRatio > 0 && p.maxDropRatio <= 1)) bad("maxDropRatio", "maxDropRatio must be in (0,1]");
    if (!(p.minRetainRatio > 0 && p.minRetainRatio < 1)) bad("minRetainRatio", "minRetainRatio must be in (0,1)");
    if (p.maxDropRatio + p.minRetainRatio > 1.0000001) bad("minRetainRatio", "maxDropRatio + minRetainRatio must be <= 1");
  }
  if (!errors.some((e) => e.path === "timeoutMs")) {
    if (!(p.timeoutMs > 0)) bad("timeoutMs", "timeoutMs must be > 0");
  }
  return errors.length === 0 ? { ok: true, errors, policy: p } : { ok: false, errors };
}

/**
 * 自动压缩该不该跑：返回"第一个不过的理由"。纯函数、无时间依赖（时间由调用方换算成 steps/tokens）。
 *
 * @param {AutoPolicy} policy
 * @param {{usageRatio:number, autoRuns?:number, stepsSinceLast?:number, tokensGrownSinceLast?:number, consecutiveNoBenefit?:number, algorithmUsesModel?:boolean}} state
 * @returns {{run:boolean, reason:string, targetRetention?:number, maxDropRatio?:number}}
 */
export function shouldAutoCompress(policy, state = {}) {
  const s = state ?? {};
  if (!policy || policy.enabled !== true) return { run: false, reason: "disabled" };
  if (s.algorithmUsesModel === true && policy.modelAlgorithmsAllowed !== true) return { run: false, reason: "model-algorithm-not-allowed" };

  const usage = Number(s.usageRatio);
  if (!Number.isFinite(usage)) return { run: false, reason: "usage-unknown" };
  if (usage < policy.lowWatermark) return { run: false, reason: "below-low-watermark" };
  if (usage >= policy.highWatermark) return { run: false, reason: "yield-to-native-compaction" };

  const autoRuns = Number.isFinite(s.autoRuns) ? s.autoRuns : 0;
  if (autoRuns >= policy.maxPerSession) return { run: false, reason: "max-runs-reached" };

  const noBenefit = Number.isFinite(s.consecutiveNoBenefit) ? s.consecutiveNoBenefit : 0;
  if (noBenefit >= 2) return { run: false, reason: "suspended-no-benefit" };

  if (autoRuns > 0) {
    if (Number.isFinite(s.stepsSinceLast) && s.stepsSinceLast < policy.minStepsBetween) return { run: false, reason: "min-steps-cooldown" };
    if (Number.isFinite(s.tokensGrownSinceLast) && s.tokensGrownSinceLast < policy.minGrowthTokens) return { run: false, reason: "min-growth-cooldown" };
  }
  return { run: true, reason: "ok", targetRetention: policy.targetRetention, maxDropRatio: policy.maxDropRatio };
}

/**
 * 一次自动压缩之后怎么记账：有收益吗？要不要挂起？
 * @param {AutoPolicy} policy
 * @param {{error?:unknown, droppedTokens?:number, compressibleTokens?:number, elapsedMs?:number, previousNoBenefit?:number}} run
 */
export function recordAutoRun(policy, run = {}) {
  const noBenefitBefore = Number.isFinite(run.previousNoBenefit) ? run.previousNoBenefit : 0;
  const elapsedOk = run.elapsedMs === undefined || run.elapsedMs <= policy.timeoutMs;
  const dropped = Number(run.droppedTokens) || 0;
  const compressible = Number(run.compressibleTokens) || 0;
  const withinDropCap = compressible === 0 ? true : dropped / compressible <= policy.maxDropRatio + 1e-9;
  const retainedEnough = compressible === 0 ? true : dropped / compressible <= 1 - policy.minRetainRatio + 1e-9;
  const benefit = !run.error && elapsedOk && dropped > 0 && withinDropCap && retainedEnough;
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
    ],
  };
}