import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import * as example from "../examples/acme-context-algos/index.mjs";
import { runProviderConformance, conformanceFromModule } from "../scripts/conformance.mjs";
import { createProviderService, CONTEXT_FORGE_SERVICE } from "@morning-start/dsh-context-forge-sdk/index.mjs";
import { BUILTIN } from "../algorithms/index.mjs";
import { createRegistry } from "@morning-start/dsh-context-forge-sdk/contract/registry.mjs";
import { checkMemoryConformance } from "@morning-start/dsh-context-forge-sdk/contract/conformance.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");
const tmpDir = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

test("C2：示例插件（只依赖 SDK）—— defineAlgorithmPlugin 导出 name/apply/providers；三类描述符过一致性", async () => {
  assert.equal(example.name, "acme-context-algos");
  assert.equal(typeof example.apply, "function");
  assert.equal(example.providers.compression.length, 1);
  assert.equal(example.providers.memory.length, 1);
  assert.equal(example.providers.extraction.length, 1);
  const out = await runProviderConformance({ providers: example.providers });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.deepEqual(out.results.map((r) => `${r.kind}:${r.id}`), ["compression:acme-first-verbatim", "memory:acme-lexical-recall", "extraction:acme-constraint-extractive"]);

  const mod = await conformanceFromModule(path.join(repoRoot, "examples", "acme-context-algos", "index.mjs"));
  assert.equal(mod.ok, true);
  assert.equal(mod.results.length, 3);
});

test("C2：对象形态示例插件（createSession）—— 一致性 / CLI 都验过压缩与记忆两种对象会话", async () => {
  const objectExample = await import("../examples/object-session-algos/index.mjs");
  assert.equal(objectExample.name, "acme-object-session-algos");
  assert.equal(objectExample.providers.compression.length, 1);
  assert.equal(objectExample.providers.memory.length, 1);
  const out = await runProviderConformance({ providers: objectExample.providers });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.deepEqual(out.results.map((r) => `${r.kind}:${r.id}`), ["compression:acme-object-compression", "memory:acme-object-recall"]);
  const mod = await conformanceFromModule(path.join(repoRoot, "examples", "object-session-algos", "index.mjs"));
  assert.equal(mod.ok, true, JSON.stringify(mod));
  assert.equal(mod.results.length, 2);
});

test("C2：示例插件注册进宿主同一 registry → 目录出现、可选中、resolve 到示例实现", () => {
  const registry = createRegistry(BUILTIN);
  const svc = createProviderService({ registry });
  const cleanups = [];
  const ctx = {
    get: (name) => (name === CONTEXT_FORGE_SERVICE ? svc : undefined),
    effect(fn) { const off = fn(); if (typeof off === "function") cleanups.push(off); return off; },
  };
  example.apply(ctx);
  assert.ok(registry.ids("compression").includes("acme-first-verbatim"));
  assert.ok(registry.ids("memory").includes("acme-lexical-recall"));
  assert.ok(registry.ids("extraction").includes("acme-constraint-extractive"));
  const sel = { compression: "acme-first-verbatim", memory: "acme-lexical-recall", extraction: "acme-constraint-extractive" };
  for (const [kind, id] of Object.entries(sel)) assert.equal(registry.select(kind, id).id, id);
  for (const off of cleanups.reverse()) off();
  assert.equal(registry.ids("compression").includes("acme-first-verbatim"), false);
});

test("C2：memory 一致性 v1.9 —— async provider 被 await；deterministic:false 只跑一次；默认 deterministic 连跑两次", async () => {
  const claims = [{ id: "c1", kind: "rule", scopeKey: "w:e:/a", state: "observed", text: "提交前必须跑测试", support: [{ episode: "ep-aaaaaaaa", seq: 1, quote: "提交前必须跑测试" }] }];
  const sample = { claims, query: "测试", scopeKey: "w:e:/a", budgetTokens: 300, limit: 5 };
  const reply = (s) => ({ algorithm: "a", query: s.query, hits: [{ claimId: "c1", kind: "rule", score: 1, text: "提交前必须跑测试", cite: c1.support[0] }], budgetTokens: 300, tokensEstimate: 5, dropped: { count: 0 } });
  const c1 = claims[0];
  let calls = 0;
  const asyncProvider = { id: "async-mem", version: 1, title: "异步记忆", deterministic: false, usesModel: true, run: async (s) => { calls += 1; return { algorithm: "a", query: s.query, hits: [{ claimId: "c1", kind: "rule", score: 1, text: "提交前必须跑测试", cite: c1.support[0] }], budgetTokens: 300, tokensEstimate: 5, dropped: { count: 0 } }; } };
  const r = await checkMemoryConformance(asyncProvider, sample);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(calls, 1, "deterministic:false 只跑一次（旧版会因 Promise 不是 recall 而失败）");

  calls = 0;
  const syncProvider = { ...asyncProvider, deterministic: true, usesModel: false, run: (s) => { calls += 1; return reply(s); } };
  const r2 = await checkMemoryConformance(syncProvider, sample);
  assert.equal(r2.ok, true, JSON.stringify(r2));
  assert.equal(calls, 2, "deterministic 默认连跑两次");

  let tick = 0;
  const flaky = { ...syncProvider, run: (s) => ({ ...reply(s), tokensEstimate: 5 + (tick += 1) }) };
  const r3 = await checkMemoryConformance(flaky, sample);
  assert.ok(r3.errors.some((e) => e.code === "conformance/nondeterministic"));
});

test("C2：conformance CLI —— 示例 exit 0（--json 可机读）；缺 providers 的模块 exit 1 且报原因", () => {
  const exe = path.join(repoRoot, "scripts", "conformance.mjs");
  const ok = spawnSync(process.execPath, [exe, path.join(repoRoot, "examples", "acme-context-algos", "index.mjs"), "--json"], { encoding: "utf8" });
  assert.equal(ok.status, 0, ok.stderr + ok.stdout);
  const parsed = JSON.parse(ok.stdout);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.results.length, 3);

  const dir = tmpDir("forge-conf-");
  const bad = path.join(dir, "no-providers.mjs");
  fs.writeFileSync(bad, "export const nothing = 1;\n");
  const fail = spawnSync(process.execPath, [exe, bad], { encoding: "utf8" });
  assert.equal(fail.status, 1);
  assert.match(fail.stdout, /providers|无法加载|FAIL/);
  fs.rmSync(dir, { recursive: true, force: true });
});
