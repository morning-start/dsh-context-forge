import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { createRegistry } from "@morning-start/dsh-context-forge-sdk/contract/registry.mjs";
import { createFakeSession } from "@morning-start/dsh-context-forge-sdk/testing/index.mjs";
import { BUILTIN } from "../algorithms/index.mjs";
import { compressSession } from "../algorithms/compression-failure-first.mjs";
import { createClaimStore } from "../plugin/claim-store.mjs";
import { memoryStoreRoot } from "../plugin/memory-store.mjs";
import { readLastRecall } from "../plugin/recall-inject.mjs";
import { createPreStep, applyInjections } from "../plugin/pre-step.mjs";

const NOW = 1_800_000_000_000;
const SID = "session-pre-step-1111-2222-3333-444455556666";
const CWD = "E:/work/demo";
const SCOPE = "w:e:/work/demo";

const LONG = "第一轮目标：不要动 app/ 下的任务，也不要改 examples/ 的配置。".repeat(160);
const sys = { role: "system", id: "m-sys", content: [{ type: "text", text: "sys prompt" }], source: { kind: "system-prompt" } };
const u1 = { role: "user", id: "m-u1", content: [{ type: "text", text: LONG }], source: { kind: "user" } };
const a1 = { role: "assistant", id: "m-a1", content: [{ type: "text", text: "收到，先看配置。".repeat(200) }], source: { kind: "model" } };
const u2 = { role: "user", id: "m-u2", content: [{ type: "text", text: "第二轮：再加一个接口。" }], source: { kind: "user" } };
const a2 = { role: "assistant", id: "m-a2", content: [{ type: "text", text: "好的。" }], source: { kind: "model" } };
const u3 = { role: "user", id: "m-u3", content: [{ type: "text", text: "第三轮：补测试。" }], source: { kind: "user" } };
const a3 = { role: "assistant", id: "m-a3", content: [{ type: "text", text: "在做。" }], source: { kind: "model" } };
const baseMessages = () => [sys, u1, a1, u2, a2, u3, a3];

function claim() {
  return {
    id: "claim-pre-step-1",
    kind: "rule",
    scopeKey: SCOPE,
    state: "observed",
    text: "测试必须用 pnpm test",
    support: [{ episode: "ep-12345678", seq: 9, quote: "测试必须用 pnpm test" }],
  };
}

function setup({ usage = { promptTokens: 9000, windowTokens: 20000 } } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "forge-pre-step-"));
  fs.writeFileSync(
    path.join(home, "context-forge.json"),
    JSON.stringify({
      version: 1,
      selection: {
        compression: "test-reinject-compression",
        memory: "lexical-claim-recall",
        extraction: "user-constraint-extractive",
      },
    }, null, 2),
  );
  const store = createClaimStore({ root: memoryStoreRoot(home) });
  store.ensureDirs();
  store.putMany("claims", [claim()], { at: 1 });
  store.writeManifest(2);

  const comp = {
    id: "test-reinject-compression",
    version: 1,
    title: "Pre-step test compression",
    deterministic: true,
    usesModel: false,
    lossless: false,
    createSession() {
      return {
        shouldCompress() { return { due: true, reasons: ["test"] }; },
        compress(input) { return compressSession(input); },
        reinject() {
          return [{
            slot: "compression:hot",
            kind: "dsh-context-forge",
            form: "hot",
            text: "压缩重注入一条",
            priority: 10,
            tokens: 5,
            placement: "after-claimed",
          }];
        },
      };
    },
  };
  const registry = createRegistry({
    compression: [comp],
    memory: BUILTIN.memory,
    extraction: BUILTIN.extraction,
  });
  const { session } = createFakeSession({ id: SID, messages: baseMessages() });
  session.header = { cwd: CWD };
  const claimed = { role: "user", id: "m-new", content: [{ type: "text", text: "测试怎么跑？" }], source: { kind: "user" } };
  const payload = { agent: { id: SID, session }, messages: [claimed] };
  const decision = { kind: "enter", messages: [claimed] };
  const preStep = createPreStep({
    home,
    registry,
    readUsage: () => usage,
    now: () => NOW,
  });
  return { home, session, claimed, payload, decision, preStep };
}

test("pre-step：统一走 beforeStep —— 压缩重注入与记忆召回都进 decision.messages，召回诊断照常写", async () => {
  const { home, session, payload, decision, preStep } = setup();
  const before = session.snapshotEvents().length;
  const out = await preStep(payload, async () => decision);
  assert.notEqual(out, decision);
  assert.equal(decision.messages.length, 1, "原 decision 数组不被修改");
  assert.equal(out.messages[0], payload.messages[0], "claimed 消息保留在最前");
  assert.equal(out.messages.length, 3, "压缩重注入 + 记忆召回各一条");
  const joined = out.messages.slice(1).map((m) => m.content?.[0]?.text ?? "").join("\n");
  assert.match(joined, /压缩重注入一条/);
  assert.match(joined, /context-forge · 长期记忆召回/);
  assert.match(joined, /测试必须用 pnpm test/);
  assert.ok(session.snapshotEvents().length > before, "压缩仍然通过 surface replace 生效");
  const last = readLastRecall(home);
  assert.equal(last.ok, true);
  assert.equal(last.query, "测试怎么跑？");
  assert.equal(last.scopeKey, SCOPE);
  assert.equal(last.hits, 1);
  preStep.dispose();
  fs.rmSync(home, { recursive: true, force: true });
});

test("pre-step：usage 读不到时压缩跳过，但记忆召回仍能独立注入（旧链里这是两个监听器）", async () => {
  const { home, session, payload, decision, preStep } = setup({ usage: null });
  const before = session.snapshotEvents().length;
  const out = await preStep(payload, async () => decision);
  assert.equal(out.messages.length, 2, "只有记忆召回注入");
  assert.match(out.messages[1].content[0].text, /context-forge · 长期记忆召回/);
  assert.equal(session.snapshotEvents().length, before, "没有 usage 不应写 surface");
  assert.equal(readLastRecall(home).hits, 1);
  preStep.dispose();
  fs.rmSync(home, { recursive: true, force: true });
});

test("applyInjections：按 placement 分组并保持输入顺序，不改原数组", () => {
  const claimed = { id: "c" };
  const other = { id: "o" };
  const mk = (id) => ({ placement: id.startsWith("p") ? "prepend" : id.startsWith("a") ? "after-claimed" : "append", message: { id } });
  const messages = [claimed, other];
  const out = applyInjections(messages, [claimed], [mk("p1"), mk("a1"), mk("z1"), mk("a2"), mk("p2")]);
  assert.deepEqual(out.map((m) => m.id), ["p1", "p2", "c", "a1", "a2", "o", "z1"]);
  assert.deepEqual(messages.map((m) => m.id), ["c", "o"], "原数组未被修改");
  assert.equal(applyInjections(messages, [claimed], []), messages);
});
