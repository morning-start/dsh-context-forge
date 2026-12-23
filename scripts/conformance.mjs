#!/usr/bin/env node
/**
 * scripts/conformance.mjs —— C2：第三方算法插件的**一致性验收 CLI**。
 *
 *   node scripts/conformance.mjs <模块路径> [--json]
 *   npm run conformance -- ./examples/acme-context-algos/index.mjs
 *
 * 模块需导出 `providers`（`defineAlgorithmPlugin(...)` 的返回值已带：`export const { name, apply, providers } = ...`）。
 * 对每个 kind 里的每个描述符跑同一套契约一致性：
 *   compression → checkCompressionConformance（extractive 两次一致 / generative 支持 async）
 *   memory      → checkMemoryConformance（v1.9 起 async；deterministic:false 只跑一次）
 *   extraction  → checkExtractionConformance（deterministic:false 支持）
 * 样本是内置的小合成样本（一条真人约束消息 + 一条 assistant + 一条 tool/result；3 条 claim）。
 * 这只证明「合契约」，不评价算法质量。退出码 0 = 全过（且至少一个 provider）/ 1 = 有不通过或读不了。
 */
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  checkCompressionConformance,
  checkMemoryConformance,
  checkExtractionConformance,
} from "@morning-start/dsh-context-forge-sdk/contract/conformance.mjs";

export const SAMPLE_SCOPE = "w:e:/acme/demo";
export const SAMPLE_EPISODE = "ep-acme001";

/** 三个 kind 各一份最小样本。 */
export function conformanceSamples() {
  const events = [
    {
      type: "user/message",
      seq: 1,
      data: {
        role: "user",
        content: [{ type: "text", text: "alpha 必须保留这条约束，并且提交前必须跑测试。" }],
        source: { kind: "user" },
      },
    },
    {
      type: "assistant/message",
      seq: 2,
      data: { message: { role: "assistant", content: [{ type: "text", text: "好的：先跑测试再看日志。" }] } },
    },
    {
      type: "tool/result",
      seq: 3,
      data: { message: { role: "tool", content: [{ type: "text", text: "ValidationError: expected value" }] } },
    },
  ];
  const claims = [
    { id: "x-acme00000000001", kind: "rule", scopeKey: SAMPLE_SCOPE, state: "observed", text: "alpha 约束：提交前必须跑测试。", support: [{ episode: SAMPLE_EPISODE, seq: 1, quote: "alpha 必须保留这条约束，并且提交前必须跑测试。" }] },
    { id: "x-acme00000000002", kind: "preference", scopeKey: "u:owner", state: "observed", text: "alpha 偏好：回复用中文。", support: [{ episode: SAMPLE_EPISODE, seq: 1, quote: "alpha 必须保留这条约束，并且提交前必须跑测试。" }] },
    { id: "x-acme00000000003", kind: "fact", scopeKey: "w:e:/other", state: "observed", text: "alpha 别的项目。", support: [{ episode: SAMPLE_EPISODE, seq: 1, quote: "alpha 必须保留这条约束，并且提交前必须跑测试。" }] },
    { id: "x-acme00000000004", kind: "rule", scopeKey: SAMPLE_SCOPE, state: "invalidated", text: "alpha 已失效。", support: [{ episode: SAMPLE_EPISODE, seq: 1, quote: "alpha 必须保留这条约束，并且提交前必须跑测试。" }] },
  ];
  return {
    compression: { events, graph: null, episode: SAMPLE_EPISODE, budgetTokens: 500 },
    memory: { claims, query: "alpha", scopeKey: SAMPLE_SCOPE, budgetTokens: 300, limit: 5 },
    extraction: { events, episode: SAMPLE_EPISODE, scopeKey: SAMPLE_SCOPE, limit: 12, now: 1_800_000_000_000 },
  };
}

/**
 * @param {{providers:any, samples?:any}} input
 */
export async function runProviderConformance({ providers, samples = conformanceSamples() } = {}) {
  const results = [];
  for (const kind of ["compression", "memory", "extraction"]) {
    const list = Array.isArray(providers?.[kind]) ? providers[kind] : [];
    for (const def of list) {
      let r;
      if (kind === "compression") r = await checkCompressionConformance(def, samples.compression);
      else if (kind === "memory") r = await checkMemoryConformance(def, samples.memory);
      else r = await checkExtractionConformance(def, samples.extraction);
      results.push({ kind, id: def?.id ?? null, version: def?.version ?? null, ok: r.ok, errors: r.errors });
    }
  }
  return { ok: results.length > 0 && results.every((r) => r.ok), results };
}

/** 从模块路径加载 providers 并跑一致性。 @param {string} modulePath */
export async function conformanceFromModule(modulePath) {
  const abs = path.resolve(String(modulePath ?? ""));
  let mod;
  try {
    mod = await import(pathToFileURL(abs).href);
  } catch (error) {
    throw new Error(`无法加载模块 ${abs}：${String(error?.message ?? error)}`);
  }
  const providers = mod?.providers ?? mod?.default?.providers ?? null;
  if (!providers || typeof providers !== "object") {
    throw new Error("模块没有导出 providers —— 请用 defineAlgorithmPlugin(...) 并 `export const { name, apply, providers } = ...`");
  }
  return { module: abs, ...(await runProviderConformance({ providers })) };
}

/** @param {any} out @param {boolean} json */
export function renderConformance(out, json = false) {
  if (json) return `${JSON.stringify(out, null, 2)}\n`;
  if (!out?.ok && out?.error) return `conformance: ${out.error}\n`;
  const lines = [`conformance · ${out.module ?? "(inline)"}`];
  for (const r of out.results ?? []) {
    lines.push(`  ${r.ok ? "✓" : "✗"} [${r.kind}] ${r.id} v${r.version}`);
    for (const e of (r.errors ?? []).slice(0, 8)) lines.push(`      ${e.code} ${e.path ?? ""} — ${e.message}`);
  }
  lines.push(`result: ${out.ok ? "PASS" : "FAIL"}（${(out.results ?? []).filter((r) => r.ok).length}/${(out.results ?? []).length}）`);
  return `${lines.join("\n")}\n`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const moduleArg = args.find((a) => !a.startsWith("--"));
  if (!moduleArg) {
    process.stderr.write("用法：node scripts/conformance.mjs <模块路径> [--json]\n");
    process.exit(1);
  }
  let out;
  try {
    out = await conformanceFromModule(moduleArg);
  } catch (error) {
    out = { ok: false, error: String(error?.message ?? error), results: [] };
  }
  process.stdout.write(renderConformance(out, args.includes("--json")));
  process.exit(out.ok ? 0 : 1);
}
