import test from "node:test";
import assert from "node:assert/strict";

import { createHostModelPort, createHostModelPorts } from "../plugin/model-port.mjs";
import { DEFAULT_MODEL_CONFIG, DEFAULT_MODEL_ROLE_CONFIG, normalizeModelConfig, validateModelConfig } from "../plugin/model-config.mjs";

function fakeCtx({ follow = { provider: "dsh-provider", model: "dsh-model" }, chunks = null, selection = null } = {}) {
  const calls = [];
  const llm = {
    stream(options) {
      calls.push(options);
      const list = chunks ?? [
        { type: "text-delta", index: 0, text: "hello " },
        { type: "text-delta", index: 0, text: "world" },
        { type: "usage", usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 } },
        { type: "finish", reason: { kind: "stop" } },
      ];
      return (async function* () {
        for (const chunk of list) yield chunk;
      })();
    },
    listProviders: () => [{ id: "dsh-provider", name: "DSH" }],
  };
  const ctx = {
    calls,
    get(key) {
      if (key === "llm") return llm;
      if (key === "agentDefaultModel") return { currentSelection: () => follow };
      return null;
    },
  };
  return { ctx, calls };
}

test("model-config：默认 follow；fixed 必须有 provider/model；normalize 回落默认", () => {
  assert.equal(DEFAULT_MODEL_CONFIG.compression.mode, "follow");
  assert.equal(DEFAULT_MODEL_CONFIG.memory.mode, "follow");
  assert.equal(DEFAULT_MODEL_ROLE_CONFIG.mode, "follow");
  assert.equal(validateModelConfig({ mode: "follow", provider: "", model: "", maxTokens: 1024, temperature: 0 }).ok, true);
  const bad = validateModelConfig({ mode: "fixed", provider: "", model: "", maxTokens: 1024, temperature: 0 });
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.errors.map((e) => e.path).sort(), ["model", "provider"]);
  assert.equal(validateModelConfig({ mode: "fixed", provider: "p", model: "m", maxTokens: 0, temperature: 3 }).ok, false);
  assert.deepEqual(normalizeModelConfig({ mode: "nope", maxTokens: -1, temperature: 9 }), { compression: { ...DEFAULT_MODEL_ROLE_CONFIG }, memory: { ...DEFAULT_MODEL_ROLE_CONFIG } });
  const twoRoles = normalizeModelConfig({
    compression: { mode: "fixed", provider: "p1", model: "m1", maxTokens: 111, temperature: 0.1 },
    memory: { mode: "follow", provider: "", model: "", maxTokens: 222, temperature: 0.2 },
  });
  assert.equal(twoRoles.compression.model, "m1");
  assert.equal(twoRoles.memory.maxTokens, 222);
  assert.equal(validateModelConfig(twoRoles).ok, true);
});

test("host ModelPort：follow 使用 agentDefaultModel 当前选择；固定模式用配置；返回文本 + usage", async () => {
  const { ctx, calls } = fakeCtx();
  const port = createHostModelPort({ ctx, readConfig: () => ({ model: { mode: "follow" } }) });
  assert.equal(typeof port.invoke, "function");
  const out = await port.invoke({ system: "sys", prompt: "请总结", maxTokens: 50 });
  assert.equal(out.text, "hello world");
  assert.deepEqual(out.usage, { inputTokens: 3, outputTokens: 2, totalTokens: 5 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].provider, "dsh-provider");
  assert.equal(calls[0].model, "dsh-model");
  assert.equal(calls[0].system, "sys");
  assert.equal(calls[0].maxTokens, 50);
  assert.deepEqual(calls[0].messages, [{ role: "user", content: [{ type: "text", text: "请总结" }] }]);

  const fixed = createHostModelPort({
    ctx,
    readConfig: () => ({ model: { mode: "fixed", provider: "cheap", model: "small", maxTokens: 256, temperature: 0.2 } }),
  });
  const out2 = await fixed.invoke({ messages: [{ role: "user", content: "hi" }] });
  assert.equal(out2.text, "hello world");
  assert.equal(calls[1].provider, "cheap");
  assert.equal(calls[1].model, "small");
  assert.equal(calls[1].maxTokens, 256);
  assert.equal(calls[1].temperature, 0.2);
});

test("host ModelPort：压缩 / 记忆两个角色各用各的模型；旧平铺配置兼容", async () => {
  const { ctx, calls } = fakeCtx();
  const readConfig = () => ({
    model: {
      compression: { mode: "fixed", provider: "cheap", model: "small", maxTokens: 100, temperature: 0 },
      memory: { mode: "fixed", provider: "strong", model: "large", maxTokens: 200, temperature: 0.2 },
    },
  });
  const ports = createHostModelPorts({ ctx, readConfig });
  await ports.compression.invoke({ prompt: "compress" });
  await ports.memory.invoke({ prompt: "remember" });
  assert.deepEqual([calls[0].provider, calls[0].model, calls[0].maxTokens], ["cheap", "small", 100]);
  assert.deepEqual([calls[1].provider, calls[1].model, calls[1].maxTokens, calls[1].temperature], ["strong", "large", 200, 0.2]);
});

test("host ModelPort：错误 finish / 缺少 llm / 缺少模型选择都给出清晰错误", async () => {
  const { ctx } = fakeCtx({ chunks: [{ type: "finish", reason: { kind: "error", failure: { message: "boom" } } }] });
  const port = createHostModelPort({ ctx, readConfig: () => ({ model: { mode: "follow" } }) });
  await assert.rejects(() => port.invoke({ prompt: "x" }), /模型调用失败：boom/);

  const noLlm = createHostModelPort({ ctx: { get: () => null }, readConfig: () => ({ model: { mode: "fixed", provider: "p", model: "m" } }) });
  await assert.rejects(() => noLlm.invoke({ prompt: "x" }), /没有 llm 服务/);

  const noSelection = createHostModelPort({
    ctx: { get(key) { return key === "llm" ? { stream() {} } : null; } },
    readConfig: () => ({ model: { mode: "follow", provider: "", model: "" } }),
  });
  await assert.rejects(() => noSelection.invoke({ prompt: "x" }), /模型未配置/);
});
