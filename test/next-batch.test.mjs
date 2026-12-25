import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { REGISTRY } from "../algorithms/index.mjs";
import { compressObservationMasking } from "../algorithms/compression-observation-masking.mjs";
import { recallHybrid } from "../algorithms/memory-hybrid-recall.mjs";
import { extractWithModel } from "../algorithms/extraction-model.mjs";
import { validateDigest, verifyDigest } from "@morning-start/dsh-context-forge-sdk/contract/validate.mjs";
import { createFakeHost, createFakeSession } from "@morning-start/dsh-context-forge-sdk/testing";
import { createSessionRuntime } from "@morning-start/dsh-context-forge-sdk/flows/session.mjs";
import {
  createAutoConsolidate,
  normalizeAutoConsolidatePolicy,
  readAutoConsolidatePolicy,
} from "../plugin/auto-consolidate.mjs";
import { setClaimPinned } from "../plugin/memory-tools.mjs";
import { writeClaimsToStore, memoryStoreRoot } from "../plugin/memory-store.mjs";
import { readClaimsFromStore } from "../plugin/claim-store.mjs";

const NOW = 1_800_000_000_000;

const ev = (seq, type, text, sourceKind = null) => ({
  type,
  seq,
  time: seq,
  data: type === "user/message"
    ? { content: [{ type: "text", text }], ...(sourceKind ? { source: { kind: sourceKind } } : {}) }
    : { message: { content: [{ type: "text", text }] } },
});

const claim = (id, text, extra = {}) => ({
  id,
  kind: "rule",
  scopeKey: "w:e:/demo",
  state: "observed",
  text,
  support: [{ episode: "ep-test", seq: 1, quote: text }],
  ...extra,
});

test("OM：只保留最近 N 条工具输出，更早的整条掩码并记 dropped；保留目标/最近用户/助手锚点", () => {
  const events = [
    ev(1, "user/message", "先把构建脚本迁移到 pnpm，不要再用 npm 安装依赖。"),
    ev(2, "tool/result", "error: old tool output " + "x".repeat(120)),
    ev(3, "tool/result", "old normal tool output " + "y".repeat(120)),
    ev(4, "tool/result", "recent tool output one " + "z".repeat(120)),
    ev(5, "tool/result", "recent tool output two " + "w".repeat(120)),
    ev(6, "assistant/message", "已迁移到 pnpm，测试通过。"),
  ];
  const d = compressObservationMasking({
    events,
    episode: "ep-test",
    budgetTokens: 800,
    settings: { keepRecentToolEvents: 2, maxQuoteChars: 100, maxLinesPerRecentEvent: 2, minEventChars: 40 },
  });
  assert.equal(d.algorithm, "observation-masking");
  assert.equal(validateDigest(d).ok, true, JSON.stringify(validateDigest(d).errors));
  assert.equal(verifyDigest(d, { events }).ok, true, JSON.stringify(verifyDigest(d, { events }).errors));
  assert.ok(d.items.some((i) => i.seq === 1 && i.role === "goal"));
  assert.ok(d.items.some((i) => i.seq === 6 && i.role === "decision"));
  assert.ok(d.items.some((i) => i.seq === 4));
  assert.ok(d.items.some((i) => i.seq === 5));
  assert.equal(d.items.some((i) => i.seq === 2), false, "旧工具输出应被掩码");
  assert.equal(d.items.some((i) => i.seq === 3), false, "旧工具输出应被掩码");
  assert.equal(d.dropped.failures.includes(2), true, "被掩码的失败事件应记入 dropped.failures");
  assert.equal(d.stats.maskedToolEvents, 2);
});

test("OM：注册表可选中，且没有旧工具输出时也能只保留锚点", () => {
  const provider = REGISTRY.select("compression", "observation-masking");
  assert.ok(provider);
  const out = provider.run({
    events: [ev(1, "user/message", "目标：只改 server 层")],
    episode: "ep-x",
    budgetTokens: 200,
    settings: {},
  });
  assert.equal(out.items.length, 1);
  assert.equal(validateDigest(out).ok, true);
});

test("HR：实体重合（文件路径）与 2 跳链接传播都能带来候选", async () => {
  const claims = [
    claim("c1", "提交前必须跑测试", { _store: { links: ["c2"] } }),
    claim("c2", "部署使用蓝绿发布", { _store: { links: ["c3"] } }),
    claim("c3", "日志保留三十天"),
  ];
  const two = await recallHybrid({
    claims,
    query: "提交前必须跑测试",
    scopeKey: "w:e:/demo",
    budgetTokens: 500,
    limit: 5,
    now: NOW,
    settings: { hopWeight: 0.5, maxHops: 2 },
  });
  const idsTwo = two.hits.map((h) => h.claimId);
  assert.ok(idsTwo.includes("c1"));
  assert.ok(idsTwo.includes("c2"));
  assert.ok(idsTwo.includes("c3"), "两跳邻居应进入候选");
  assert.equal(two.hits.find((h) => h.claimId === "c3").signals.link, true);

  const one = await recallHybrid({
    claims,
    query: "提交前必须跑测试",
    scopeKey: "w:e:/demo",
    budgetTokens: 500,
    limit: 5,
    now: NOW,
    settings: { hopWeight: 0.5, maxHops: 1 },
  });
  assert.equal(one.hits.some((h) => h.claimId === "c3"), false, "maxHops=1 不应到第二跳");

  const entityClaims = [
    claim("e1", "修改 apps/web/server.ts 后必须跑 pnpm test"),
    claim("e2", "修改 apps/web/other.ts 后必须跑 pnpm test"),
  ];
  const entity = await recallHybrid({
    claims: entityClaims,
    query: "apps/web/server.ts 要注意什么",
    scopeKey: "w:e:/demo",
    budgetTokens: 500,
    limit: 5,
    now: NOW,
    settings: {},
  });
  assert.equal(entity.hits[0].claimId, "e1");
  assert.ok(entity.hits[0].signals.entity > 0);
});

test("核心记忆（pinned）：不依赖 query 命中，注入 memory:core；召回里不重复", async () => {
  const host = createFakeHost({
    claims: [
      claim("p1", "测试必须用 pnpm test", {
        pinned: true,
        _store: { recordedBy: { algorithm: "user-constraint-extractive", version: "1" } },
      }),
      claim("n1", "测试前先备份数据库"),
    ],
  });
  const { session: fakeSession } = createFakeSession({ id: "session-pinned-1", messages: [] });
  const runtime = createSessionRuntime({
    registry: REGISTRY,
    config: { selection: { compression: "failure-first-extractive", memory: "lexical-claim-recall", extraction: "user-constraint-extractive" } },
    ports: host,
  });
  const session = runtime.openSession({ sessionId: "session-pinned-1", session: fakeSession, scopeKey: "w:e:/demo" });
  const step = await session.beforeStep({ query: "测试", events: [] });
  assert.equal(step.pinned?.claimIds.includes("p1"), true);
  const core = step.injections.find((x) => x.slot === "memory:core");
  assert.ok(core, "应有 memory:core 注入");
  assert.equal(core.message.source.form, "core");
  assert.equal(core.message.source.algorithm, "pinned");
  assert.match(core.message.content[0].text, /记录算法：user-constraint-extractive/);
  const recall = step.injections.find((x) => x.slot === "memory:recall");
  if (recall) {
    const text = recall.message.content[0].text;
    assert.equal(text.includes("测试必须用 pnpm test"), false, "pinned claim 不应在 recall 注入里重复");
  }
  session.dispose();
});

test("核心记忆（pinned）：setClaimPinned 写盘 / 取消固定；search 输出带 pinned", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ctxforge-pin-"));
  try {
    const root = memoryStoreRoot(home);
    const written = await writeClaimsToStore({ storeRoot: root, claims: [claim("p1", "测试必须用 pnpm test")], at: NOW });
    assert.equal(written.ok, true);
    const on = await setClaimPinned({ home, scopeKey: "w:e:/demo", id: "p1", pinned: true, now: NOW + 1 });
    assert.equal(on.ok, true);
    assert.equal(on.changed, true);
    const loaded = readClaimsFromStore(root);
    assert.equal(loaded.claims.find((c) => c.id === "p1").pinned, true);
    const again = await setClaimPinned({ home, scopeKey: "w:e:/demo", id: "p1", pinned: true, now: NOW + 2 });
    assert.equal(again.changed, false, "重复固定幂等");
    const off = await setClaimPinned({ home, scopeKey: "w:e:/demo", id: "p1", pinned: false, now: NOW + 3 });
    assert.equal(off.ok, true);
    assert.equal(readClaimsFromStore(root).claims.find((c) => c.id === "p1").pinned, undefined);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("SQLite FTS5 适配器：读写/校验/FTS 检索（opt-in 环境变量）", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ctxforge-sqlite-"));
  const prev = process.env.CONTEXT_FORGE_STORE_BACKEND;
  process.env.CONTEXT_FORGE_STORE_BACKEND = "sqlite";
  try {
    const { readClaimsFromStore, createClaimStore } = await import("../packages/sdk/infra/claim-store.mjs");
    const store = createClaimStore({ root, user: "owner" });
    assert.equal(store.backend, "sqlite");
    assert.equal(store.ensureDirs(), root);
    store.putMany("claims", [
      claim("s1", "测试必须用 pnpm 运行", { scopeKey: "w:e:/demo" }),
      claim("s2", "部署使用蓝绿发布", { scopeKey: "w:e:/other" }),
    ], { at: NOW });
    store.writeManifest(NOW);
    assert.equal(store.verify().ok, true);
    const loaded = readClaimsFromStore(root);
    assert.equal(loaded.ok, true);
    assert.equal(loaded.backend, "sqlite");
    assert.equal(loaded.claims.length, 2);
    assert.equal(readClaimsFromStore(root).claims.some((c) => c.id === "s1"), true);

    const fts = createClaimStore({ root, user: "owner" });
    const found = fts.search({ query: "pnpm 测试", scopeKey: "w:e:/demo", limit: 5 });
    assert.equal(found.ok, true);
    assert.deepEqual(found.claims.map((c) => c.id), ["s1"], "FTS 命中且按 scope 过滤");
    const none = fts.search({ query: "不存在的词", scopeKey: "w:e:/demo", limit: 5 });
    assert.deepEqual(none.claims, []);
    const again = fts.putMany("claims", [claim("s1", "测试必须用 pnpm 运行", { scopeKey: "w:e:/demo" })], { at: NOW + 1 });
    assert.equal(again.unchanged, 1, "同内容重放 unchanged");
    fts.putMany("adjudications", [{ id: "adj1", reason: "test" }], { at: NOW });
    assert.equal(fts.get("adjudications", "adj1").reason, "test");
    fts.close();
    store.close();
  } finally {
    if (prev === undefined) delete process.env.CONTEXT_FORGE_STORE_BACKEND;
    else process.env.CONTEXT_FORGE_STORE_BACKEND = prev;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("MEE 感官过滤：短消息/插件注入/重复文本不送给模型", async () => {
  let corpus = "";
  const model = {
    async invoke(args) {
      corpus = args.messages[0].content[0].text;
      return { text: "[]" };
    },
  };
  const longText = "这是一条足够长的用户目标消息，用于验证感官过滤不会把它丢掉。";
  const events = [
    ev(1, "user/message", longText),
    ev(2, "user/message", longText),
    ev(3, "user/message", "插件注入的长消息，不应该被当成用户约束再次抽取。".repeat(2), "dsh-context-forge"),
    ev(4, "user/message", "hi"),
    ev(5, "tool/result", "工具输出：构建失败，原因是缺少依赖，需要重新安装。"),
  ];
  await extractWithModel({ events, episode: "ep-filter", scopeKey: "w:e:/demo", settings: {}, model });
  assert.match(corpus, /seq 2/);
  assert.match(corpus, /seq 5/);
  assert.equal(corpus.includes("seq 1"), false, "重复文本只保留最近一条");
  assert.equal(corpus.includes("seq 3"), false, "插件注入消息应跳过");
  assert.equal(corpus.includes("seq 4"), false, "短消息应过滤");
});

test("LightMem-lite 自动整合：默认关闭；enabled 时在会话结束按 scope 调一次 consolidate", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ctxforge-auto-consolidate-"));
  try {
    assert.deepEqual(normalizeAutoConsolidatePolicy(null), { enabled: false, limit: 5, threshold: 0.45, maxClaims: 60 });
    assert.deepEqual(readAutoConsolidatePolicy(home), { enabled: false, limit: 5, threshold: 0.45, maxClaims: 60 });
    fs.writeFileSync(path.join(home, "context-forge.json"), JSON.stringify({ autoConsolidate: { enabled: true, limit: 2, threshold: 0.5, maxClaims: 10 } }), "utf8");
    assert.deepEqual(readAutoConsolidatePolicy(home), { enabled: true, limit: 2, threshold: 0.5, maxClaims: 10 });
    let seen = null;
    const auto = createAutoConsolidate({
      home,
      now: () => NOW,
      consolidate: async (args) => {
        seen = args;
        return { ok: true, consolidated: 1 };
      },
    });
    const payload = { agent: { session: { header: { cwd: "E:/demo" } } } };
    const res = await auto.onSessionEnd(payload);
    assert.equal(res.ok, true);
    assert.ok(seen, "enabled 时应调用 consolidate");
    assert.equal(seen.scopeKey, "w:e:/demo");
    assert.equal(seen.limit, 2);
    assert.equal(seen.threshold, 0.5);
    assert.equal(seen.maxClaims, 10);
    assert.equal(seen.now, NOW);

    fs.writeFileSync(path.join(home, "context-forge.json"), JSON.stringify({ autoConsolidate: { enabled: false } }), "utf8");
    const off = await auto.runOnce({ scopeKey: "w:e:/demo" });
    assert.equal(off.skipped?.[0]?.reason, "disabled");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
