import test from "node:test";
import assert from "node:assert/strict";

import {
  AUTO_PRESETS,
  DEFAULT_AUTO_POLICY,
  DEFAULT_PRESSURE_THRESHOLD,
  validateAutoPolicy,
  shouldAutoCompress,
  recordAutoRun,
  effectivePressureThreshold,
  effectiveGrowthFloor,
} from "@morning-start/dsh-context-forge-sdk/contract/auto.mjs";

const std = { ...DEFAULT_AUTO_POLICY, enabled: true };

test("默认：开（2026-12-23 改为默认开启）；阀位 35%；目标 30%；硬顶 50%；让路 80%；增长闸 40K 或窗口 5%（取小）", () => {
  assert.equal(DEFAULT_AUTO_POLICY.enabled, true);
  assert.equal(DEFAULT_PRESSURE_THRESHOLD, 0.35);
  assert.equal(DEFAULT_AUTO_POLICY.defaultPressureThreshold, 0.35);
  assert.equal(DEFAULT_AUTO_POLICY.targetRetention, 0.3);
  assert.equal(DEFAULT_AUTO_POLICY.ceilingRatio, 0.5);
  assert.equal(DEFAULT_AUTO_POLICY.yieldWatermark, 0.8);
  assert.equal(validateAutoPolicy(DEFAULT_AUTO_POLICY).ok, true, JSON.stringify(validateAutoPolicy(DEFAULT_AUTO_POLICY).errors));
  for (const name of Object.keys(AUTO_PRESETS)) {
    assert.equal(validateAutoPolicy(AUTO_PRESETS[name]).ok, true, `${name}: ${JSON.stringify(validateAutoPolicy(AUTO_PRESETS[name]).errors)}`);
    assert.equal(AUTO_PRESETS[name].enabled, true, `${name} 三档都继承默认开启`);
  }
  // 越保守阀位越高、增长闸越大；越激进越早
  assert.ok(AUTO_PRESETS.conservative.defaultPressureThreshold > AUTO_PRESETS.standard.defaultPressureThreshold);
  assert.ok(AUTO_PRESETS.standard.defaultPressureThreshold > AUTO_PRESETS.aggressive.defaultPressureThreshold);
  assert.ok(AUTO_PRESETS.conservative.growthFloorTokens > AUTO_PRESETS.aggressive.growthFloorTokens);
});

test("策略非法：auto/policy + 字段路径", () => {
  const bad = [
    [{ ...std, targetRetention: 0.4 }, "targetRetention"], // 目标 >= 阀位（没有滞回）
    [{ ...std, ceilingRatio: 0.3 }, "ceilingRatio"], // 硬顶 < 阀位
    [{ ...std, ceilingRatio: 0.9 }, "ceilingRatio"], // 硬顶 > 让路
    [{ ...std, defaultPressureThreshold: 0.85 }, "defaultPressureThreshold"],
    [{ ...std, growthFloorRatio: 0 }, "growthFloorRatio"],
    [{ ...std, timeoutMs: 0 }, "timeoutMs"],
    [{ ...std, enabled: "yes" }, "enabled"],
  ];
  for (const [policy, path] of bad) {
    const r = validateAutoPolicy(policy);
    assert.equal(r.ok, false, JSON.stringify(policy));
    assert.equal(r.errors[0].code, "auto/policy");
    assert.ok(r.errors.some((e) => e.path === path), `${JSON.stringify(policy)} → ${JSON.stringify(r.errors)}`);
  }
  assert.equal(validateAutoPolicy(null).ok, false);
});

test("有效阀位：算法自带优先，否则默认 35%；非法自带值退回默认", () => {
  assert.deepEqual(effectivePressureThreshold(std, null), { pressureThreshold: 0.35, source: "default" });
  assert.deepEqual(effectivePressureThreshold(std, { autoTrigger: { pressureThreshold: 0.42 } }), { pressureThreshold: 0.42, source: "algorithm" });
  assert.deepEqual(effectivePressureThreshold(std, { autoTrigger: {} }), { pressureThreshold: 0.35, source: "default" });
  assert.deepEqual(effectivePressureThreshold(std, { autoTrigger: { pressureThreshold: 1 } }), { pressureThreshold: 0.35, source: "default" });
});

test("有效增长闸：min(growthFloorTokens, ceil(window × ratio))", () => {
  assert.equal(effectiveGrowthFloor(std, 1_000_000), 40000); // min(40000, 50000)
  assert.equal(effectiveGrowthFloor(std, 200_000), 10000); // min(40000, 10000)
  assert.equal(effectiveGrowthFloor(std, 100_000), 5000);
  assert.equal(effectiveGrowthFloor(std, undefined), 40000);
  assert.equal(effectiveGrowthFloor({ ...std, growthFloorRatio: 0 }, 100_000), 40000);
});

test("shouldAutoCompress：关 / 模型算法 / 未知 usage / ≥80% 让路 / <35% 不触发 / =35% 触发", () => {
  const base = { usageRatio: 0.4, autoRuns: 0, windowTokens: 1_000_000 };
  assert.equal(shouldAutoCompress({ ...DEFAULT_AUTO_POLICY, enabled: false }, base).reason, "disabled", "enabled=false 才走 disabled");
  assert.equal(shouldAutoCompress(DEFAULT_AUTO_POLICY, base).run, true, "默认开启：0.4 ≥ 0.35 直接可压");
  assert.equal(shouldAutoCompress(std, { ...base, algorithmUsesModel: true }).reason, "model-algorithm-not-allowed");
  assert.equal(shouldAutoCompress({ ...std, modelAlgorithmsAllowed: true }, { ...base, algorithmUsesModel: true }).reason, "ok");
  assert.equal(shouldAutoCompress(std, { ...base, usageRatio: NaN }).reason, "usage-unknown");
  assert.equal(shouldAutoCompress(std, { ...base, usageRatio: 0.8 }).reason, "yield-to-native-compaction");
  assert.equal(shouldAutoCompress(std, { ...base, usageRatio: 0.34 }).reason, "below-pressure-threshold");
  const at = shouldAutoCompress(std, { ...base, usageRatio: 0.35 });
  assert.equal(at.run, true);
  assert.equal(at.reason, "ok");
  assert.equal(at.pressureThreshold, 0.35);
  assert.equal(at.targetRetention, 0.3);
  assert.equal(at.source, "default");
});

test("增长闸：第一次不看增长；之后要 ≥ 增长闸（给 windowTokens 就按窗口 5% 缩放）", () => {
  const first = { usageRatio: 0.4, autoRuns: 0, tokensGrownSinceLast: 0, windowTokens: 1_000_000 };
  assert.equal(shouldAutoCompress(std, first).run, true, "第一次没有旧基线，只看压力阀");

  const again = { usageRatio: 0.4, autoRuns: 1, stepsSinceLast: 10, windowTokens: 1_000_000 };
  assert.equal(shouldAutoCompress(std, { ...again, tokensGrownSinceLast: 39999 }).reason, "growth-floor-not-met");
  assert.equal(shouldAutoCompress(std, { ...again, tokensGrownSinceLast: 40000 }).run, true);
  const small = { ...again, windowTokens: 200_000 };
  assert.equal(shouldAutoCompress(std, { ...small, tokensGrownSinceLast: 9999 }).reason, "growth-floor-not-met");
  assert.equal(shouldAutoCompress(std, { ...small, tokensGrownSinceLast: 10000 }).run, true);
});

test("硬顶保险丝：usage ≥ 50% 时不等增长闸，立刻压（ceilingBypassed）", () => {
  const s = { usageRatio: 0.52, autoRuns: 2, stepsSinceLast: 10, tokensGrownSinceLast: 100, windowTokens: 1_000_000 };
  const r = shouldAutoCompress(std, s);
  assert.equal(r.run, true);
  assert.equal(r.ceilingBypassed, true);
  // 同时仍受让路水位与最小间隔约束
  assert.equal(shouldAutoCompress(std, { ...s, usageRatio: 0.81 }).reason, "yield-to-native-compaction");
  assert.equal(shouldAutoCompress(std, { ...s, autoRuns: 3 }).run, true, "没有每会话次数上限");
  // 步数冷却仍在硬顶之前判：太密也不连压
  assert.equal(shouldAutoCompress(std, { ...s, stepsSinceLast: 1 }).reason, "min-steps-cooldown");
});

test("每压缩算法可以自带阀位：0.45 的算法在 0.40 不触发、0.46 才触发；不带的用 0.35", () => {
  const custom = { pressureThreshold: 0.45 }; // state.algorithmAutoTrigger = 算法描述符的 autoTrigger 对象
  const base = { autoRuns: 0, windowTokens: 1_000_000 };
  const low = shouldAutoCompress(std, { ...base, usageRatio: 0.4, algorithmAutoTrigger: custom });
  assert.equal(low.run, false);
  assert.equal(low.reason, "below-pressure-threshold");
  assert.equal(low.pressureThreshold, 0.45);
  assert.equal(low.source, "algorithm");
  const high = shouldAutoCompress(std, { ...base, usageRatio: 0.46, algorithmAutoTrigger: custom });
  assert.equal(high.run, true);
  assert.equal(high.pressureThreshold, 0.45);
  assert.equal(shouldAutoCompress(std, { ...base, usageRatio: 0.4, algorithmAutoTrigger: null }).run, true, "不带的用默认 35%");
});

test("没有每会话次数上限、不会因无收益挂起；只由最小间隔/增长闸等控制节奏", () => {
  const s = { usageRatio: 0.4, autoRuns: 1, stepsSinceLast: 10, tokensGrownSinceLast: 99999, windowTokens: 1_000_000 };
  assert.equal(shouldAutoCompress(std, { ...s, autoRuns: 3 }).run, true);
  assert.equal(shouldAutoCompress(std, { ...s, autoRuns: 99, consecutiveNoBenefit: 9 }).run, true);
  assert.equal(shouldAutoCompress(std, { ...s, stepsSinceLast: 1 }).reason, "min-steps-cooldown");
});

test("recordAutoRun：有收益清零；无收益只记诊断（suspended 不再作为闸门）；超 drop 上限 / 超时 / 压完仍高于目标都不算收益", () => {
  assert.equal(recordAutoRun(std, { droppedTokens: 1000, compressibleTokens: 4000, elapsedMs: 30, resultingUsageRatio: 0.3 }).benefit, true);
  const noDrop = recordAutoRun(std, { droppedTokens: 0, compressibleTokens: 4000, previousNoBenefit: 0 });
  assert.deepEqual([noDrop.benefit, noDrop.consecutiveNoBenefit, noDrop.suspended], [false, 1, false]);
  assert.equal(recordAutoRun(std, { droppedTokens: 0, previousNoBenefit: 1 }).suspended, false);
  const tooMuch = recordAutoRun(std, { droppedTokens: 3000, compressibleTokens: 4000 });
  assert.equal(tooMuch.benefit, false);
  assert.ok(tooMuch.reasons.includes("drop-cap-exceeded"));
  const timeout = recordAutoRun(std, { droppedTokens: 500, compressibleTokens: 4000, elapsedMs: 200 });
  assert.ok(timeout.reasons.includes("timeout"));
  const aboveTarget = recordAutoRun(std, { droppedTokens: 500, compressibleTokens: 4000, resultingUsageRatio: 0.36 });
  assert.equal(aboveTarget.benefit, false);
  assert.ok(aboveTarget.reasons.includes("above-target"));
  const recovered = recordAutoRun(std, { droppedTokens: 500, compressibleTokens: 4000, previousNoBenefit: 1, resultingUsageRatio: 0.29 });
  assert.deepEqual([recovered.benefit, recovered.consecutiveNoBenefit], [true, 0]);
});
test("有效增长闸：算法自带 autoTrigger.growthFloorTokens 覆盖绝对上限（仍与窗口×ratio 取小；0=关；非法值退回策略）", () => {
  const algo = (n) => ({ autoTrigger: { growthFloorTokens: n } });
  assert.equal(effectiveGrowthFloor(DEFAULT_AUTO_POLICY, 1_000_000, algo(5000)), 5000, "min(5000, 50000)=5000：覆盖 40000");
  assert.equal(effectiveGrowthFloor(DEFAULT_AUTO_POLICY, 100_000, algo(20000)), 5000, "窗口 5% 的缩放仍然生效：min(20000, 5000)=5000");
  assert.equal(effectiveGrowthFloor(DEFAULT_AUTO_POLICY, 1_000_000, algo(60000)), 50000, "min(60000, 50000)=50000");
  assert.equal(effectiveGrowthFloor(DEFAULT_AUTO_POLICY, 1_000_000, algo(0)), 0, "0 = 关掉增长闸");
  assert.equal(effectiveGrowthFloor(DEFAULT_AUTO_POLICY, 1_000_000, { autoTrigger: {} }), 40000, "没写 → 用策略的");
  assert.equal(effectiveGrowthFloor(DEFAULT_AUTO_POLICY, 1_000_000, null), 40000);
  assert.equal(effectiveGrowthFloor(DEFAULT_AUTO_POLICY, 1_000_000, algo(-1)), 40000, "非法（负）→ 退回策略");
  assert.equal(effectiveGrowthFloor(DEFAULT_AUTO_POLICY, 1_000_000, algo(1.5)), 40000, "非法（非整数）→ 退回策略");
  assert.equal(effectiveGrowthFloor({ ...DEFAULT_AUTO_POLICY, growthFloorRatio: 0 }, 1_000_000, algo(5000)), 5000, "ratio=0 时不按窗口缩放");
});

test("shouldAutoCompress：每压缩算法的增长闸生效 —— 同一水位/步数，全局闸 1000 拦、算法闸 500 放行", () => {
  const after = { usageRatio: 0.4, autoRuns: 1, stepsSinceLast: 10, windowTokens: 20_000, tokensGrownSinceLast: 900 };
  const blocked = shouldAutoCompress(std, after);
  assert.equal(blocked.reason, "growth-floor-not-met");
  assert.equal(blocked.growthFloorTokens, 1000, "策略闸 min(40000, ceil(20000×5%)=1000)");

  const allowed = shouldAutoCompress(std, { ...after, algorithmAutoTrigger: { growthFloorTokens: 500 } });
  assert.equal(allowed.run, true);
  assert.equal(allowed.reason, "ok");
  assert.equal(allowed.growthFloorTokens, 500, "算法自带 500 覆盖绝对上限（min(500, 1000)=500）");

  const off = shouldAutoCompress(std, { ...after, tokensGrownSinceLast: 0, algorithmAutoTrigger: { growthFloorTokens: 0 } });
  assert.equal(off.run, true, "算法自带 0 → 增长闸关掉");
  assert.equal(off.growthFloorTokens, 0);

  const capped = shouldAutoCompress(std, { ...after, algorithmAutoTrigger: { growthFloorTokens: 8000 } });
  assert.equal(capped.growthFloorTokens, 1000, "自带更大数也受窗口×5% 限制");
  assert.equal(capped.reason, "growth-floor-not-met");

  // 只有带 growthFloorTokens 的算法不影响压力阀/阀位判定
  const valve = shouldAutoCompress(std, { usageRatio: 0.34, autoRuns: 0, windowTokens: 20_000, algorithmAutoTrigger: { growthFloorTokens: 500 } });
  assert.equal(valve.reason, "below-pressure-threshold");
});
