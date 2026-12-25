import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// 全部从 SDK 公开子路径导入（不经过宿主插件、不 import DSH）—— 就是第三方作者 / 独立使用者的视角。
import { createRegistry } from "@morning-start/dsh-context-forge-sdk/contract/registry.mjs";
import {
  createContextForgeEngine,
  createMemoryAutoFlow,
  resolveAutoPolicy,
  STATE_KINDS,
  sessionStateFiles,
  resetSessionState,
  pruneSessionStates,
} from "@morning-start/dsh-context-forge-sdk/flows";
import { createMemoryStateStore, createFileStateStore } from "@morning-start/dsh-context-forge-sdk/infra";
import { createClock, createLogger, createNullLogger, createHostPorts, createJobBag } from "@morning-start/dsh-context-forge-sdk/ports";
import { createFakeSession, createFakeHost } from "@morning-start/dsh-context-forge-sdk/testing";
import { providers as acme } from "../examples/acme-context-algos/index.mjs";
import { makeInjection, mergeInjections, validateInjection } from "@morning-start/dsh-context-forge-sdk/contract/injection.mjs";
import { validateAlgorithmDescriptor, validateProviderSession } from "@morning-start/dsh-context-forge-sdk/contract/provider.mjs";
import { createSessionCache, createSessionRuntime, openSession } from "@morning-start/dsh-context-forge-sdk/flows";
import { buildCatalog } from "@morning-start/dsh-context-forge-sdk/contract/catalog.mjs";

const SELECTION = {
  compression: "acme-first-verbatim",
  memory: "acme-lexical-recall",
  extraction: "acme-constraint-extractive",
};

function kitRegistry() {
  return createRegistry({ compression: acme.compression, memory: acme.memory, extraction: acme.extraction });
}

const LONG = "第一轮目标：不要动 app/ 下的任务，也不要改 examples/ 的配置。".repeat(160);
function sampleMessages() {
  return [
    { role: "system", id: "sys", content: [{ type: "text", text: "sys prompt" }], source: { kind: "system-prompt" } },
    { role: "user", id: "u1", content: [{ type: "text", text: LONG }], source: { kind: "user" } },
    { role: "assistant", id: "a1", content: [{ type: "text", text: "收到，先看配置。".repeat(200) }], source: { kind: "model" } },
    { role: "user", id: "u2", content: [{ type: "text", text: "第二轮：再加一个接口。" }], source: { kind: "user" } },
    { role: "assistant", id: "a2", content: [{ type: "text", text: "好的。" }], source: { kind: "model" } },
    { role: "user", id: "u3", content: [{ type: "text", text: "第三轮：补测试。" }], source: { kind: "user" } },
    { role: "assistant", id: "a3", content: [{ type: "text", text: "在做。" }], source: { kind: "model" } },
  ];
}

test("独立使用 · flows：beforeModelStep 自动压缩一步（state 端口记账，不依赖 DSH）", async () => {
  const registry = kitRegistry();
  const host = createFakeHost();
  const { session } = createFakeSession({ id: "session-kit-1", messages: sampleMessages() });
  const engine = createContextForgeEngine({ registry, ports: host });
  const before = session.surface.nodes.length;

  const res = await engine.beforeModelStep({
    sessionId: "session-kit-1",
    session,
    events: session.snapshotEvents(),
    usage: { promptTokens: 8000, windowTokens: 20000 },
  });
  assert.equal(res.ok, true, `压缩应成功，实际 ${res.reason}`);
  assert.equal(res.ran, true);
  assert.ok(session.surface.nodes.length < before, "旧的中段节点应被 digest 原位替换");
  const st = host.state.load("auto:session-kit-1");
  assert.equal(st.autoRuns, 1);
  assert.equal(st.lastDecision.reason, "compressed");
  assert.equal(st.lastDecision.algorithm, SELECTION.compression);
});

test("独立使用 · flows：compressNow 不过阈值；usage 不可用/无事件 → 结构化原因", async () => {
  const registry = kitRegistry();
  const host = createFakeHost();
  const { session } = createFakeSession({ id: "session-kit-2", messages: sampleMessages() });
  const engine = createContextForgeEngine({ registry, ports: host });

  const bad = await engine.compressNow({ sessionId: "session-kit-2", session, events: session.snapshotEvents(), windowTokens: 0 });
  assert.equal(bad.ok, false);
  assert.equal(bad.reason, "usage-unknown");

  const res = await engine.compressNow({
    sessionId: "session-kit-2",
    session,
    events: session.snapshotEvents(),
    windowTokens: 20000,
  });
  assert.equal(res.ok, true, `手动压缩应成功，实际 ${res.reason ?? res.error}`);
  assert.equal(res.algorithm, SELECTION.compression);
  assert.equal(host.state.load("auto:session-kit-2").lastManualOutcome.ok, true);
});

test("独立使用 · flows：recall 选算法 → 读库 → 去重；extract 运行并写入 store 端口", async () => {
  const registry = kitRegistry();
  const claim = {
    id: "claim-kit-1",
    kind: "rule",
    scopeKey: "w:e:/demo",
    state: "observed",
    text: "测试必须用 pnpm test",
    support: [{ episode: "ep-kit", seq: 0, quote: "测试必须用 pnpm test" }],
  };
  const host = createFakeHost({ claims: [claim] });
  const engine = createContextForgeEngine({
    registry,
    config: { selection: SELECTION },
    ports: host,
  });

  const recalled = await engine.recall({ sessionId: "session-kit-3", query: "测试怎么跑", scopeKey: "w:e:/demo" });
  assert.equal(recalled.ok, true, `召回应成功，实际 ${recalled.skipped ?? recalled.error}`);
  assert.equal(recalled.hits.length, 1);
  assert.equal(recalled.hits[0].claimId, "claim-kit-1");
  const again = await engine.recall({ sessionId: "session-kit-3", query: "测试怎么跑", scopeKey: "w:e:/demo" });
  assert.equal(again.skipped, "all-injected", "perClaimOnce：同一 claim 不再注入");

  const events = [
    { type: "user/message", seq: 0, data: { role: "user", content: [{ type: "text", text: "必须使用 pnpm 跑测试。" }], source: { kind: "user" } } },
  ];
  const extracted = await engine.extract({ sessionId: "session-kit-3", events, scopeKey: "w:e:/demo" });
  assert.equal(extracted.ok, true, `提取应成功，实际 ${extracted.error}`);
  assert.equal(extracted.claims, 1);
  assert.equal(extracted.written, 1);
  assert.equal(host.claims.length, 2);
});

test("独立使用 · ports/infra：状态端口内存版 / 文件版（version + migrate）与端口默认值", () => {
  const mem = createMemoryStateStore();
  mem.save("auto:sid", { a: 1 });
  const copy = mem.load("auto:sid");
  copy.a = 2;
  assert.equal(mem.load("auto:sid").a, 1, "内存版保存/读取是拷贝，不共享引用");
  assert.equal(mem.remove("auto:sid"), true);
  assert.equal(mem.load("auto:sid"), null);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-kit-state-"));
  const raw = createFileStateStore({ dir });
  raw.save("a/b", { v: 1 });
  assert.deepEqual(raw.load("a/b"), { v: 1 });
  assert.equal(fs.existsSync(path.join(dir, "a_b.json")), true, "key 被消毒成安全文件名");

  const versioned = createFileStateStore({
    dir,
    version: 2,
    migrate: (old) => (old.version === 1 ? { ...old.data, migrated: true } : null),
  });
  fs.writeFileSync(path.join(dir, "legacy.json"), JSON.stringify({ version: 1, data: { n: 7 } }));
  assert.deepEqual(versioned.load("legacy"), { n: 7, migrated: true });
  versioned.save("fresh", { n: 1 });
  assert.deepEqual(versioned.load("fresh"), { n: 1 });
  assert.equal(versioned.load("missing"), null);

  const ports = createHostPorts();
  assert.equal(typeof ports.clock.now(), "number");
  assert.equal(typeof ports.logger.error, "function");
  assert.equal(typeof ports.state.load, "function");
  assert.equal(ports.store, null);
  assert.equal(createLogger().warn("测试日志不抛"), undefined);
  assert.equal(createNullLogger().info("siletn"), undefined);
  assert.equal(createClock({ now: () => 42 }).now(), 42);
  assert.equal(resolveAutoPolicy(undefined).enabled, true);
  assert.equal(resolveAutoPolicy({ enabled: false }).enabled, false);
});

test("独立使用 · engine：attemptCompression 只认注入的 plan/apply，不碰文件/DSH", async () => {
  const { attemptCompression } = await import("@morning-start/dsh-context-forge-sdk/engine");
  const calls = [];
  const session = {
    surface: { nodes: [] },
    eventAt: () => undefined,
    deriveEventMessage: () => null,
    snapshotEvents: () => [],
  };
  const planReplacement = () => ({
    ok: true,
    messages: [],
    middle: [],
    shadowedSeqs: [],
    startSeq: 0,
    endSeq: 0,
  });
  const res = await attemptCompression({
    session,
    sessionId: "session-engine-1",
    algorithm: {
      id: "noop",
      run: async (input) => {
        calls.push(input);
        return { items: [] };
      },
    },
    events: [],
    windowTokens: 10000,
    planReplacement,
  });
  assert.equal(res.ok, false);
  assert.equal(res.reason, "no-events");
  assert.equal(calls.length, 0);
});

test("独立使用 · flows：memory-auto 计数/到点/增量游标/写库（不依赖 DSH）", async () => {
  const registry = kitRegistry();
  const host = createFakeHost();
  const flow = createMemoryAutoFlow({
    registry,
    config: { selection: SELECTION, memoryAuto: { enabled: true, afterTurns: 1, afterSteps: 0, afterCompressions: 0 } },
    ports: host,
  });
  const event = (seq, text) => ({
    type: "user/message",
    seq,
    data: { role: "user", content: [{ type: "text", text }], source: { kind: "user" } },
  });
  const session = { header: { cwd: "E:/demo" } };
  const events = [event(1, "提交前必须跑测试，不要改 app/")];

  const res = await flow.turnStopping({ sessionId: "session-memory-kit", session, events, scopeKey: "w:e:/demo" });
  assert.equal(res.ok, true, `自动提取应成功，实际 ${res.error ?? res.skipped}`);
  assert.equal(res.claims, 1);
  assert.equal(res.written, 1);
  assert.ok(host.claims.some((c) => c.text.includes("必须")));
  const st1 = flow.loadState("session-memory-kit");
  assert.equal(st1.lastSeq, 1);
  assert.deepEqual(st1.sinceLast, { turns: 0, steps: 0, compressions: 0 });
  assert.equal(st1.lastResult.ok, true);

  // 游标之后没有新事件：再触发一次是成功的「记忆检查」（0 条、不重复写）
  const again = await flow.turnStopping({ sessionId: "session-memory-kit", session, events, scopeKey: "w:e:/demo" });
  assert.equal(again.ok, true);
  assert.equal(again.claims, 0);
  assert.equal(again.written, 0);
  assert.equal(host.claims.length, 1);

  // preStep / compression 只加计数（策略开）
  flow.preStep({ sessionId: "session-memory-kit" });
  flow.compression({ sessionId: "session-memory-kit" });
  const st2 = flow.loadState("session-memory-kit");
  assert.equal(st2.sinceLast.steps, 1);
  assert.equal(st2.sinceLast.compressions, 1);
});

test("独立使用 · flows/lifecycle：状态文件清单 / 备份式重置 / 过期清理", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "cf-kit-lifecycle-"));
  const oldSid = "session-old";
  const newSid = "session-new";
  const write = (kind, sid) => {
    const dir = path.join(home, "context-forge", kind);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${sid}.json`);
    fs.writeFileSync(file, "{}");
    return file;
  };
  const oldFiles = STATE_KINDS.map((kind) => write(kind, oldSid));
  const newFiles = STATE_KINDS.map((kind) => write(kind, newSid));
  assert.deepEqual([...STATE_KINDS], ["auto", "recall", "memory-auto"]);
  assert.equal(sessionStateFiles(home, newSid).length, 6, "3 个新路径 + 3 个旧名回退路径");

  // 把 oldSid 的 3 个文件改老 → prune 只删它们（按 mtime）
  const past = Date.now() - 20 * 24 * 60 * 60 * 1000;
  for (const f of oldFiles) fs.utimesSync(f, past / 1000, past / 1000);
  const now = Date.now();
  const pruned = pruneSessionStates({ home, now, maxAgeDays: 14 });
  assert.equal(pruned.ok, true);
  assert.equal(pruned.count, 3);
  for (const f of oldFiles) assert.equal(fs.existsSync(f), false);
  for (const f of newFiles) assert.equal(fs.existsSync(f), true, "新鲜文件不动");

  // reset：改名备份 .bak-<now>，不删文件、不碰其它会话
  const reset = resetSessionState({ home, sessionId: newSid, now });
  assert.equal(reset.ok, true);
  assert.equal(reset.moved.length, 3);
  for (const f of newFiles) {
    assert.equal(fs.existsSync(f), false);
    assert.equal(fs.existsSync(`${f}.bak-${now}`), true);
  }
  assert.equal(resetSessionState({ home, sessionId: "" }).ok, false);
});

test("独立使用 · contract：Injection 形状 / 校验 / 单步合并（priority 降序、slot 去重、预算截断）", () => {
  const a = makeInjection({ slot: "memory:recall", kind: "dsh-context-forge", form: "recall", text: "记忆卡", priority: 5 });
  const b = makeInjection({ slot: "compression:hot", kind: "dsh-context-forge", form: "hot", text: "热清单", priority: 10, tokens: 4 });
  assert.equal(validateInjection(a).ok, true);
  assert.equal(a.tokens, 1, "缺省按 estimateTokens(ceil(len/3))：'记忆卡' 3 字符 → 1");
  assert.equal(a.message.source.kind, "dsh-context-forge");
  assert.equal(a.message.source.form, "recall");
  assert.equal(validateInjection({ ...a, slot: "" }).ok, false);
  assert.throws(() => makeInjection({ slot: "bad", kind: "", text: "x" }), (e) => e.code === "injection/invalid");

  const merged = mergeInjections([a, b, { ...a, text: "重复 slot" }], {});
  assert.deepEqual(merged.injections.map((x) => x.slot), ["compression:hot", "memory:recall"], "priority 大的在前，重复 slot 先到先得");
  assert.equal(merged.dropped.some((d) => d.slot === "memory:recall" && d.reason === "duplicate-slot"), true);

  const budgeted = mergeInjections([b, a], { budgetTokens: 4 });
  assert.deepEqual(budgeted.injections.map((x) => x.slot), ["compression:hot"], "budget 4：热清单 4 留下，记忆卡 2 超预算丢弃");
  assert.equal(budgeted.dropped.some((d) => d.slot === "memory:recall" && d.reason === "budget"), true);

  // 贡献形状（没有 message）也能直接合并
  const contrib = mergeInjections([{ slot: "x", kind: "dsh-context-forge", text: "贡献形状" }], {});
  assert.equal(contrib.ok, true);
  assert.equal(contrib.injections.length, 1);
});

test("独立使用 · contract：对象形态 provider 描述符（createSession）校验", () => {
  const base = { id: "acme-session-x", version: 1, title: "x", deterministic: true, usesModel: false };
  assert.equal(validateAlgorithmDescriptor("compression", { ...base, createSession: () => ({ compress() {} }) }).ok, true);
  assert.equal(validateAlgorithmDescriptor("memory", { ...base, createSession: () => ({ recall() {} }) }).ok, true);
  assert.equal(validateAlgorithmDescriptor("compression", { ...base, run: "nope" }).errors[0].path, "run", "旧的坏 run 仍报 run");
  assert.equal(validateAlgorithmDescriptor("compression", { ...base, createSession: "nope" }).errors[0].path, "createSession");
  assert.equal(validateAlgorithmDescriptor("extraction", { ...base, createSession: () => ({}) }).errors[0].path, "run", "extraction 暂只接受 run");

  assert.equal(validateProviderSession("compression", { compress() {}, observe() {} }).ok, true);
  assert.equal(validateProviderSession("compression", {}).errors[0].path, "session.compress");
  assert.equal(validateProviderSession("memory", { recall() {}, inject: 3 }).errors[0].path, "session.inject");
  assert.equal(validateProviderSession("memory", { recall() {} }).ok, true);
});

test("独立使用 · flows：openSession —— 对象形态压缩/记忆 provider 的 observe/压缩/召回/注入/生命周期", async () => {
  const hooksCalled = [];
  const seen = { compressionObserved: 0, memoryObserved: 0 };
  const jobBags = [];
  const sessionCompression = {
    id: "acme-session-compression",
    version: 1,
    title: "Session compression",
    deterministic: true,
    usesModel: false,
    createSession(_ctx) {
      jobBags.push(_ctx.jobs);
      _ctx.jobs.after(60_000, () => {});
      return {
        observe() { seen.compressionObserved += 1; },
        shouldCompress() { return { due: true, reasons: ["kit"] }; },
        async compress(input) { return acme.compression[0].run(input); },
        reinject() { return [{ slot: "compression:hot", kind: "dsh-context-forge", form: "hot", text: "热清单一条", priority: 10, tokens: 5 }]; },
        turnEnd() { hooksCalled.push("compression.turnEnd"); },
        idle() { hooksCalled.push("compression.idle"); },
        archive() { hooksCalled.push("compression.archive"); },
        dispose() { hooksCalled.push("compression.dispose"); },
      };
    },
  };
  const sessionMemory = {
    id: "acme-session-memory",
    version: 1,
    title: "Session memory",
    deterministic: true,
    usesModel: false,
    createSession(_ctx) {
      return {
        observe() { seen.memoryObserved += 1; },
        async recall(input) { return acme.memory[0].run(input); },
        inject() { return [{ slot: "memory:recall", kind: "dsh-context-forge", form: "recall", text: "召回卡一条", priority: 5, tokens: 7 }]; },
        turnEnd() { hooksCalled.push("memory.turnEnd"); },
        refresh(input) { hooksCalled.push("memory.refresh"); return { refreshed: true, reason: input.reason ?? null, scopeKey: input.scopeKey }; },
        consolidate(input) { hooksCalled.push("memory.consolidate"); return { consolidated: true, reason: input.reason ?? null }; },
        dispose() { hooksCalled.push("memory.dispose"); },
      };
    },
  };
  const selection = {
    compression: "acme-session-compression",
    memory: "acme-session-memory",
    extraction: "acme-constraint-extractive",
  };
  const sessionClaim = {
    id: "claim-session-kit-1",
    kind: "rule",
    scopeKey: "w:e:/demo",
    state: "observed",
    text: "测试必须用 pnpm test",
    support: [{ episode: "ep-kit", seq: 0, quote: "测试必须用 pnpm test" }],
  };
  const registry = createRegistry({
    compression: [sessionCompression],
    memory: [sessionMemory],
    extraction: acme.extraction,
  });
  const cat = buildCatalog(registry, { selection });
  const objComp = cat.sections[0].algorithms.find((a) => a.id === "acme-session-compression");
  const objMem = cat.sections[1].algorithms.find((a) => a.id === "acme-session-memory");
  assert.equal(objComp.session.form, "object");
  assert.deepEqual(objComp.session.required, ["compress"]);
  assert.ok(objComp.session.optional.includes("observe") && objComp.session.optional.includes("archive"));
  assert.equal(objMem.session.form, "object");
  assert.deepEqual(objMem.session.required, ["recall"]);
  assert.ok(objMem.session.optional.includes("inject"));
  const host = createFakeHost({ claims: [sessionClaim] });
  const { session: fakeSession } = createFakeSession({ id: "session-kit-session-1", messages: sampleMessages() });
  const runtime = createSessionRuntime({ registry, config: { selection }, ports: host });
  const session = runtime.openSession({ sessionId: "session-kit-session-1", session: fakeSession, scopeKey: "w:e:/demo" });

  const event = { type: "user/message", seq: 0, data: { role: "user", content: [{ type: "text", text: "测试必须用 pnpm test" }], source: { kind: "user" } } };
  await session.observe(event);
  assert.equal(seen.compressionObserved, 1);
  assert.equal(seen.memoryObserved, 1);
  assert.equal(session.snapshot().events.length, fakeSession.snapshotEvents().length + (fakeSession.snapshotEvents().some((e) => e.seq === 0) ? 0 : 1), "observed 事件进入会话数据视图");

  const step = await session.beforeStep({
    usage: { promptTokens: 8000, windowTokens: 20000 },
    query: "测试怎么跑",
    events: fakeSession.snapshotEvents(),
  });
  assert.equal(step.compression.ok, true, `对象形态压缩应成功：${step.compression.reason ?? step.compression.error}`);
  assert.equal(step.recall.ok, true, `对象形态召回应成功：${step.recall.skipped ?? step.recall.error}`);
  assert.deepEqual(step.injections.map((x) => x.slot), ["compression:hot", "memory:recall"], "priority 降序合并");
  assert.equal(step.injectionTokens, 12);
  assert.equal(host.state.load("auto:session-kit-session-1").lastDecision.algorithm, "acme-session-compression");
  assert.equal(jobBags[0].pending(), 1, "provider 登记的后台任务应被 SessionContext 跟踪");

  // 注入预算：protocols.budget（compact=5 / memory=6）留热清单（5）、丢记忆卡（7）；
  // 新会话避免自动压缩的步数闸。
  const { session: fakeSession2 } = createFakeSession({ id: "session-kit-session-2", messages: sampleMessages() });
  const session2 = runtime.openSession({ sessionId: "session-kit-session-2", session: fakeSession2, scopeKey: "w:e:/demo" });
  assert.equal(session2.protocols.budget.set({ owner: "compact", stepCapTokens: 5 }).ok, true);
  assert.equal(session2.protocols.budget.set({ owner: "memory", stepCapTokens: 6 }).ok, true);
  const tight = await session2.beforeStep({ usage: { promptTokens: 8000, windowTokens: 20000 }, query: "测试怎么跑", events: fakeSession2.snapshotEvents() });
  assert.deepEqual(tight.injections.map((x) => x.slot), ["compression:hot"]);
  assert.equal(tight.droppedInjections.some((d) => d.reason === "budget"), true);
  session2.dispose();

  await session.turnEnd();
  await session.idle();
  await session.archive();
  const refreshed = await session.memory.refresh({ reason: "test-refresh" });
  assert.deepEqual(refreshed, { ok: true, called: true, result: { refreshed: true, reason: "test-refresh", scopeKey: "w:e:/demo" } });
  const consolidated = await session.memory.consolidate({ reason: "test-consolidate" });
  assert.deepEqual(consolidated, { ok: true, called: true, result: { consolidated: true, reason: "test-consolidate" } });
  session.dispose();
  assert.equal(jobBags[0].pending(), 0, "session.dispose 应清掉 provider 登记的后台任务");
  for (const h of ["compression.turnEnd", "memory.turnEnd", "compression.idle", "compression.archive", "memory.refresh", "memory.consolidate", "compression.dispose", "memory.dispose"]) {
    assert.equal(hooksCalled.includes(h), true, `应调用 ${h}`);
  }
});

test("独立使用 · flows：openSession 兼容简单形态（run）provider + createSessionCache", async () => {
  const now = () => 1_700_000_000_000;
  const registry = kitRegistry();
  const claim = {
    id: "claim-session-simple-1",
    kind: "rule",
    scopeKey: "w:e:/demo",
    state: "observed",
    text: "测试必须用 pnpm test",
    support: [{ episode: "ep-kit", seq: 0, quote: "测试必须用 pnpm test" }],
  };
  const host = createFakeHost({ claims: [claim] });
  const { session: fakeSession } = createFakeSession({ id: "session-kit-simple-1", messages: sampleMessages() });
  const runtime = createSessionRuntime({ registry, config: { selection: SELECTION }, ports: { ...host, clock: { now } } });
  const cache = createSessionCache(runtime, { max: 2 });
  const ctx = cache.get({ sessionId: "session-kit-simple-1", session: fakeSession });
  assert.equal(cache.get({ sessionId: "session-kit-simple-1", session: fakeSession }), ctx, "同 sid + 同会话对象复用 SessionContext");

  const step = await ctx.compression.beforeStep({ events: fakeSession.snapshotEvents(), usage: { promptTokens: 8000, windowTokens: 20000 } });
  assert.equal(step.ok, true, `简单形态压缩应成功：${step.reason}`);
  const recalled = await ctx.memory.recall({ query: "测试怎么跑", scopeKey: "w:e:/demo" });
  assert.equal(recalled.ok, true, `简单形态召回应成功：${recalled.skipped ?? recalled.error}`);
  assert.equal(recalled.hits[0].claimId, "claim-session-simple-1");
  const injected = await ctx.memory.inject(recalled, { query: "测试怎么跑", scopeKey: "w:e:/demo" });
  assert.equal(injected.ok, true);
  assert.equal(injected.injections.length, 1, "简单形态（run）记忆 provider 也通过 Injection 契约产出标准召回注入");
  assert.equal(injected.injections[0].message.source.form, "recall");
  assert.match(injected.injections[0].message.content[0].text, /测试必须用 pnpm test/);
  const refreshSkipped = await ctx.memory.refresh();
  assert.deepEqual(refreshSkipped, { ok: true, called: false, skipped: "no-refresh", result: null }, "简单形态（run）provider 未实现 refresh 时明确跳过");

  // cache 淘汰：max=2，第 3 个会话挤掉最老的
  assert.equal(cache.peek({ sessionId: "session-kit-simple-1", session: fakeSession }), ctx, "peek：已存在的会话上下文");
  cache.get({ sessionId: "session-kit-simple-2", session: { id: "session-kit-simple-2" } });
  cache.get({ sessionId: "session-kit-simple-3", session: { id: "session-kit-simple-3" } });
  assert.equal(cache.size(), 2);
  assert.equal(cache.peek({ sessionId: "session-kit-simple-1", session: fakeSession }), null, "被淘汰后 peek 拿不到");
  assert.equal(cache.evict("session-kit-simple-3"), true);
  assert.equal(cache.size(), 1);
  cache.dispose();
  assert.equal(cache.size(), 0);
});

test("独立使用 · flows：claimValidity 端口能接入实现特定的有效期检查（commit/version 等）", async () => {
  const claim = {
    id: "claim-validity-port-1",
    kind: "rule",
    scopeKey: "w:e:/demo",
    state: "observed",
    text: "测试必须用 pnpm test",
    validity: { type: "commit", value: "abc123" },
    support: [{ episode: "ep-kit", seq: 0, quote: "测试必须用 pnpm test" }],
  };
  const host = createFakeHost({ claims: [claim] });
  let allow = true;
  const runtime = createSessionRuntime({
    registry: kitRegistry(),
    config: { selection: SELECTION },
    ports: {
      ...host,
      claimValidity: (c, ctx) => {
        assert.equal(ctx.scopeKey, "w:e:/demo");
        return c.id === claim.id ? allow : false;
      },
    },
  });
  const session = runtime.openSession({ sessionId: "session-validity-port-1", scopeKey: "w:e:/demo" });
  const first = await session.memory.recall({ query: "测试怎么跑" });
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(first.hits.length, 1);

  allow = false;
  const second = await session.memory.recall({ query: "测试怎么跑", injectedIds: [] });
  assert.equal(second.ok, true);
  assert.equal(second.skipped, "no-usable-claims");
  assert.equal(second.hits.length, 0);
  session.dispose();
});

test("独立使用 · ports：createJobBag（after/every 登记、cancel/clear/pending、回调异常不抛出）", () => {
  const scheduled = [];
  const cleared = [];
  let id = 0;
  const timers = {
    setTimeout(fn, ms) { const h = ++id; scheduled.push({ h, fn, ms, kind: "timeout" }); return h; },
    clearTimeout(h) { cleared.push({ h, kind: "timeout" }); },
    setInterval(fn, ms) { const h = ++id; scheduled.push({ h, fn, ms, kind: "interval" }); return h; },
    clearInterval(h) { cleared.push({ h, kind: "interval" }); },
  };
  const warnings = [];
  const bag = createJobBag({ timers, logger: { warn: (m) => warnings.push(m) } });
  const a = bag.after(1000, () => {});
  const b = bag.every(500, () => {});
  assert.equal(bag.pending(), 2);
  assert.equal(scheduled.length, 2);
  assert.equal(bag.cancel(a), true);
  assert.equal(bag.cancel(a), false, "重复 cancel 返回 false");
  assert.equal(bag.pending(), 1);
  assert.equal(bag.cancel(b), true);
  const c = bag.after(10, () => { throw new Error("boom"); });
  assert.equal(scheduled.find((s) => s.h === c)?.fn(), undefined, "回调异常不向外抛");
  assert.equal(warnings.length, 1);
  const d = bag.after(10, () => {});
  assert.equal(bag.clear(), 1);
  assert.equal(bag.pending(), 0);
  assert.equal(cleared.length, 3, "a/b 被 cancel、d 被 clear；c 触发后自然结束");
});
