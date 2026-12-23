import test from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_MEMORY_POLICY,
  validateMemoryPolicy,
  emptyMemoryRunState,
  tickMemoryCounter,
  memoryDue,
  applyMemoryRunOutcome,
} from "@morning-start/dsh-context-forge-core/contract/memory-auto.mjs";

const ticks = (n, which) => {
  let s = emptyMemoryRunState();
  for (let i = 0; i < n; i += 1) s = tickMemoryCounter(s, which);
  return s.sinceLast;
};

test("默认策略（用户 2026-12-23）：10 轮 / 100 步 / 5 次压缩；enabled、空闲兜底、agent 调用开；分钟关", () => {
  assert.equal(DEFAULT_MEMORY_POLICY.enabled, true);
  assert.equal(DEFAULT_MEMORY_POLICY.afterTurns, 10);
  assert.equal(DEFAULT_MEMORY_POLICY.afterSteps, 100);
  assert.equal(DEFAULT_MEMORY_POLICY.afterCompressions, 5);
  assert.equal(DEFAULT_MEMORY_POLICY.afterMinutes, 0);
  assert.equal(DEFAULT_MEMORY_POLICY.onSessionEnd, true);
  assert.equal(DEFAULT_MEMORY_POLICY.onAgentCall, true);
  assert.equal(validateMemoryPolicy(DEFAULT_MEMORY_POLICY).ok, true);
});

test("validateMemoryPolicy：类型/负数错就报（不抛）；partial 可校验", () => {
  const bad = validateMemoryPolicy({ enabled: "yes", afterTurns: -1, afterSteps: 1.5, afterCompressions: null, afterMinutes: "x", onSessionEnd: 1, onAgentCall: 0 });
  assert.equal(bad.ok, false);
  const paths = bad.errors.map((e) => e.path).sort();
  assert.deepEqual(paths, ["afterCompressions", "afterMinutes", "afterSteps", "afterTurns", "enabled", "onAgentCall", "onSessionEnd"]);
  assert.ok(bad.errors.every((e) => e.code === "memory/policy"));
  assert.equal(validateMemoryPolicy(null).ok, false);
  assert.equal(validateMemoryPolicy({ enabled: true, afterTurns: 0, afterSteps: 0, afterCompressions: 0, afterMinutes: 0, onSessionEnd: false, onAgentCall: false }).ok, true, "partial 但全字段合法即可");
});

test("memoryDue：阈值 OR —— 10 轮 / 100 步 / 5 压缩；9 轮 99 步 4 压缩不触发", () => {
  const p = DEFAULT_MEMORY_POLICY;
  const before = { turns: 9, steps: 99, compressions: 4 };
  assert.deepEqual(memoryDue(before, { policy: p }), { due: false, reasons: [] });
  assert.deepEqual(memoryDue({ ...before, turns: 10 }, { policy: p }), { due: true, reasons: ["turns"] });
  assert.deepEqual(memoryDue({ ...before, steps: 100 }, { policy: p }), { due: true, reasons: ["steps"] });
  assert.deepEqual(memoryDue({ ...before, compressions: 5 }, { policy: p }), { due: true, reasons: ["compressions"] });
  assert.deepEqual(memoryDue({ turns: 10, steps: 100, compressions: 5 }, { policy: p }), { due: true, reasons: ["turns", "steps", "compressions"] });
  assert.deepEqual(ticks(10, "turns"), { turns: 10, steps: 0, compressions: 0 });
  assert.deepEqual(memoryDue(ticks(10, "turns"), { policy: p }).due, true);
});

test("memoryDue：阈值 0 = 关掉该条件；enabled:false = 永不触发；afterMinutes 按墙钟且无 lastRunAt 不算", () => {
  const off = { ...DEFAULT_MEMORY_POLICY, afterTurns: 0, afterSteps: 0, afterCompressions: 0, afterMinutes: 0 };
  assert.equal(memoryDue({ turns: 999, steps: 999, compressions: 999 }, { policy: off }).due, false);
  assert.equal(memoryDue({ turns: 10, steps: 0, compressions: 0 }, { policy: { ...DEFAULT_MEMORY_POLICY, enabled: false } }).due, false);
  // 只开分钟：30 分钟；没有 lastRunAt 不算
  const minPolicy = { ...off, afterMinutes: 30 };
  assert.equal(memoryDue({}, { policy: minPolicy, now: 10_000_000, lastRunAt: null }).due, false);
  assert.equal(memoryDue({}, { policy: minPolicy, now: 1_000_000 + 29 * 60_000, lastRunAt: 1_000_000 }).due, false);
  assert.deepEqual(memoryDue({}, { policy: minPolicy, now: 1_000_000 + 30 * 60_000, lastRunAt: 1_000_000 }), { due: true, reasons: ["minutes"] });
  // 默认 afterMinutes=0：再久也不因时间触发
  assert.equal(memoryDue({ turns: 0, steps: 0, compressions: 0 }, { policy: DEFAULT_MEMORY_POLICY, now: 10_000_000_000, lastRunAt: 0 }).due, false);
});

test("applyMemoryRunOutcome：ok:true 清零计数 + 前移游标（不倒退）+ 记 lastRunAt；ok:false 不清零不前移", () => {
  let s = emptyMemoryRunState();
  for (let i = 0; i < 7; i += 1) s = tickMemoryCounter(s, "turns");
  s = tickMemoryCounter(s, "steps");
  s = tickMemoryCounter(s, "compressions");
  s = { ...s, lastSeq: 50 };

  const failed = applyMemoryRunOutcome(s, { ok: false, at: 1_000, lastSeq: 99 });
  assert.deepEqual(failed.sinceLast, { turns: 7, steps: 1, compressions: 1 }, "失败不清零");
  assert.equal(failed.lastSeq, 50, "失败不前移游标");
  assert.equal(failed.lastRunAt, null, "失败不记 lastRunAt");

  const ok = applyMemoryRunOutcome(s, { ok: true, at: 2_000, lastSeq: 99 });
  assert.deepEqual(ok.sinceLast, { turns: 0, steps: 0, compressions: 0 });
  assert.equal(ok.lastSeq, 99);
  assert.equal(ok.lastRunAt, 2_000);

  const noNew = applyMemoryRunOutcome(ok, { ok: true, at: 3_000, lastSeq: 42 });
  assert.equal(noNew.lastSeq, 99, "0 条也 ok:true → 清零但游标不倒退");
  assert.equal(noNew.lastRunAt, 3_000);

  // 0 条（lastSeq 没给）也算一次成功：清零计数
  let t = tickMemoryCounter(emptyMemoryRunState(), "compressions");
  t = applyMemoryRunOutcome(t, { ok: true, at: 4_000 });
  assert.deepEqual(t.sinceLast, { turns: 0, steps: 0, compressions: 0 });
  assert.equal(t.lastSeq, null);
});
