import test from "node:test";
import assert from "node:assert/strict";

import {
  compressStructuredHandoff,
} from "../algorithms/compression-structured-handoff.mjs";
import { compressToolOutput } from "../algorithms/compression-tool-output-compact.mjs";
import { createHierarchicalSummarySession } from "../algorithms/compression-hierarchical-summary.mjs";
import { recallHybrid } from "../algorithms/memory-hybrid-recall.mjs";
import { extractWithModel } from "../algorithms/extraction-model.mjs";
import { REGISTRY } from "../algorithms/index.mjs";
import { createRegistry } from "@morning-start/dsh-context-forge-sdk/contract/registry.mjs";
import { validateDigest, verifyDigest } from "@morning-start/dsh-context-forge-sdk/contract/validate.mjs";
import {
  checkCompressionConformance,
  checkMemoryConformance,
  checkExtractionConformance,
  checkRetentionConformance,
} from "@morning-start/dsh-context-forge-sdk/contract/conformance.mjs";
import { runExtractionCore } from "../plugin/extract-core.mjs";

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;

const ev = (seq, type, text, sourceKind = null) => ({
  type,
  seq,
  time: seq,
  data: type === "user/message"
    ? { content: [{ type: "text", text }], ...(sourceKind ? { source: { kind: sourceKind } } : {}) }
    : { message: { content: [{ type: "text", text }] } },
});

const graph = {
  version: 1,
  nodes: { n1: { id: "n1", kind: "user", seq: 1 } },
  edges: { e1: { id: "e1", from: "n1", to: null, result: "failure", ts: 1, evidence: { start: 1, end: 3 } } },
};

function sampleEvents() {
  return [
    ev(1, "user/message", "真实用户目标：不要动 app/，提交前必须跑测试"),
    ev(2, "user/message", "LEARNED: 注入的热清单不算用户", "chess-context"),
    ev(3, "tool/result", "build failed\nerror: real failure\n[exit code: 1]"),
    ev(4, "assistant/message", "决定：先修复失败测试，再更新 README"),
  ];
}

test("SHS：没有模型时也是可用的逐字交接摘要（目标/约束/失败/决定）", async () => {
  const events = sampleEvents();
  const d = await compressStructuredHandoff({ events, graph, episode: "ep-abcdefgh", budgetTokens: 500, now: NOW });
  assert.equal(d.mode, "generative");
  assert.equal(d.items.some((i) => i.role === "goal" && i.seq === 1), true);
  assert.equal(d.items.some((i) => i.role === "constraint" && i.seq === 1), true);
  assert.equal(d.items.some((i) => i.role === "failure" && i.seq === 3), true);
  assert.equal(d.items.some((i) => i.role === "decision" && i.seq === 4), true);
  assert.equal(d.items.some((i) => i.seq === 2), false, "注入消息不进交接摘要");
  assert.equal(d.items.every((i) => i.quoted === true), true, "确定性锚点全部逐字");
  assert.equal(d.stats.fallback, true);
  assert.equal(validateDigest(d).ok, true, JSON.stringify(validateDigest(d).errors));
  assert.equal(verifyDigest(d, { events }).ok, true, JSON.stringify(verifyDigest(d, { events }).errors));
});

test("SHS：模型补充概括句；非逐字引文降级为概括句；无效 seq 被丢弃", async () => {
  const events = sampleEvents();
  const model = {
    async invoke(input) {
      assert.match(String(input.system), /JSON/);
      assert.match(String(input.messages?.[0]?.content?.[0]?.text ?? ""), /seq 1/);
      return {
        text: JSON.stringify([
          { seq: 4, role: "unverified", text: "下一步：修复测试后更新 README", quoted: false, reason: "next-step" },
          { seq: 3, role: "failure", text: "error: real failure", quoted: true, reason: "quoted-error" },
          { seq: 3, role: "failure", text: "构建炸了但原文不是这样", quoted: true, reason: "fake-quote" },
          { seq: 999, role: "decision", text: "不存在的 seq", quoted: false, reason: "bad-seq" },
        ]),
      };
    },
  };
  const d = await compressStructuredHandoff({ events, graph, episode: "ep-abcdefgh", budgetTokens: 800, now: NOW, model });
  assert.equal(d.stats.modelUsed, true);
  const nextStep = d.items.find((i) => i.role === "unverified" && i.seq === 4);
  assert.ok(nextStep, "模型概括句应被保留");
  assert.equal(nextStep.quoted, false);
  const realQuote = d.items.find((i) => i.reason === "quoted-error");
  assert.equal(realQuote?.quoted, true);
  const fakeQuote = d.items.find((i) => i.reason === "fake-quote");
  assert.ok(fakeQuote, "模型给的非逐字引文保留但降级");
  assert.equal(fakeQuote.quoted, false, "不是原文子串时绝不能标 quoted:true");
  assert.equal(d.items.some((i) => i.seq === 999), false, "无效 seq 丢弃");
  assert.equal(verifyDigest(d, { events }).ok, true, JSON.stringify(verifyDigest(d, { events }).errors));
});

test("SHS：模型抛错时自动回退到确定性锚点", async () => {
  const events = sampleEvents();
  const d = await compressStructuredHandoff({
    events, graph, episode: "ep-abcdefgh", budgetTokens: 500, now: NOW,
    model: { async invoke() { throw new Error("model down"); } },
  });
  assert.equal(d.stats.modelUsed, false);
  assert.equal(d.stats.fallback, true);
  assert.match(String(d.stats.modelError), /model down/);
  assert.equal(d.items.some((i) => i.role === "goal"), true);
  assert.equal(verifyDigest(d, { events }).ok, true);
});

test("SHS：过一致性 + 声明 guarantees(goal) 的保真检查", async () => {
  const events = sampleEvents();
  const sample = { events, graph, episode: "ep-abcdefgh", budgetTokens: 500, now: NOW };
  const provider = REGISTRY.select("compression", "structured-handoff");
  const r = await checkCompressionConformance(provider, sample);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  const retention = await checkRetentionConformance(provider, sample);
  assert.equal(retention.ok, true, JSON.stringify(retention.errors));
});

test("HS：三次压缩后同层 3 条合并成上层摘要；reinject 注入上层摘要并带 covers", async () => {
  let mergeCalls = 0;
  const model = {
    async invoke(input) {
      const system = String(input.system ?? "");
      if (system.includes("层级合并器")) {
        mergeCalls += 1;
        return { text: JSON.stringify({ text: "上层摘要：阶段目标与决定已合并" }) };
      }
      return { text: "[]" };
    },
  };
  const values = new Map();
  const context = {
    state: { load: (key) => values.get(key) ?? null, save: (key, value) => { values.set(key, value); return true; } },
    model,
    now: () => NOW,
    settings: {},
  };
  const session = createHierarchicalSummarySession(context);
  const rounds = [
    [ev(1, "user/message", "阶段一目标：搭好骨架"), ev(2, "assistant/message", "阶段一完成：骨架就绪")],
    [ev(3, "user/message", "阶段二目标：补上测试"), ev(4, "assistant/message", "阶段二完成：测试通过")],
    [ev(5, "user/message", "阶段三目标：写文档"), ev(6, "assistant/message", "阶段三完成：文档更新")],
  ];
  let last;
  for (const events of rounds) {
    last = await session.compress({ events, graph, episode: "ep-abcdefgh", budgetTokens: 500, now: NOW });
    assert.equal(verifyDigest(last, { events }).ok, true, JSON.stringify(verifyDigest(last, { events }).errors));
  }
  assert.equal(mergeCalls, 1, "第 3 个 level-1 节点触发一次上层合并");
  assert.equal(last.stats.treeNodes, 1);
  assert.deepEqual(last.stats.treeTopLevels, [2]);
  const tree = values.get("hierarchical-summary:tree:v1");
  assert.equal(tree.length, 1);
  assert.equal(tree[0].level, 2);
  assert.deepEqual(tree[0].covers, { startSeq: 1, endSeq: 6 });
  assert.equal(tree[0].children.length, 3);
  assert.match(tree[0].text, /上层摘要/);
  const injections = session.reinject({ compression: { digest: last } });
  assert.equal(injections.length, 1);
  assert.equal(injections[0].slot, "compression:hierarchy");
  assert.match(injections[0].text, /上层摘要/);
  assert.match(injections[0].text, /covers 1-6/);
  session.dispose();

  const conf = await checkCompressionConformance(REGISTRY.select("compression", "hierarchical-summary"), {
    events: rounds[0], graph, episode: "ep-abcdefgh", budgetTokens: 500, now: NOW,
  });
  assert.equal(conf.ok, true, JSON.stringify(conf.errors));
});

test("TOC：长工具输出只留关键行（错误/退出码/头尾）；逐字；短输出跳过", async () => {
  const longClean = Array.from({ length: 12 }, (_, i) => `step ${i}: compiled module-${i}.ts`).join("\n");
  const noise = Array.from({ length: 8 }, (_, i) => `noise line ${i} ` + "x".repeat(30)).join("\n");
  const events = [
    ev(1, "tool/result", "short ok"),
    ev(2, "tool/result", `head line output\n${noise}\nTests: 3 failed, 7 passed\n[exit code: 1]`),
    ev(3, "tool/result", longClean),
    ev(4, "user/message", "真实用户目标：不要动 app/"),
  ];
  const d = compressToolOutput({ events, episode: "ep-abcdefgh", budgetTokens: 400, now: NOW });
  assert.equal(d.items.some((i) => i.seq === 1), false, "短输出不进入候选");
  assert.equal(d.items.some((i) => i.seq === 2 && i.role === "failure"), true, "失败行优先");
  assert.equal(d.items.some((i) => i.seq === 2 && i.reason === "tool-exit"), true, "退出码行保留");
  assert.equal(d.items.some((i) => i.seq === 2 && i.reason === "tool-head"), true);
  assert.equal(d.items.some((i) => i.seq === 3 && i.reason === "tool-head"), true);
  assert.equal(d.items.some((i) => i.reason === "tool-tail"), true);
  assert.equal(validateDigest(d).ok, true, JSON.stringify(validateDigest(d).errors));
  assert.equal(verifyDigest(d, { events }).ok, true, JSON.stringify(verifyDigest(d, { events }).errors));
  const tight = compressToolOutput({ events, episode: "ep-abcdefgh", budgetTokens: 1, now: NOW });
  assert.equal(tight.items.length, 0);
  assert.ok(tight.dropped.count > 0, "装不下的进 dropped");
  const sample = { events, graph, episode: "ep-abcdefgh", budgetTokens: 500, now: NOW };
  const r = await checkCompressionConformance(REGISTRY.select("compression", "tool-output-compact"), sample);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
});

test("HR：证据/新近/图锚定综合排序；只召回可见且可召回的 claim", async () => {
  const claim = (id, overrides = {}) => ({
    id,
    kind: "rule",
    scopeKey: "w:e:/demo",
    state: "observed",
    text: "提交前必须跑测试",
    support: [{ episode: "ep-aaaaaaaa", seq: 1, quote: "提交前必须跑测试", occurredAt: NOW - DAY }],
    ...overrides,
  });
  const claims = [
    claim("c-weak", { support: [{ episode: "ep-aaaaaaaa", seq: 2, quote: "提交前必须跑测试", occurredAt: NOW - 100 * DAY }] }),
    claim("c-strong", {
      state: "semantic",
      importance: 1,
      support: [
        { episode: "ep-aaaaaaaa", seq: 3, quote: "提交前必须跑测试", occurredAt: NOW - DAY },
        { episode: "ep-aaaaaaaa", seq: 4, quote: "提交前必须跑测试", edgeId: "e1", occurredAt: NOW - DAY },
      ],
    }),
    claim("c-ghost", { state: "invalidated" }),
    claim("c-other", { scopeKey: "w:e:/other" }),
  ];
  const r = await recallHybrid({ claims, query: "提交前必须跑测试", scopeKey: "w:e:/demo", budgetTokens: 500, limit: 5, now: NOW, graph, settings: {} });
  assert.equal(r.hits[0].claimId, "c-strong", "semantic+多出处+新近+importance+图锚定应排第一");
  assert.equal(r.hits.some((h) => h.claimId === "c-ghost"), false);
  assert.equal(r.hits.some((h) => h.claimId === "c-other"), false);
  assert.equal(r.hits[0].signals.graphAnchored >= 1, true);
  assert.equal(r.hits.every((h) => h.cite && h.cite.episode === "ep-aaaaaaaa"), true);
});

test("HR：embedding 端口让无词面重叠的 claim 也能被召回；rerank 端口可重排", async () => {
  const claims = [
    { id: "c-a", kind: "fact", scopeKey: "w:e:/demo", state: "observed", text: "alpha deployment uses blue-green", support: [{ episode: "ep-aaaaaaaa", seq: 1, quote: "alpha deployment uses blue-green" }] },
    { id: "c-b", kind: "fact", scopeKey: "w:e:/demo", state: "observed", text: "beta is a database migration", support: [{ episode: "ep-aaaaaaaa", seq: 2, quote: "beta is a database migration" }] },
  ];
  const embedding = {
    async embed(texts) {
      return texts.map((t) => {
        if (String(t).includes("量子") || String(t).includes("quantum")) return [1, 0];
        if (String(t).includes("alpha")) return [1, 0];
        return [0, 1];
      });
    },
  };
  const r = await recallHybrid({ claims, query: "quantum rollout", scopeKey: "w:e:/demo", budgetTokens: 500, limit: 5, now: NOW, embedding, settings: {} });
  assert.equal(r.stats.embeddingUsed, true);
  assert.equal(r.hits.some((h) => h.claimId === "c-a"), true, "向量命中：alpha 与查询同向");
  assert.equal(r.hits.some((h) => h.claimId === "c-b"), false, "向量不同向且无词面命中");

  const rerank = {
    async rerank({ documents }) {
      return { results: documents.map((_, i) => ({ index: i, score: documents.length - i })) };
    },
  };
  const both = [
    { id: "c-1", kind: "rule", scopeKey: "w:e:/demo", state: "observed", text: "提交前必须跑测试", support: [{ episode: "ep-aaaaaaaa", seq: 1, quote: "提交前必须跑测试" }] },
    { id: "c-2", kind: "rule", scopeKey: "w:e:/demo", state: "observed", text: "提交前必须跑测试并检查覆盖率", support: [{ episode: "ep-aaaaaaaa", seq: 2, quote: "提交前必须跑测试并检查覆盖率" }] },
  ];
  const out = await recallHybrid({ claims: both, query: "提交前必须跑测试", scopeKey: "w:e:/demo", budgetTokens: 500, limit: 5, now: NOW, rerank, settings: {} });
  assert.equal(out.stats.reranked, true);
  assert.equal(out.hits.every((h) => h.score > 0), true);
});

test("HR：笔记链接 boost（_store.links 指向的 claim 也进入候选）", async () => {
  const claims = [
    { id: "c-strong", kind: "rule", scopeKey: "w:e:/demo", state: "observed", text: "提交前必须跑测试", support: [{ episode: "ep-aaaaaaaa", seq: 1, quote: "提交前必须跑测试" }] },
    {
      id: "c-linked", kind: "rule", scopeKey: "w:e:/demo", state: "observed", text: "发布前要更新变更日志",
      support: [{ episode: "ep-aaaaaaaa", seq: 2, quote: "发布前要更新变更日志" }],
      _store: { links: [{ type: "related", claimId: "c-strong" }] },
    },
  ];
  const r = await recallHybrid({ claims, query: "提交前必须跑测试", scopeKey: "w:e:/demo", budgetTokens: 500, limit: 5, now: NOW, settings: {} });
  const linked = r.hits.find((h) => h.claimId === "c-linked");
  assert.ok(linked, "通过链接进入候选");
  assert.equal(linked.signals.link, true);
  const conf = await checkMemoryConformance(REGISTRY.select("memory", "semantic-hybrid-recall"), {
    claims, query: "提交前必须跑测试", scopeKey: "w:e:/demo", budgetTokens: 300, limit: 5, now: NOW, graph,
  });
  assert.equal(conf.ok, true, JSON.stringify(conf.errors));
});

test("MEE：模型证据抽取只接受逐字 quote；验证 kind/limit/op/importance；无模型返回 []", async () => {
  const events = [
    ev(1, "user/message", "这个项目必须使用 pnpm 安装依赖，不要用 npm"),
    ev(2, "assistant/message", "决定：发布前先跑 node --test 全量测试"),
    ev(3, "tool/result", "npm ERR! missing script: build"),
  ];
  const model = {
    async invoke() {
      return {
        text: JSON.stringify([
          { kind: "rule", text: "项目使用 pnpm 安装依赖", seq: 1, quote: "必须使用 pnpm 安装依赖", importance: 0.9 },
          { kind: "rule", text: "不存在的引文", seq: 1, quote: "这句话原文里没有" },
          { kind: "antipattern", text: "npm 缺少 build 脚本会报错", seq: 3, quote: "npm ERR! missing script: build" },
          { kind: "bogus", text: "非法 kind", seq: 1, quote: "这个项目必须使用 pnpm 安装依赖" },
          { kind: "fact", text: "seq 不存在", seq: 99, quote: "随便" },
        ]),
      };
    },
  };
  const claims = await extractWithModel({ events, episode: "ep-abcdefgh", scopeKey: "w:e:/a", limit: 12, model, now: NOW, settings: {} });
  assert.equal(claims.length, 2);
  assert.equal(claims[0].kind, "rule");
  assert.equal(claims[0].importance, 0.9);
  assert.equal(claims[1].kind, "antipattern");
  assert.equal(claims.every((c) => c.scopeKey === "w:e:/a" && c.support[0].episode === "ep-abcdefgh"), true);
  assert.equal(claims.some((c) => c.support[0].seq === 1 && c.support[0].quote === "必须使用 pnpm 安装依赖"), true);
  assert.equal((await extractWithModel({ events, episode: "ep-abcdefgh", scopeKey: "w:e:/a", model: null })).length, 0, "无模型 → 空数组");

  const provider = REGISTRY.select("extraction", "user-model-evidence-extraction");
  const sample = { events, episode: "ep-abcdefgh", scopeKey: "w:e:/a", limit: 12, model };
  const core = await checkExtractionConformance(provider, sample);
  assert.equal(core.ok, true, JSON.stringify(core.errors));
  assert.ok(core.ok && true);
});

test("提取接线：runExtractionCore 把 model 传给 extraction provider", async () => {
  const seen = [];
  const provider = {
    id: "echo-model", version: 1, title: "echo", deterministic: false, usesModel: true,
    async run(input) { seen.push(input.model); return []; },
  };
  const registry = createRegistry({ extraction: [provider] });
  const fakeModel = { async invoke() { return { text: "[]" }; } };
  const out = await runExtractionCore({ events: [], episode: "ep-abcdefgh", scopeKey: "w:e:/a", providerId: "echo-model", registry, model: fakeModel });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(seen[0], fakeModel, "extract-core 必须把 model 传进 extraction run");
});
