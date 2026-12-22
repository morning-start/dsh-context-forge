import test from "node:test";
import assert from "node:assert/strict";

import { AUTO_PRESETS, DEFAULT_AUTO_POLICY, validateAutoPolicy, shouldAutoCompress, recordAutoRun } from "../contract/auto.mjs";

const std = { ...DEFAULT_AUTO_POLICY, enabled: true };

test("默认策略：关、标准档，三档预设全部合法，且保守 < 标准 < 激进（更爱压）", () => {
  assert.equal(DEFAULT_AUTO_POLICY.enabled, false);
  for (const name of Object.keys(AUTO_PRESETS)) {
    const policy = { enabled: true, ...AUTO_PRESETS[name] };
    const r = validateAutoPolicy(policy);
    assert.equal(r.ok, true, `${name}: ${JSON.stringify(r.errors)}`);
  }
  const c = AUTO_PRESETS.conservative;
  const s = AUTO_PRESETS.standard;
  const a = AUTO_PRESETS.aggressive;
  assert.ok(c.lowWatermark > s.lowWatermark && s.lowWatermark > a.lowWatermark, "越激进越早触发（低水位更低）");
  assert.ok(c.maxDropRatio < s.maxDropRatio && s.maxDropRatio < a.maxDropRatio);
  assert.ok(c.maxPerSession < s.maxPerSession && s.maxPerSession < a.maxPerSession);
});

test("策略非法：给出 auto/policy 与字段路径", () => {
  const bad = [
    [{ ...std, lowWatermark: 0.9 }, "lowWatermark"],
    [{ ...std, targetRetention: 0.55 }, "targetRetention"],
    [{ ...std, maxDropRatio: 0.8, minRetainRatio: 0.5 }, "minRetainRatio"],
    [{ ...std, maxPerSession: -1 }, "maxPerSession"],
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

test("shouldAutoCompress：默认关；水位区间 [low, high)；≥ high 让路原生压缩", () => {
  const base = { usageRatio: 0.6, autoRuns: 0 };
  assert.equal(shouldAutoCompress(DEFAULT_AUTO_POLICY, base).reason, "disabled");
  assert.equal(shouldAutoCompress(std, { ...base, usageRatio: 0.54 }).reason, "below-low-watermark");
  assert.equal(shouldAutoCompress(std, { ...base, usageRatio: 0.55 }).reason, "ok");
  assert.equal(shouldAutoCompress(std, { ...base, usageRatio: 0.79 }).reason, "ok");
  assert.equal(shouldAutoCompress(std, { ...base, usageRatio: 0.8 }).reason, "yield-to-native-compaction");
  assert.equal(shouldAutoCompress(std, { ...base, usageRatio: NaN }).reason, "usage-unknown");
  const hit = shouldAutoCompress(std, base);
  assert.equal(hit.targetRetention, 0.45);
  assert.equal(hit.maxDropRatio, 0.5);
});

test("shouldAutoCompress：次数上限、步数/增长冷却、无收益挂起、模型算法默认不进自动通道", () => {
  const s = { usageRatio: 0.6, autoRuns: 1, stepsSinceLast: 10, tokensGrownSinceLast: 20000 };
  assert.equal(shouldAutoCompress(std, { ...s, autoRuns: 3 }).reason, "max-runs-reached");
  assert.equal(shouldAutoCompress(std, { ...s, stepsSinceLast: 2 }).reason, "min-steps-cooldown");
  assert.equal(shouldAutoCompress(std, { ...s, tokensGrownSinceLast: 1000 }).reason, "min-growth-cooldown");
  assert.equal(shouldAutoCompress(std, { ...s, consecutiveNoBenefit: 2 }).reason, "suspended-no-benefit");
  assert.equal(shouldAutoCompress(std, { ...s, algorithmUsesModel: true }).reason, "model-algorithm-not-allowed");
  assert.equal(shouldAutoCompress({ ...std, modelAlgorithmsAllowed: true }, { ...s, algorithmUsesModel: true }).reason, "ok");
  // 第一次（autoRuns=0）不受冷却约束
  assert.equal(shouldAutoCompress(std, { usageRatio: 0.6, autoRuns: 0, stepsSinceLast: 0, tokensGrownSinceLast: 0 }).reason, "ok");
});

test("recordAutoRun：有收益清零；连续两次无收益挂起；超 drop 上限或保留下限都不算收益", () => {
  assert.equal(recordAutoRun(std, { droppedTokens: 1000, compressibleTokens: 4000, elapsedMs: 30 }).benefit, true);
  const noDrop = recordAutoRun(std, { droppedTokens: 0, compressibleTokens: 4000, previousNoBenefit: 0 });
  assert.deepEqual([noDrop.benefit, noDrop.consecutiveNoBenefit, noDrop.suspended], [false, 1, false]);
  const twice = recordAutoRun(std, { droppedTokens: 0, previousNoBenefit: 1 });
  assert.equal(twice.suspended, true);
  const tooMuch = recordAutoRun(std, { droppedTokens: 3000, compressibleTokens: 4000 }); // 75% > maxDropRatio 50%
  assert.equal(tooMuch.benefit, false);
  assert.ok(tooMuch.reasons.includes("drop-cap-exceeded"));
  const timeout = recordAutoRun(std, { droppedTokens: 500, compressibleTokens: 4000, elapsedMs: 200 });
  assert.equal(timeout.benefit, false);
  assert.ok(timeout.reasons.includes("timeout"));
  const recovered = recordAutoRun(std, { droppedTokens: 500, compressibleTokens: 4000, previousNoBenefit: 1 });
  assert.deepEqual([recovered.benefit, recovered.consecutiveNoBenefit], [true, 0]);
});