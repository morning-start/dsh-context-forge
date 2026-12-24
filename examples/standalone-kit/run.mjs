/**
 * examples/standalone-kit/run.mjs —— 不装 DSH、不装宿主、不读任何环境变量，普通 Node 直接跑 SDK 基础流程：
 *
 *   node examples/standalone-kit/run.mjs
 *
 * 它演示目标 B：开发者只 import SDK 的公开子路径（contract / flows / testing），注入一个 registry 与
 * 端口（clock/state/store），就能完成：一次自动压缩判定 → 一次手动压缩 → 一次召回 → 一次提取写库。
 * 没有 DSH、没有 Cordis、没有宿主进程。
 */
import { createRegistry } from "@morning-start/dsh-context-forge-sdk/contract/registry.mjs";
import { createContextForgeEngine } from "@morning-start/dsh-context-forge-sdk/flows";
import { createFakeHost, createFakeSession } from "@morning-start/dsh-context-forge-sdk/testing";
import { providers as acme } from "../acme-context-algos/index.mjs";

const SELECTION = {
  compression: "acme-first-verbatim",
  memory: "acme-lexical-recall",
  extraction: "acme-constraint-extractive",
};

const LONG = "第一轮目标：不要动 app/ 下的任务，也不要改 examples/ 的配置。".repeat(160);
const messages = [
  { role: "system", id: "sys", content: [{ type: "text", text: "sys prompt" }], source: { kind: "system-prompt" } },
  { role: "user", id: "u1", content: [{ type: "text", text: LONG }], source: { kind: "user" } },
  { role: "assistant", id: "a1", content: [{ type: "text", text: "收到，先看配置。".repeat(200) }], source: { kind: "model" } },
  { role: "user", id: "u2", content: [{ type: "text", text: "第二轮：再加一个接口。" }], source: { kind: "user" } },
  { role: "assistant", id: "a2", content: [{ type: "text", text: "好的。" }], source: { kind: "model" } },
  { role: "user", id: "u3", content: [{ type: "text", text: "第三轮：补测试。" }], source: { kind: "user" } },
  { role: "assistant", id: "a3", content: [{ type: "text", text: "在做。" }], source: { kind: "model" } },
];

const registry = createRegistry({ compression: acme.compression, memory: acme.memory, extraction: acme.extraction });
const claim = {
  id: "claim-standalone-1",
  kind: "rule",
  scopeKey: "w:e:/demo",
  state: "observed",
  text: "测试必须用 pnpm test",
  support: [{ episode: "ep-standalone", seq: 0, quote: "测试必须用 pnpm test" }],
};
const host = createFakeHost({ claims: [claim] });
const engine = createContextForgeEngine({ registry, config: { selection: SELECTION }, ports: host });
const { session } = createFakeSession({ id: "session-standalone-1", messages });

const steps = [];
const auto = await engine.beforeModelStep({
  sessionId: "session-standalone-1",
  session,
  events: session.snapshotEvents(),
  usage: { promptTokens: 8000, windowTokens: 20000 },
});
steps.push({ step: "beforeModelStep", ok: auto.ok && auto.ran, reason: auto.reason });

const recalled = await engine.recall({ sessionId: "session-standalone-1", query: "测试怎么跑", scopeKey: "w:e:/demo" });
steps.push({ step: "recall", ok: recalled.ok === true && recalled.hits.length === 1, hits: recalled.hits?.length ?? 0, skipped: recalled.skipped ?? null });

const extracted = await engine.extract({
  sessionId: "session-standalone-1",
  events: [{ type: "user/message", seq: 0, data: { role: "user", content: [{ type: "text", text: "必须使用 pnpm 跑测试。" }], source: { kind: "user" } } }],
  scopeKey: "w:e:/demo",
});
steps.push({ step: "extract", ok: extracted.ok === true && extracted.written === 1, claims: extracted.claims, written: extracted.written ?? 0, error: extracted.error ?? null });

const ok = steps.every((s) => s.ok);
console.log(JSON.stringify({ ok, dshLoaded: false, steps }, null, 2));
if (!ok) process.exitCode = 1;
