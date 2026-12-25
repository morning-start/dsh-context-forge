import test from "node:test";
import assert from "node:assert/strict";

import { createRegistry } from "@morning-start/dsh-context-forge-sdk/contract/registry.mjs";
import { createSessionRuntime } from "@morning-start/dsh-context-forge-sdk/flows/session.mjs";
import { createFakeHost } from "@morning-start/dsh-context-forge-sdk/testing/index.mjs";
import { makeRoots, makeSettled, makeBudget } from "@morning-start/dsh-context-forge-sdk/contract/protocols.mjs";
import { BUILTIN } from "../algorithms/index.mjs";

const NOW = 1_800_000_000_000;

test("protocols：roots / settled / budget 可生产、可消费、跨会话可见；非法形状返回结构化错误", () => {
  const host = createFakeHost({ now: NOW });
  const runtime = createSessionRuntime({ registry: createRegistry({}), ports: host });
  const session = runtime.openSession({ sessionId: "session-proto-a", scopeKey: "w:e:/demo" });

  // roots：单例
  let r = session.protocols.roots.get();
  assert.deepEqual(r, { ok: true, roots: null });
  r = session.protocols.roots.set({ graphRoot: "E:/graph", dshHome: "E:/dsh" });
  assert.equal(r.ok, true);
  assert.equal(r.roots.graphRoot, "E:/graph");
  assert.equal(r.roots.writtenAt, NOW);
  assert.equal(r.roots.version, 1);
  assert.equal(session.protocols.roots.get().roots.dshHome, "E:/dsh");

  // settled：按 edgeId
  r = session.protocols.settled.set({ edgeId: "e-1", by: "manual", episode: "ep-12345678" });
  assert.equal(r.ok, true);
  assert.equal(r.settled.settledAt, NOW);
  assert.equal(session.protocols.settled.get("e-1").settled.by, "manual");
  assert.equal(session.protocols.settled.get("e-missing").settled, null);
  assert.equal(session.protocols.settled.list().settled.length, 1);

  // budget：按 owner
  r = session.protocols.budget.set({ owner: "memory", stepCapTokens: 500 });
  assert.equal(r.ok, true);
  assert.equal(r.budget.updatedAt, NOW);
  assert.equal(session.protocols.budget.get("memory").budget.stepCapTokens, 500);
  assert.equal(session.protocols.budget.list().budget.length, 1);

  // 同一 runtime 的另一个会话共享同一份协议状态（跨会话协同）
  const session2 = runtime.openSession({ sessionId: "session-proto-b", scopeKey: "w:e:/demo" });
  assert.equal(session2.protocols.roots.get().roots.graphRoot, "E:/graph");
  assert.equal(session2.protocols.settled.get("e-1").settled.episode, "ep-12345678");
  assert.equal(session2.protocols.budget.get("memory").budget.stepCapTokens, 500);

  // 非法输入：结构化错误，不写入
  const badRoots = session.protocols.roots.set({ graphRoot: "relative", dshHome: "E:/dsh" });
  assert.equal(badRoots.ok, false);
  assert.equal(badRoots.error, "invalid");
  assert.equal(badRoots.errors[0].code, "roots/graphRoot");
  const badSettled = session.protocols.settled.set({ edgeId: "", by: "manual", episode: "ep-1" });
  assert.equal(badSettled.ok, false);
  assert.equal(badSettled.errors[0].code, "settled/edgeId");
  const badBudget = session.protocols.budget.set({ owner: "memory", stepCapTokens: 0 });
  assert.equal(badBudget.ok, false);
  assert.equal(badBudget.errors[0].code, "budget/stepCapTokens");
  assert.equal(session.protocols.settled.set({ edgeId: "e-bad", by: "unknown", episode: "ep-1" }).ok, false);
  assert.equal(session.protocols.settled.get("e-bad").settled, null);

  // 构造器本身也校验（供不经过 session 的实现复用）
  assert.throws(() => makeRoots({ graphRoot: "relative", dshHome: "E:/dsh" }), (e) => e.code === "roots/graphRoot");
  assert.throws(() => makeSettled({ edgeId: "e", by: "nope", episode: "ep" }), (e) => e.code === "settled/by");
  assert.throws(() => makeBudget({ owner: "memory", stepCapTokens: 1.5 }), (e) => e.code === "budget/stepCapTokens");

  session.dispose();
  session2.dispose();
});

test("protocols：对象 provider 的 createSession 上下文能拿到同一个协议端口", async () => {
  const host = createFakeHost({ now: NOW });
  let seen = null;
  const comp = {
    id: "proto-context-compression",
    version: 1,
    title: "Protocol context compression",
    deterministic: true,
    usesModel: false,
    createSession(ctx) {
      seen = ctx.protocols;
      return { compress: () => { throw new Error("not used"); } };
    },
  };
  const registry = createRegistry({ compression: [comp], memory: BUILTIN.memory, extraction: BUILTIN.extraction });
  const runtime = createSessionRuntime({
    registry,
    config: { selection: { compression: comp.id, memory: BUILTIN.memory[0].id, extraction: BUILTIN.extraction[0].id } },
    ports: host,
  });
  const session = runtime.openSession({ sessionId: "session-proto-c", scopeKey: "w:e:/demo" });
  await session.compression.beforeStep({ events: [], usage: { promptTokens: 1, windowTokens: 2 } });
  const result = session.protocols.roots.set({ graphRoot: "E:/graph", dshHome: "E:/dsh" });
  assert.equal(result.ok, true);
  assert.equal(typeof seen?.get, "function");
  assert.equal(typeof seen?.set, "function");
  assert.equal(seen.get("roots").graphRoot, "E:/graph");
  session.dispose();
});
