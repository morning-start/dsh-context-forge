import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  createMemoryAuto,
  readMemoryPolicy,
  loadMemoryAutoState,
  saveMemoryAutoState,
  memoryAutoStatePath,
} from "../plugin/memory-auto.mjs";
import { writeClaimsToStore, resolveMemoryStore, memoryStoreRoot } from "../plugin/memory-store.mjs";
import { readLastExtraction } from "../plugin/extract-once.mjs";
import { REGISTRY } from "../algorithms/index.mjs";
import { createRegistry } from "@morning-start/dsh-context-forge-sdk/contract/registry.mjs";
import { DEFAULT_MEMORY_POLICY } from "@morning-start/dsh-context-forge-sdk/contract/memory-auto.mjs";

const SID = "session-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const EP = "ep-aaaaaaaa";
const tmpHome = () => fs.mkdtempSync(path.join(os.tmpdir(), "cmc-memory-auto-"));

function cfg(home, { extraction = "user-constraint-extractive", memoryAuto } = {}) {
  const selection = { compression: "failure-first-extractive", memory: "lexical-claim-recall" };
  if (extraction === null) selection.extraction = null; // 明确「不提取」
  else if (extraction) selection.extraction = extraction;
  const obj = { version: 1, selection };
  if (memoryAuto !== undefined) obj.memoryAuto = memoryAuto;
  fs.writeFileSync(path.join(home, "context-forge.json"), JSON.stringify(obj));
  return obj;
}

const userEv = (seq, text) => ({
  type: "user/message", seq, time: seq, data: { content: [{ type: "text", text }], source: { kind: "user" } },
});
const makeSession = (cwd, eventsRef) => ({
  id: SID, header: { cwd }, snapshotEvents: () => (typeof eventsRef === "function" ? eventsRef() : eventsRef.slice()),
});
const payload = (session) => ({ agent: { id: SID, session } });

function clock() {
  let t = 1_700_000_000_000;
  return () => (t += 1);
}
function recorder() {
  const calls = [];
  const writeClaims = async (args) => {
    calls.push(args);
    return { ok: true, written: args.claims.length, unchanged: 0, total: args.claims.length };
  };
  return { calls, writeClaims };
}

test("自动触发：9 轮不提取；第 10 轮 turn-stopping 触发（10 轮）→ 增量提取 → 写库 → 游标/计数清零；无新事件再 10 轮不写", async () => {
  const home = tmpHome();
  cfg(home);
  const events = [userEv(1, "提交前必须跑测试，不要改 app/")];
  const session = makeSession("D:\\work\\demo", events);
  const rec = recorder();
  const auto = createMemoryAuto({ home, registry: REGISTRY, now: clock(), writeClaims: rec.writeClaims });

  for (let i = 0; i < 9; i += 1) await auto.onTurnStopping(payload(session));
  assert.equal(rec.calls.length, 0, "9 轮不提取");
  assert.equal(loadMemoryAutoState(home, SID).sinceLast.turns, 9);
  assert.equal(loadMemoryAutoState(home, SID).lastDecision.reason, "not-due", "A3：没到点也要有每会话理由");

  await auto.onTurnStopping(payload(session));
  assert.equal(rec.calls.length, 1, "第 10 轮触发");
  const got = rec.calls[0];
  assert.equal(got.storeRoot, memoryStoreRoot(home));
  assert.ok(got.claims.length >= 1, "UCE 从约束句产出 claim");
  const claim = got.claims[0];
  assert.equal(claim.support[0].episode, EP);
  assert.equal(claim.support[0].seq, 1);
  assert.equal(claim.scopeKey, "w:d:/work/demo", "scope 来自 session.header.cwd（与 longmemory 同规范化）");
  assert.equal(claim._store?.recordedBy?.algorithm, "user-constraint-extractive", "写入的 claim 标注记录算法");
  const st = loadMemoryAutoState(home, SID);
  assert.deepEqual(st.sinceLast, { turns: 0, steps: 0, compressions: 0 });
  assert.equal(st.lastSeq, 1);
  assert.ok(Number.isFinite(st.lastRunAt));
  const last = readLastExtraction(home);
  assert.equal(last.ok, true);
  assert.equal(last.auto, true);
  assert.deepEqual(last.reason, ["turns"]);
  assert.equal(last.written, got.claims.length);
  assert.equal(last.claims, got.claims.length);
  assert.equal(last.accepted, got.claims.length);
  assert.equal(st.lastResult.ok, true, "A3：每会话状态记最近一次结果");
  assert.equal(st.lastResult.written, got.claims.length);
  assert.equal(st.lastDecision.reason, "due");

  // 没有新事件：再来 10 轮 → ok:true 0 条、不再写库、游标不倒退
  for (let i = 0; i < 10; i += 1) await auto.onTurnStopping(payload(session));
  assert.equal(rec.calls.length, 1, "没有新事件不写库");
  const st2 = loadMemoryAutoState(home, SID);
  assert.equal(st2.lastSeq, 1);
  assert.deepEqual(st2.sinceLast, { turns: 0, steps: 0, compressions: 0 });
  assert.equal(readLastExtraction(home).claims, 0);
  assert.equal(readLastExtraction(home).ok, true);

  // 新增事件 seq 2 → 再 10 轮 → 只把新增事件给 provider（support.seq 只有 2）
  events.push(userEv(2, "记得先备份再改配置"));
  for (let i = 0; i < 10; i += 1) await auto.onTurnStopping(payload(session));
  assert.equal(rec.calls.length, 2);
  const c2 = rec.calls[1].claims;
  assert.ok(c2.length >= 1);
  assert.ok(c2.every((c) => c.support.every((s) => s.seq === 2)), JSON.stringify(c2.map((c) => c.support)));
  assert.equal(loadMemoryAutoState(home, SID).lastSeq, 2);
});

test("触发：5 次压缩 → 该轮收尾触发（reasons 含 compressions）；100 步 → 触发（pre-step 计数且 decision 原样返回）", async () => {
  // 压缩
  {
    const home = tmpHome();
    cfg(home);
    const session = makeSession("D:\\work\\demo", [userEv(1, "永远不要删除数据")]);
    const rec = recorder();
    const auto = createMemoryAuto({ home, registry: REGISTRY, now: clock(), writeClaims: rec.writeClaims });
    for (let i = 0; i < 5; i += 1) auto.onCompression(SID);
    assert.equal(rec.calls.length, 0);
    await auto.onTurnStopping(payload(session));
    assert.equal(rec.calls.length, 1);
    assert.deepEqual(readLastExtraction(home).reason, ["compressions"]);
  }
  // 步数
  {
    const home = tmpHome();
    cfg(home);
    const session = makeSession("D:\\work\\demo", [userEv(1, "必须跑测试")]);
    const rec = recorder();
    const auto = createMemoryAuto({ home, registry: REGISTRY, now: clock(), writeClaims: rec.writeClaims });
    for (let i = 0; i < 100; i += 1) {
      const decision = await auto.onPreStep(payload(session), async () => ({ kind: "enter", messages: [] }));
      assert.deepEqual(decision, { kind: "enter", messages: [] }, "pre-step 监听器必须原样返回 decision");
    }
    assert.equal(loadMemoryAutoState(home, SID).sinceLast.steps, 100);
    assert.equal(rec.calls.length, 0, "步数只在轮次收尾执行");
    await auto.onTurnStopping(payload(session));
    assert.equal(rec.calls.length, 1);
    assert.ok(readLastExtraction(home).reason.includes("steps"));
  }
});

test("坏引文：不合格 provider → 不写库、不清零/不前移游标、lastExtraction 有 extract/quote；下一轮继续再试", async () => {
  const bad = {
    id: "bad-quote", version: 1, title: "bad", deterministic: true, usesModel: false,
    run: (s) => [{ id: "c1", kind: "rule", scopeKey: s.scopeKey, state: "observed", text: "x", support: [{ episode: s.episode, seq: 1, quote: "改过的引文" }] }],
  };
  const registry = createRegistry({ compression: REGISTRY.list("compression"), memory: REGISTRY.list("memory"), extraction: [bad] });
  const home = tmpHome();
  cfg(home, { extraction: "bad-quote" });
  const session = makeSession("D:\\work\\demo", [userEv(1, "必须跑测试")]);
  const rec = recorder();
  const auto = createMemoryAuto({ home, registry, now: clock(), writeClaims: rec.writeClaims });
  for (let i = 0; i < 10; i += 1) await auto.onTurnStopping(payload(session));
  assert.equal(rec.calls.length, 0, "conformance 红 → 不写库");
  const st = loadMemoryAutoState(home, SID);
  assert.equal(st.lastSeq, null, "失败不前移游标");
  assert.equal(st.sinceLast.turns, 10, "失败不清零计数");
  const last = readLastExtraction(home);
  assert.equal(last.ok, false);
  assert.ok(last.errors.some((e) => e.code === "extract/quote"), JSON.stringify(last.errors));
  await auto.onTurnStopping(payload(session));
  assert.equal(loadMemoryAutoState(home, SID).sinceLast.turns, 11, "下一轮还会再试");
  assert.equal(rec.calls.length, 0);
});

test("异常不破坏会话 / 没选 extraction 不提取 / 策略 enabled:false 不计数", async () => {
  {
    const home = tmpHome();
    cfg(home);
    const broken = makeSession("D:\\work\\demo", () => { throw new Error("snapshot boom"); });
    const auto = createMemoryAuto({ home, registry: REGISTRY, now: clock(), writeClaims: recorder().writeClaims });
    for (let i = 0; i < 10; i += 1) await auto.onTurnStopping(payload(broken));
    assert.equal(readLastExtraction(home).ok, true, "读不到事件按 0 新事件处理，不抛");
  }
  {
    const home = tmpHome();
    cfg(home, { extraction: null });
    const session = makeSession("D:\\work\\demo", [userEv(1, "必须跑测试")]);
    const rec = recorder();
    const auto = createMemoryAuto({ home, registry: REGISTRY, now: clock(), writeClaims: rec.writeClaims });
    for (let i = 0; i < 10; i += 1) await auto.onTurnStopping(payload(session));
    assert.equal(rec.calls.length, 0, "没选 extraction → 不提取");
    assert.equal(loadMemoryAutoState(home, SID).sinceLast.turns, 10, "计数照走（等用户选了就有基数）");
  }
  {
    const home = tmpHome();
    cfg(home, { memoryAuto: { enabled: false } });
    const session = makeSession("D:\\work\\demo", [userEv(1, "必须跑测试")]);
    const rec = recorder();
    const auto = createMemoryAuto({ home, registry: REGISTRY, now: clock(), writeClaims: rec.writeClaims });
    for (let i = 0; i < 12; i += 1) await auto.onTurnStopping(payload(session));
    assert.equal(rec.calls.length, 0);
    assert.equal(loadMemoryAutoState(home, SID).sinceLast.turns, 0, "disabled 不计");
  }
});

test("agent 工具 memory_extract_now：立即提取并写入（不看阈值）；onAgentCall:false 拒绝；onSessionEnd 兜底", async () => {
  {
    const home = tmpHome();
    cfg(home);
    const session = makeSession("D:\\work\\demo", [userEv(1, "必须跑测试"), userEv(2, "记得备份")]);
    const rec = recorder();
    const auto = createMemoryAuto({ home, registry: REGISTRY, now: clock(), writeClaims: rec.writeClaims });
    const out = await auto.tool.execute({}, { agent: { id: SID, session } });
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.equal(out.written, rec.calls[0].claims.length);
    assert.ok(out.claims >= 2);
    assert.deepEqual(readLastExtraction(home).reason, ["agent-call"]);
    assert.equal(loadMemoryAutoState(home, SID).lastSeq, 2);
  }
  {
    const home = tmpHome();
    cfg(home, { memoryAuto: { onAgentCall: false } });
    const session = makeSession("D:\\work\\demo", [userEv(1, "必须跑测试")]);
    const rec = recorder();
    const auto = createMemoryAuto({ home, registry: REGISTRY, now: clock(), writeClaims: rec.writeClaims });
    const out = await auto.tool.execute({}, { agent: { id: SID, session } });
    assert.equal(out.ok, false);
    assert.match(out.error, /onAgentCall/);
    assert.equal(rec.calls.length, 0);
  }
  {
    const home = tmpHome();
    cfg(home);
    const session = makeSession("D:\\work\\demo", [userEv(1, "必须跑测试")]);
    const rec = recorder();
    const auto = createMemoryAuto({ home, registry: REGISTRY, now: clock(), writeClaims: rec.writeClaims });
    await auto.onSessionEnd(payload(session));
    assert.equal(rec.calls.length, 1, "会话结束兜底提取（不看阈值）");
    assert.deepEqual(readLastExtraction(home).reason, ["session-end"]);
  }
});

test("readMemoryPolicy：默认 10/100/5；partial 合并默认；坏策略回默认；状态文件路径安全", () => {
  const home = tmpHome();
  assert.deepEqual({ ...readMemoryPolicy(home) }, { ...DEFAULT_MEMORY_POLICY });
  cfg(home, { memoryAuto: { afterTurns: 2 } });
  const p = readMemoryPolicy(home);
  assert.equal(p.afterTurns, 2);
  assert.equal(p.afterSteps, DEFAULT_MEMORY_POLICY.afterSteps, "未写的字段用默认");
  cfg(home, { memoryAuto: { afterTurns: -1 } });
  assert.equal(readMemoryPolicy(home).afterTurns, 10, "坏策略回默认");
  assert.equal(memoryAutoStatePath(home, "session-a/b:c").includes("memory-auto"), true);
  saveMemoryAutoState(home, "session-a/b:c", { lastSeq: 3, sinceLast: { turns: 2, steps: 4, compressions: 1 }, lastRunAt: 5 });
  const st = loadMemoryAutoState(home, "session-a/b:c");
  assert.equal(st.lastSeq, 3);
  assert.equal(st.sinceLast.steps, 4);
});

test("memory-store：writeClaimsToStore 经注入 createStore 走 ensureDirs→putMany→writeManifest→verify；空批次不解析；解析失败 available:false", async () => {
  const storeRoot = path.join(tmpHome(), "store");
  const calls = [];
  const fakeStore = {
    ensureDirs: () => calls.push("ensureDirs"),
    putMany: (kind, claims, opts) => { calls.push(`putMany:${kind}:${claims.length}:${opts.at}`); return { total: claims.length, written: claims.length, unchanged: 0 }; },
    writeManifest: (at) => calls.push(`writeManifest:${at}`),
    verify: () => { calls.push("verify"); return { ok: true, errors: [] }; },
  };
  const createStore = (opts) => { calls.push(`createStore:${opts.root}`); return fakeStore; };
  const claims = [{ id: "c1" }];
  const res = await writeClaimsToStore({ storeRoot, claims, at: 123, createStore });
  assert.equal(res.ok, true);
  assert.equal(res.written, 1);
  assert.equal(res.verifyOk, true);
  assert.deepEqual(calls, [`createStore:${storeRoot}`, "ensureDirs", "putMany:claims:1:123", "writeManifest:123", "verify"]);
  const empty = await writeClaimsToStore({ storeRoot, claims: [], at: 1, env: { LONGMEMORY_STORE_MODULE: "nope" } });
  assert.equal(empty.ok, true);
  const missing = await writeClaimsToStore({ storeRoot, claims, at: 1, env: { LONGMEMORY_STORE_MODULE: "definitely-not-a-module-xyz" } });
  assert.equal(missing.ok, false);
  assert.equal(missing.available, false);
  assert.match(String(missing.error), /definitely-not-a-module-xyz|Cannot find/i);
  const badResolve = await resolveMemoryStore({ env: { LONGMEMORY_STORE_MODULE: "definitely-not-a-module-xyz" } });
  assert.equal(badResolve.ok, false);
});

test("memory-store 真库：内置 claim store 写 UCE claims → verify ok / longmemory verify 也能读；重写幂等（unchanged）", async (t) => {
  const resolved = await resolveMemoryStore({ env: {} });
  assert.equal(resolved.ok, true, "v1.9：默认 store 是内置的，不依赖 dsh-gokifu-longmemory 包");
  assert.equal(resolved.source, "builtin");
  const home = tmpHome();
  const storeRoot = memoryStoreRoot(home);
  const { runExtractionCore } = await import("../plugin/extract-core.mjs");
  const events = [userEv(1, "必须跑测试"), userEv(2, "记得备份")];
  const core = await runExtractionCore({ events, episode: EP, scopeKey: "w:d:/work/demo", limit: 12, providerId: "user-constraint-extractive", registry: REGISTRY, now: 1 });
  assert.equal(core.ok, true, JSON.stringify(core.errors));
  assert.ok(core.claims.length >= 2);
  const first = await writeClaimsToStore({ storeRoot, claims: core.claims, at: 111, createStore: resolved.createStore });
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(first.written, core.claims.length);
  assert.equal(first.verifyOk, true);
  const store = resolved.createStore({ root: storeRoot, user: "owner" });
  const list = store.list("claims").map((x) => x.record).filter(Boolean);
  assert.equal(list.length, core.claims.length);
  assert.ok(list.every((c) => String(c.id).startsWith("x-")), "UCE claim id x-… 进库");
  const again = await writeClaimsToStore({ storeRoot, claims: core.claims, at: 222, createStore: resolved.createStore });
  assert.equal(again.ok, true);
  assert.equal(again.written, 0, "同内容重写 unchanged");
  assert.equal(again.unchanged, core.claims.length);
  // 跨实现兼容（可选）：本机有 longmemory 仓时，用它的 verify/list 读同一个库 → 必须 ok
  try {
    const lm = await import("dsh-gokifu-longmemory/store");
    const longStore = lm.createStore({ root: storeRoot, user: "owner" });
    const v = longStore.verify();
    assert.equal(v.ok, true, JSON.stringify(v.errors ?? []).slice(0, 400));
    assert.equal(longStore.list("claims").filter((x) => x.record).length, core.claims.length);
  } catch (error) {
    if (error?.code !== "ERR_MODULE_NOT_FOUND") throw error;
    t.diagnostic("longmemory 不在本机 node_modules（跳过跨实现交叉验证）");
  }
});

test("v1.9.7 limit 打满时按 seq 往前分批：limit=2 的 4 条约束一条不丢、跨批重复不重复写，游标仍推到 maxSeq", async () => {
  const home = tmpHome();
  cfg(home);
  const events = [
    userEv(1, "第一条：必须跑测试。"),
    userEv(3, "第一条：必须跑测试。"),
    userEv(5, "第二条：不要动 app/。"),
    userEv(7, "第三条：记得先备份。"),
    userEv(9, "第四条：禁止提交密钥。"),
  ];
  const session = makeSession("D:\\work\\demo", events);
  const rec = recorder();
  const auto = createMemoryAuto({ home, registry: REGISTRY, now: clock(), writeClaims: rec.writeClaims, limit: 2 });
  const res = await auto.runOnce({ session, sid: SID, providerId: "user-constraint-extractive", reason: ["test"] });
  assert.equal(res.ok, true);
  assert.equal(res.claims, 4, "四句都抽到（没被 limit=2 截成 2 条）");
  assert.equal(rec.calls.length, 1);
  assert.deepEqual(rec.calls[0].claims.map((c) => c.support[0].seq).sort((a, b) => a - b), [3, 5, 7, 9], "跨批重复的同一句话只留一条（seq 1 的重复被去重）");
  assert.equal(new Set(rec.calls[0].claims.map((c) => c.text)).size, 4, "4 条不同文本");
  assert.equal(loadMemoryAutoState(home, SID).lastSeq, 9, "游标仍推到 maxSeq（都已处理）");
});

test("v1.9.7 scope 回退：session 没有 header 只有 cwd 也能提取（与 recall-inject 同口径）", async () => {
  const home = tmpHome();
  cfg(home);
  const events = [userEv(1, "提交前必须跑测试。")];
  const session = { id: SID, cwd: "D:\\work\\demo", snapshotEvents: () => events.slice() };
  const rec = recorder();
  const auto = createMemoryAuto({ home, registry: REGISTRY, now: clock(), writeClaims: rec.writeClaims });
  const res = await auto.runOnce({ session, sid: SID, providerId: "user-constraint-extractive", reason: ["test"] });
  assert.equal(res.ok, true);
  assert.equal(res.scopeKey, "w:d:/work/demo");
  assert.equal(rec.calls.length, 1);
});
