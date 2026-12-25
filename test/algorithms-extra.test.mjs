import test from "node:test";
import assert from "node:assert/strict";

import { compressGoalFailureConstraint } from "../algorithms/compression-goal-failure-constraint.mjs";
import { compressGoalRecentDecisions, createGoalRecentDecisionsSession } from "../algorithms/compression-goal-recent-decisions.mjs";
import { createGoalFailureSession } from "../algorithms/compression-goal-failure-constraint.mjs";
import { recallGraphAnchored, createGraphAnchoredSession } from "../algorithms/memory-graph-anchored.mjs";
import { recallEvidenceConsensus } from "../algorithms/memory-evidence-consensus.mjs";
import { validateDigest, verifyDigest } from "@morning-start/dsh-context-forge-sdk/contract/validate.mjs";
import { checkCompressionConformance, checkMemoryConformance } from "@morning-start/dsh-context-forge-sdk/contract/conformance.mjs";
import { REGISTRY } from "../algorithms/index.mjs";

const NOW = 1_800_000_000_000;
const ev = (seq, type, text, sourceKind = null) => ({
  type,
  seq,
  time: seq,
  data: type === "user/message"
    ? { content: [{ type: "text", text }], ...(sourceKind ? { source: { kind: sourceKind } } : {}) }
    : type === "assistant/message"
      ? { message: { content: [{ type: "text", text }] } }
      : { message: { content: [{ type: "text", text }] } },
});

const graph = {
  version: 1,
  nodes: { n1: { id: "n1", kind: "user", seq: 1 } },
  edges: { e1: { id: "e1", from: "n1", to: null, result: "failure", ts: 1, evidence: { start: 1, end: 3 } } },
};

test("GFC：初始目标 + 失败行 + 最近用户约束；注入消息不算；预算内逐字", () => {
  const events = [
    ev(1, "user/message", "真实用户的目标：不要动 app/"),
    ev(2, "user/message", "LEARNED: 注入消息不算", "chess-context"),
    ev(3, "tool/result", "boom\nerror: real failure\n[exit code: 1]"),
    ev(4, "user/message", "真实用户补充：README 也要更新"),
  ];
  const d = compressGoalFailureConstraint({ events, graph, episode: "ep-abcdefgh", budgetTokens: 500, now: NOW });
  assert.equal(d.items.some((i) => i.seq === 2), false);
  assert.equal(d.items.some((i) => i.seq === 1 && i.reason === "initial-goal"), true);
  assert.equal(d.items.some((i) => i.seq === 3 && i.role === "failure"), true);
  assert.equal(d.items.some((i) => i.seq === 4 && i.reason === "recent-user"), true);
  assert.equal(validateDigest(d).ok, true);
  assert.equal(verifyDigest(d, { events }).ok, true);
});

test("GRD：初始目标 + 最近助手消息（decision），不保留失败行", () => {
  const events = [
    ev(1, "user/message", "真实用户的目标：只回复一个字"),
    ev(2, "assistant/message", "决定：先跑测试"),
    ev(3, "assistant/message", "决定：再写文档"),
    ev(4, "tool/result", "error: not a decision"),
  ];
  const d = compressGoalRecentDecisions({ events, episode: "ep-abcdefgh", budgetTokens: 500 });
  assert.equal(d.items.some((i) => i.seq === 1 && i.role === "user"), true);
  assert.equal(d.items.some((i) => i.role === "decision"), true);
  assert.equal(d.items.some((i) => i.role === "failure"), false);
  assert.equal(validateDigest(d).ok, true);
  assert.equal(verifyDigest(d, { events }).ok, true);
});

test("GAR：当前图里的出处会被加权；无图时仍按词面召回", () => {
  const claims = [
    {
      id: "c-anchored",
      kind: "rule",
      scopeKey: "w:e:/demo",
      state: "observed",
      text: "提交前必须跑测试",
      support: [{ episode: "ep-aaaaaaaa", seq: 1, quote: "提交前必须跑测试", edgeId: "e1" }],
    },
    {
      id: "c-plain",
      kind: "rule",
      scopeKey: "w:e:/demo",
      state: "observed",
      text: "提交前必须跑测试",
      support: [{ episode: "ep-aaaaaaaa", seq: 2, quote: "提交前必须跑测试" }],
    },
  ];
  const withGraph = recallGraphAnchored({ claims, query: "提交前必须跑测试", scopeKey: "w:e:/demo", budgetTokens: 500, limit: 5, graph });
  assert.equal(withGraph.hits[0].claimId, "c-anchored");
  assert.ok(withGraph.hits[0].score > withGraph.hits[1].score);
  const noGraph = recallGraphAnchored({ claims, query: "提交前必须跑测试", scopeKey: "w:e:/demo", budgetTokens: 500, limit: 5, graph: null });
  assert.equal(noGraph.hits.length, 2);
  assert.equal(noGraph.hits[0].score, noGraph.hits[1].score);
});

test("ECR：多出处 / semantic 加权；无词面命中不召回", () => {
  const claims = [
    {
      id: "c-multi",
      kind: "rule",
      scopeKey: "w:e:/demo",
      state: "semantic",
      text: "提交前必须跑测试",
      support: [
        { episode: "ep-aaaaaaaa", seq: 1, quote: "提交前必须跑测试" },
        { episode: "ep-bbbbbbbb", seq: 2, quote: "提交前必须跑测试" },
      ],
    },
    {
      id: "c-single",
      kind: "rule",
      scopeKey: "w:e:/demo",
      state: "observed",
      text: "提交前必须跑测试",
      support: [{ episode: "ep-aaaaaaaa", seq: 3, quote: "提交前必须跑测试" }],
    },
  ];
  const r = recallEvidenceConsensus({ claims, query: "提交前必须跑测试", scopeKey: "w:e:/demo", budgetTokens: 500, limit: 5 });
  assert.equal(r.hits[0].claimId, "c-multi");
  assert.ok(r.hits[0].score > r.hits[1].score);
  assert.equal(recallEvidenceConsensus({ claims, query: "完全无关", scopeKey: "w:e:/demo" }).hits.length, 0);
});

test("新增内置算法都过一致性检查", async () => {
  const events = [
    ev(1, "user/message", "真实用户目标：不要动 app/"),
    ev(2, "tool/result", "boom\nerror: real failure\n[exit code: 1]"),
    ev(3, "assistant/message", "决定：只改 README"),
  ];
  const compSample = { events, graph, episode: "ep-abcdefgh", budgetTokens: 500, now: NOW };
  for (const id of ["goal-failure-constraint", "goal-and-recent-decisions"]) {
    const r = await checkCompressionConformance(REGISTRY.select("compression", id), compSample);
    assert.equal(r.ok, true, `${id}: ${JSON.stringify(r.errors)}`);
  }
  const claims = [
    { id: "c1", kind: "rule", scopeKey: "w:e:/demo", state: "observed", text: "提交前必须跑测试", support: [{ episode: "ep-aaaaaaaa", seq: 1, quote: "提交前必须跑测试", edgeId: "e1" }] },
    { id: "c2", kind: "rule", scopeKey: "w:e:/demo", state: "observed", text: "提交前必须跑测试", support: [{ episode: "ep-aaaaaaaa", seq: 2, quote: "提交前必须跑测试" }] },
  ];
  const memSample = { claims, query: "提交前必须跑测试", scopeKey: "w:e:/demo", budgetTokens: 300, limit: 5, now: NOW, graph };
  for (const id of ["lexical-graph-recall", "multi-evidence-recall"]) {
    const r = await checkMemoryConformance(REGISTRY.select("memory", id), memSample);
    assert.equal(r.ok, true, `${id}: ${JSON.stringify(r.errors)}`);
  }
});

test("GFC 对象会话：observe 记住初始目标；压缩输入不含目标时由 reinject 补回目标", () => {
  const values = new Map();
  const context = { state: { load: (key) => values.get(key) ?? null, save: (key, value) => values.set(key, value) }, settings: { maxQuoteChars: 200 } };
  const session = createGoalFailureSession(context);
  session.observe(ev(1, "user/message", "真实用户的目标：不要动 app/"));
  const out = session.compress({ events: [ev(3, "tool/result", "error: real failure")], graph, episode: "ep-abcdefgh", budgetTokens: 500, now: NOW });
  assert.equal(out.items.some((i) => i.reason === "initial-goal"), false, "输入不含目标 seq 时 digest 无法断言它");
  const injected = session.reinject({ compression: { digest: { items: out.items } } });
  assert.equal(injected.length, 1);
  assert.equal(injected[0].slot, "compression:goal");
  assert.match(injected[0].text, /不要动 app/);
  const withGoal = session.compress({ events: [ev(1, "user/message", "真实用户的目标：不要动 app/"), ev(3, "tool/result", "error: real failure")], graph, episode: "ep-abcdefgh", budgetTokens: 500, now: NOW });
  assert.equal(withGoal.items.some((i) => i.reason === "initial-goal"), true);
  assert.deepEqual(session.reinject({ compression: { digest: { items: withGoal.items } } }), []);
});

test("GRD 对象会话：observe 记住最近决定；reinject 在 digest 缺决定时补一条", () => {
  const values = new Map();
  const context = { state: { load: (key) => values.get(key) ?? null, save: (key, value) => values.set(key, value) }, settings: { maxQuoteChars: 200, recentAssistantMessages: 2 } };
  const session = createGoalRecentDecisionsSession(context);
  session.observe(ev(1, "user/message", "真实用户的目标：只回复一个字"));
  session.observe(ev(2, "assistant/message", "决定：先跑测试"));
  const injected = session.reinject({ compression: { digest: { items: [] } } });
  assert.equal(injected.some((i) => i.slot === "compression:goal"), true);
  assert.equal(injected.some((i) => i.slot === "compression:recent-decision"), true);
  assert.match(injected.find((i) => i.slot === "compression:recent-decision").text, /先跑测试/);
});

test("LGR 对象会话：图索引按 graph 对象缓存；refresh 清缓存", () => {
  const session = createGraphAnchoredSession();
  const claims = [{
    id: "c1",
    kind: "rule",
    scopeKey: "w:e:/demo",
    state: "observed",
    text: "提交前必须跑测试",
    support: [{ episode: "ep-aaaaaaaa", seq: 1, quote: "提交前必须跑测试", edgeId: "e1" }],
  }];
  const first = session.recall({ claims, query: "提交前必须跑测试", scopeKey: "w:e:/demo", budgetTokens: 300, graph });
  assert.equal(first.stats.graphCache, "miss");
  const second = session.recall({ claims, query: "提交前必须跑测试", scopeKey: "w:e:/demo", budgetTokens: 300, graph });
  assert.equal(second.stats.graphCache, "hit");
  session.refresh();
  const third = session.recall({ claims, query: "提交前必须跑测试", scopeKey: "w:e:/demo", budgetTokens: 300, graph });
  assert.equal(third.stats.graphCache, "miss");
  session.dispose();
});
