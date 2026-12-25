import test from "node:test";
import assert from "node:assert/strict";

import { createRegistry } from "@morning-start/dsh-context-forge-sdk/contract/registry.mjs";
import { validateAlgorithmDescriptor, LIFECYCLE_STAGES } from "@morning-start/dsh-context-forge-sdk/contract/provider.mjs";
import { defaultSelection } from "@morning-start/dsh-context-forge-sdk/contract/selection.mjs";
import { buildCatalog, effectiveSelection } from "@morning-start/dsh-context-forge-sdk/contract/catalog.mjs";
import { BUILTIN, REGISTRY, DEFAULT_SELECTION } from "../algorithms/index.mjs";

const base = (id, extra = {}) => ({
  id,
  version: 1,
  title: id,
  deterministic: true,
  usesModel: false,
  run: () => ({}),
  ...extra,
});

test("lifecycle 校验：五态合法；deprecated 必须有 replacedBy 或 note；tags/avoidFor 形状", () => {
  assert.deepEqual([...LIFECYCLE_STAGES], ["experimental", "stable", "recommended", "deprecated", "retired"]);
  const ok = validateAlgorithmDescriptor("compression", base("ok", {
    lifecycle: { stage: "recommended", since: "0.1.16" },
    tags: ["零模型", "逐字出处"],
    avoidFor: ["需要多层摘要"],
  }));
  assert.equal(ok.ok, true, JSON.stringify(ok.errors));
  const badStage = validateAlgorithmDescriptor("compression", base("bad-stage", {
    lifecycle: { stage: "ancient", since: "0.1.16" },
  }));
  assert.equal(badStage.ok, false);
  assert.equal(badStage.errors.some((e) => e.path === "lifecycle.stage"), true);
  const badDeprecated = validateAlgorithmDescriptor("compression", base("bad-dep", {
    lifecycle: { stage: "deprecated", since: "0.1.16" },
  }));
  assert.equal(badDeprecated.ok, false);
  assert.equal(badDeprecated.errors.some((e) => e.path === "lifecycle.replacedBy"), true);
  const badTags = validateAlgorithmDescriptor("compression", base("bad-tags", { tags: "零模型" }));
  assert.equal(badTags.ok, false);
  assert.equal(badTags.errors.some((e) => e.path === "tags"), true);
});

test("defaultSelection：优先 recommended，其次 stable；跳过 deprecated/retired/experimental", () => {
  const registry = createRegistry({
    compression: [
      base("exp-comp", { lifecycle: { stage: "experimental", since: "1" } }),
      base("dep-comp", { lifecycle: { stage: "deprecated", since: "1", replacedBy: "stable-comp" } }),
      base("stable-comp", { lifecycle: { stage: "stable", since: "1" } }),
      base("rec-comp", { lifecycle: { stage: "recommended", since: "1" } }),
    ],
    memory: [
      base("stable-mem", { lifecycle: { stage: "stable", since: "1" } }),
      base("dep-mem", { lifecycle: { stage: "deprecated", since: "1", replacedBy: "stable-mem" } }),
    ],
  });
  assert.deepEqual(defaultSelection(registry), { compression: "rec-comp", memory: "stable-mem" });
});

test("默认选择：内置默认已切到 recommended 的 GFC + HR + UCE", () => {
  assert.deepEqual({ ...DEFAULT_SELECTION }, {
    compression: "goal-failure-constraint",
    memory: "semantic-hybrid-recall",
    extraction: "user-constraint-extractive",
  });
  assert.equal(defaultSelection(REGISTRY).compression, "goal-failure-constraint");
  assert.equal(defaultSelection(REGISTRY).memory, "semantic-hybrid-recall");
});

test("目录条目带 lifecycle / tags / avoidFor；内置旧算法为 deprecated 并给出替代", () => {
  const cat = buildCatalog(REGISTRY);
  const comp = Object.fromEntries(cat.sections[0].algorithms.map((a) => [a.id, a]));
  const mem = Object.fromEntries(cat.sections[1].algorithms.map((a) => [a.id, a]));
  assert.equal(comp["goal-failure-constraint"].lifecycle.stage, "recommended");
  assert.ok(comp["goal-failure-constraint"].tags.includes("零模型"));
  assert.ok(comp["goal-failure-constraint"].avoidFor.length > 0);
  assert.equal(comp["failure-first-extractive"].lifecycle.stage, "deprecated");
  assert.equal(comp["failure-first-extractive"].lifecycle.replacedBy, "goal-failure-constraint");
  assert.equal(comp["failure-first-extractive"].lifecycle.removeAfter, "0.3.0");
  assert.equal(mem["rule-recency-recall"].lifecycle.replacedBy, "semantic-hybrid-recall");
  assert.equal(mem["semantic-hybrid-recall"].lifecycle.stage, "recommended");
  // 第三方没写 lifecycle → 目录按 stable 暴露，不影响兼容
  const reg = createRegistry({ compression: [base("third-party-comp")], memory: [base("third-party-mem")] });
  const third = buildCatalog(reg);
  assert.equal(third.sections[0].algorithms[0].lifecycle.stage, "stable");
  assert.deepEqual(third.sections[0].algorithms[0].tags, []);
});

test("deprecated 选中：catalog 给迁移警告，effectiveSelection 仍可解析；retired 自动迁移到 replacedBy", () => {
  const cat = buildCatalog(REGISTRY, {
    selection: { compression: "failure-first-extractive", memory: "semantic-hybrid-recall", extraction: "user-constraint-extractive" },
  });
  const warn = cat.warnings.find((w) => w.code === "selection/deprecated" && w.kind === "compression");
  assert.ok(warn);
  assert.equal(warn.replacedBy, "goal-failure-constraint");
  const eff = effectiveSelection(REGISTRY, {
    compression: "failure-first-extractive",
    memory: "semantic-hybrid-recall",
    extraction: "user-constraint-extractive",
  });
  assert.equal(eff.saved, true);
  assert.equal(eff.selection.compression, "failure-first-extractive");
  assert.equal(eff.warnings.some((w) => w.code === "selection/deprecated"), true);

  // 模拟一个 retired 内置：应自动走 replacedBy，并标 saved:false
  const baseRegistry = createRegistry({
    compression: [base("old-comp", { lifecycle: { stage: "retired", since: "1", replacedBy: "new-comp" } }), base("new-comp")],
    memory: [base("mem-a")],
  });
  const migrated = effectiveSelection(baseRegistry, { compression: "old-comp", memory: "mem-a" });
  assert.equal(migrated.saved, false);
  assert.equal(migrated.selection.compression, "new-comp");
  assert.equal(migrated.warnings.some((w) => w.code === "selection/migrated"), true);
});

test("内置算法生命周期分布符合约定：3 推荐 / 5 稳定 / 7 弃用", () => {
  const all = [...BUILTIN.compression, ...BUILTIN.memory, ...BUILTIN.extraction];
  const counts = {};
  for (const d of all) counts[d.lifecycle.stage] = (counts[d.lifecycle.stage] ?? 0) + 1;
  assert.deepEqual(counts, { deprecated: 7, recommended: 3, stable: 5 });
  for (const d of all) {
    assert.ok(Array.isArray(d.tags) && d.tags.length > 0, `${d.id} needs tags`);
    assert.ok(Array.isArray(d.avoidFor) && d.avoidFor.length > 0, `${d.id} needs avoidFor`);
    if (d.lifecycle.stage === "deprecated") assert.ok(d.lifecycle.replacedBy, `${d.id} deprecated needs replacedBy`);
  }
});
