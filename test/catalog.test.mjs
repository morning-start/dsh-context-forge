import test from "node:test";
import assert from "node:assert/strict";

import { buildCatalog, effectiveSelection } from "@morning-start/dsh-context-forge-sdk/contract/catalog.mjs";
import { REGISTRY, DEFAULT_SELECTION } from "../algorithms/index.mjs";
import { createRegistry } from "@morning-start/dsh-context-forge-sdk/contract/registry.mjs";
import { BUILTIN } from "../algorithms/index.mjs";

test("目录：两个 section，压缩在上面、记忆在下面", () => {
  const cat = buildCatalog(REGISTRY);
  assert.equal(cat.sections.length, 3);
  assert.deepEqual(cat.sections.map((s) => s.kind), ["compression", "memory", "extraction"]);
  assert.equal(cat.sections[0].title, "压缩算法");
  assert.equal(cat.sections[1].title, "记忆算法");
  assert.equal(cat.sections[2].title, "记忆提取");
  assert.deepEqual(cat.sections[0].algorithms.map((a) => a.id), [
    "failure-first-extractive",
    "goal-and-recent-decisions",
    "goal-failure-constraint",
    "hierarchical-summary",
    "observation-masking",
    "structured-handoff",
    "tool-output-compact",
    "user-constraint-first",
  ]);
  assert.deepEqual(cat.sections[1].algorithms.map((a) => a.id), [
    "lexical-claim-recall",
    "lexical-graph-recall",
    "multi-evidence-recall",
    "rule-recency-recall",
    "semantic-hybrid-recall",
  ]);
});

test("每个算法都有介绍（summary）与擅长（bestFor）；元数据齐全", () => {
  const cat = buildCatalog(REGISTRY);
  const objectIds = new Set(["goal-failure-constraint", "goal-and-recent-decisions", "lexical-graph-recall", "hierarchical-summary"]);
  for (const section of cat.sections) {
    for (const a of section.algorithms) {
      assert.ok(a.title && a.summary && a.description, `${a.id} 缺 title/summary/description`);
      assert.ok(Array.isArray(a.bestFor) && a.bestFor.length > 0, `${a.id} 缺 bestFor`);
      assert.equal(typeof a.deterministic, "boolean");
      assert.equal(typeof a.usesModel, "boolean");
      assert.equal(a.session.form, objectIds.has(a.id) ? "object" : "function", `${a.id} 的执行形态`);
    }
  }
});

test("推荐只给成套匹配的：GFC ↔ HR 互相推荐；UCF 与 RPR 是普通算法 → recommendation 为 null，只介绍擅长", () => {
  const cat = buildCatalog(REGISTRY);
  const comp = Object.fromEntries(cat.sections[0].algorithms.map((a) => [a.id, a]));
  const mem = Object.fromEntries(cat.sections[1].algorithms.map((a) => [a.id, a]));
  assert.equal(comp["goal-failure-constraint"].recommendation.id, "semantic-hybrid-recall");
  assert.equal(comp["goal-failure-constraint"].recommendation.kind, "memory");
  assert.match(comp["goal-failure-constraint"].recommendation.text, /推荐搭配：.*混合召回/);
  assert.equal(mem["semantic-hybrid-recall"].recommendation.id, "goal-failure-constraint");
  assert.equal(mem["lexical-claim-recall"].recommendation, null);
  assert.equal(comp["user-constraint-first"].recommendation, null);
  assert.equal(mem["rule-recency-recall"].recommendation, null);
  assert.ok(comp["user-constraint-first"].bestFor.length > 0, "普通算法仍要有 擅长 标签");
  assert.deepEqual(cat.warnings, []);
});

test("pair 指向不存在的对方：不伪造推荐，记 provider/pair-unresolved 告警", () => {
  const reg = createRegistry({
    compression: [{ id: "fake-comp", version: 1, title: "假压缩", summary: "x", description: "x", bestFor: ["a"], pairedWith: "no-such-memory", deterministic: true, usesModel: false, run: () => ({}) }],
    memory: [{ id: "memory-a", version: 1, title: "甲记忆", summary: "x", description: "x", bestFor: ["b"], deterministic: true, usesModel: false, run: () => ({}) }],
  });
  const cat = buildCatalog(reg);
  assert.equal(cat.sections[0].algorithms[0].recommendation, null);
  assert.equal(cat.warnings[0].code, "provider/pair-unresolved");
});

test("effectiveSelection：没保存 → 默认 saved:false；保存的未知 id 退回默认", () => {
  const d = effectiveSelection(REGISTRY, null);
  assert.deepEqual(d.selection, { ...DEFAULT_SELECTION });
  assert.equal(d.saved, false);
  const ok = effectiveSelection(REGISTRY, { compression: "user-constraint-first", memory: "rule-recency-recall" });
  assert.equal(ok.saved, true);
  assert.deepEqual(ok.selection, { compression: "user-constraint-first", memory: "rule-recency-recall", extraction: "user-constraint-extractive" }, "v1.8：老配置（没写 extraction）补默认 UCE");
  const off = effectiveSelection(REGISTRY, { compression: "user-constraint-first", memory: "rule-recency-recall", extraction: null });
  assert.equal(off.saved, true);
  assert.deepEqual(off.selection, { compression: "user-constraint-first", memory: "rule-recency-recall" }, "显式 extraction:null = 关闭记忆写入");
  const ghost = effectiveSelection(REGISTRY, { compression: "ghost", memory: "lexical-claim-recall" });
  assert.equal(ghost.saved, false);
  assert.deepEqual(ghost.selection, { ...DEFAULT_SELECTION });
  const builtinCount = BUILTIN.compression.length + BUILTIN.memory.length;
  assert.equal(builtinCount, 13);
});
import { checkCompressionConformance, checkMemoryConformance } from "@morning-start/dsh-context-forge-sdk/contract/conformance.mjs";

test("八个内置算法都过一致性检查（新增的四个也一样）", async () => {
  const events = [
    { type: "user/message", seq: 1, time: 1, data: { content: [{ type: "text", text: "真实用户目标：不要动 app/" }], source: { kind: "user" } } },
    { type: "tool/result", seq: 2, time: 2, data: { message: { content: [{ type: "text", text: "boom\nerror: real failure\n[exit code: 1]" }] } } },
  ];
  const graph = {
    version: 1,
    nodes: { n1: { id: "n1", kind: "user", seq: 1 } },
    edges: { e1: { id: "e1", from: "n1", to: null, result: "failure", ts: 1, evidence: { start: 1, end: 2 } } },
  };
  const compSample = { events, graph, episode: "ep-abcdefgh", budgetTokens: 500, now: 1_800_000_000_000 };
  for (const id of REGISTRY.ids("compression")) {
    const r = await checkCompressionConformance(REGISTRY.select("compression", id), compSample);
    assert.equal(r.ok, true, `${id}: ${JSON.stringify(r.errors)}`);
  }
  const claims = [
    { id: "c1", kind: "rule", scopeKey: "w:e:/a", state: "observed", text: "提交前必须跑测试", occurredAt: 1_700_000_000_000, support: [{ episode: "ep-aaaaaaaa", seq: 5, quote: "提交前必须跑测试" }] },
    { id: "c2", kind: "antipattern", scopeKey: "w:e:/a", state: "observed", text: "提交前必须跑测试（坑）", support: [{ episode: "ep-aaaaaaaa", seq: 6, quote: "提交前必须跑测试（坑）" }] },
    { id: "c3", kind: "preference", scopeKey: "w:e:/b", state: "observed", text: "提交前必须跑测试（别的项目）", support: [{ episode: "ep-bbbbbbbb", seq: 7, quote: "提交前必须跑测试（别的项目）" }] },
  ];
  const memSample = { claims, query: "提交前必须跑测试", scopeKey: "w:e:/a", budgetTokens: 300, limit: 5, now: 1_800_000_000_000 };
  for (const id of REGISTRY.ids("memory")) {
    const r = await checkMemoryConformance(REGISTRY.select("memory", id), memSample);
    assert.equal(r.ok, true, `${id}: ${JSON.stringify(r.errors)}`);
  }
});

test("目录里每个压缩算法都带「自动触发阀位」：没有自带的显示默认 35%；自带的显示自己的并标 source=algorithm", () => {
  const cat = buildCatalog(REGISTRY);
  for (const a of cat.sections[0].algorithms) {
    assert.equal(a.autoTrigger.pressureThreshold, 0.35, `${a.id} 应默认 35%`);
    assert.equal(a.autoTrigger.source, "default");
  }
  for (const a of cat.sections[1].algorithms) assert.equal(a.autoTrigger, undefined, "记忆算法没有压力阀位");

  const reg = createRegistry({
    compression: [{ id: "my-valve", version: 1, title: "自带阀位", summary: "x", description: "x", bestFor: ["a"], deterministic: true, usesModel: false, autoTrigger: { pressureThreshold: 0.42 }, run: () => ({}) }],
    memory: [],
  });
  const custom = buildCatalog(reg);
  assert.deepEqual(custom.sections[0].algorithms[0].autoTrigger, { pressureThreshold: 0.42, source: "algorithm" });
});

test("目录 v1.6-b：压缩算法带 guarantees（FFE=[failure,user]、UCF=[user]）；记忆算法没有该字段", () => {
  const cat = buildCatalog(REGISTRY);
  const ffe = cat.sections[0].algorithms.find((a) => a.id === "failure-first-extractive");
  assert.deepEqual(ffe.guarantees, ["failure", "user"]);
  assert.deepEqual(cat.sections[0].algorithms.find((a) => a.id === "user-constraint-first").guarantees, ["user"]);
  for (const a of cat.sections[1].algorithms) assert.equal(a.guarantees, undefined);
});

test("目录 v1.6-c：压缩算法条目带 mode（缺省 extractive，generative 如实标）；记忆算法没有该字段", () => {
  const cat = buildCatalog(REGISTRY);
  for (const a of cat.sections[0].algorithms) {
    assert.equal(a.mode, ["structured-handoff", "hierarchical-summary"].includes(a.id) ? "generative" : "extractive", a.id);
  }
  for (const a of cat.sections[1].algorithms) assert.equal(a.mode, undefined);
  const reg = createRegistry({ compression: [{ id: "gen-x", version: 1, title: "x", deterministic: false, usesModel: true, mode: "generative", run: () => ({}) }], memory: [] });
  const c2 = buildCatalog(reg);
  assert.equal(c2.sections[0].algorithms[0].mode, "generative");
});

test("目录 v1.7-b：第三段「记忆提取」；无 provider 时 algorithms=[]（空态由设置页渲染）", () => {
  const cat = buildCatalog(REGISTRY);
  assert.equal(cat.sections[2].kind, "extraction");
  assert.equal(cat.sections[2].title, "记忆提取");
  assert.deepEqual(cat.sections[2].algorithms.map((a) => a.id), ["user-constraint-extractive", "user-model-evidence-extraction"], "内置 2 个提取器");
});
