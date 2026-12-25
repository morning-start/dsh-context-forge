import test from "node:test";
import assert from "node:assert/strict";

import { createRegistry } from "@morning-start/dsh-context-forge-sdk/contract/registry.mjs";
import { createSessionRuntime } from "@morning-start/dsh-context-forge-sdk/flows/session.mjs";
import { createFakeHost } from "@morning-start/dsh-context-forge-sdk/testing/index.mjs";
import { attemptCompression } from "@morning-start/dsh-context-forge-sdk/engine/compress.mjs";
import { modelPortFor } from "@morning-start/dsh-context-forge-sdk/ports/index.mjs";
import { BUILTIN } from "../algorithms/index.mjs";

const NOW = 1_800_000_000_000;

test("port 端口：model / embedding / rerank 进入 provider 上下文，图与检索端口进入 recall 输入", async () => {
  const model = { invoke: async () => ({ text: "ok" }) };
  const embedding = { embed: async (texts) => texts.map(() => [0.1, 0.2]) };
  const rerank = { rerank: async () => ({ results: [] }) };
  const seen = { ctx: null, recallInput: null };

  const comp = {
    id: "port-context-compression",
    version: 1,
    title: "Port context compression",
    deterministic: true,
    usesModel: false,
    createSession(ctx) {
      seen.ctx = { model: ctx.model, embedding: ctx.embedding, rerank: ctx.rerank };
      return { compress() { throw new Error("not used"); } };
    },
  };
  const mem = {
    id: "port-context-memory",
    version: 1,
    title: "Port context memory",
    deterministic: true,
    usesModel: false,
    run(input) {
      seen.recallInput = input;
      return {
        algorithm: mem.id,
        version: 1,
        query: input.query,
        scopeKey: input.scopeKey,
        hits: [],
        budgetTokens: input.budgetTokens,
        tokensEstimate: 0,
        dropped: { count: 0 },
      };
    },
  };
  const selection = {
    compression: comp.id,
    memory: mem.id,
    extraction: BUILTIN.extraction[0].id,
  };
  const host = createFakeHost({ now: NOW });
  const registry = createRegistry({
    compression: [comp],
    memory: [mem],
    extraction: BUILTIN.extraction,
  });
  const runtime = createSessionRuntime({
    registry,
    config: { selection },
    ports: { ...host, model, embedding, rerank },
  });
  const session = runtime.openSession({ sessionId: "session-port-1", scopeKey: "w:e:/demo" });
  const graph = { version: 1, nodes: {}, edges: {} };
  const claim = {
    id: "port-claim-1",
    kind: "rule",
    scopeKey: "w:e:/demo",
    state: "observed",
    text: "测试必须用 pnpm test",
    support: [{ episode: "ep-12345678", seq: 1, quote: "测试必须用 pnpm test" }],
  };
  const recalled = await session.memory.recall({ claims: [claim], query: "测试", scopeKey: "w:e:/demo", graph });
  assert.equal(recalled.ok, true, JSON.stringify(recalled));
  assert.equal(seen.recallInput.graph, graph);
  assert.equal(seen.recallInput.embedding, embedding);
  assert.equal(seen.recallInput.rerank, rerank);
  assert.equal(seen.recallInput.query, "测试");

  await session.compression.beforeStep({ events: [], usage: { promptTokens: 1, windowTokens: 2 } });
  assert.equal(seen.ctx.model, model);
  assert.equal(seen.ctx.embedding, embedding);
  assert.equal(seen.ctx.rerank, rerank);
  session.dispose();
});

test("压缩算法输入：model 端口经 engine 送到 provider.run（生成式算法用）", async () => {
  const model = { invoke: async () => ({ text: "summary" }) };
  let seen = null;
  const events = [
    { seq: 0, type: "user/message", data: { role: "user", content: [{ type: "text", text: "第一轮目标" }] } },
    { seq: 1, type: "user/message", data: { role: "user", content: [{ type: "text", text: "第二轮补充" }] } },
  ];
  const session = {
    surface: { nodes: [0, 1] },
    eventAt: (seq) => events[seq],
    deriveEventMessage: (ev) => ev.data,
    snapshotEvents: () => events,
  };
  const result = await attemptCompression({
    session,
    sessionId: "session-model-port-1",
    algorithm: {
      id: "model-using-compression",
      run(input) {
        seen = input.model;
        return { items: [] }; // 故意不合法：这里只验端口是否送到 provider
      },
    },
    events,
    windowTokens: 20000,
    model,
    planReplacement: () => ({
      ok: true,
      messages: [],
      middle: events.map((e) => e.data),
      shadowedSeqs: [0, 1],
      startSeq: 0,
      endSeq: 1,
    }),
  });
  assert.equal(result.ok, false);
  assert.equal(seen, model);
});

test("角色模型端口：压缩 provider 拿 compression 端口，记忆 provider 拿 memory 端口", async () => {
  const compressionModel = { invoke: async () => ({ text: "c" }) };
  const memoryModel = { invoke: async () => ({ text: "m" }) };
  const seen = { compression: null, memory: null };
  const comp = {
    id: "role-compression",
    version: 1,
    title: "Role compression",
    deterministic: true,
    usesModel: false,
    createSession(ctx) {
      seen.compression = ctx.model;
      return { compress() { throw new Error("not used"); } };
    },
  };
  const mem = {
    id: "role-memory",
    version: 1,
    title: "Role memory",
    deterministic: true,
    usesModel: false,
    createSession(ctx) {
      seen.memory = ctx.model;
      return {
        recall(input) {
          return {
            algorithm: mem.id,
            version: 1,
            query: input.query,
            scopeKey: input.scopeKey,
            hits: [],
            budgetTokens: 10,
            tokensEstimate: 0,
            dropped: { count: 0 },
          };
        },
      };
    },
  };
  const registry = createRegistry({ compression: [comp], memory: [mem], extraction: BUILTIN.extraction });
  const runtime = createSessionRuntime({
    registry,
    config: { selection: { compression: comp.id, memory: mem.id, extraction: BUILTIN.extraction[0].id } },
    ports: { ...createFakeHost({ now: NOW }), model: { compression: compressionModel, memory: memoryModel } },
  });
  const session = runtime.openSession({ sessionId: "session-role-model-1", scopeKey: "w:e:/demo" });
  await session.compression.beforeStep({ events: [], usage: { promptTokens: 1, windowTokens: 2 } });
  const recalled = await session.memory.recall({
    claims: [{
      id: "role-claim-1",
      kind: "rule",
      scopeKey: "w:e:/demo",
      state: "observed",
      text: "测试必须用 pnpm test",
      support: [{ episode: "ep-12345678", seq: 1, quote: "测试必须用 pnpm test" }],
    }],
    query: "测试",
    scopeKey: "w:e:/demo",
  });
  assert.equal(seen.compression, compressionModel);
  assert.equal(seen.memory, memoryModel);
  assert.equal(modelPortFor({ model: { compression: compressionModel, memory: memoryModel } }, "extraction"), memoryModel);
  assert.equal(recalled.ok, true);
  session.dispose();
});
