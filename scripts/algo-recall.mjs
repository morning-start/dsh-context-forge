#!/usr/bin/env node
/**
 * scripts/algo-recall.mjs —— 用内置记忆算法（lexical-claim-recall）从一个记忆库里召回 claim 卡。
 *
 *   node scripts/algo-recall.mjs --store <记忆库根> --query "<问题/关键词>" [--scope <w:...>] [--budget 300] [--limit 5] [--json]
 *
 * 只读：只读 `<store>/claims/*.json`。不给 --store 用 DSH_HOME/memory-context（通常不存在 → 明确报缺）。
 * 退出码：0 = 输出通过结构校验；1 = 库不可读 / 校验失败。
 */
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

import { recall, name as ALGO_NAME, version as ALGO_VERSION } from "@morning-start/dsh-context-forge-core/algorithms/memory-lexical.mjs";
import { validateRecall } from "@morning-start/dsh-context-forge-core/contract/validate.mjs";
import { claimsFromStore } from "./claims-from-store.mjs";

/**
 * @param {{store?: string, query: string, scopeKey?: string|null, budgetTokens?: number, limit?: number}} opts
 */
export function recallFromStore({ store, query = "", scopeKey = null, budgetTokens = 300, limit = 5 } = {}) {
  const storeRoot = store || path.join(process.env.DSH_HOME || path.join(os.homedir(), ".dsh"), "memory-context");
  const loaded = claimsFromStore(storeRoot);
  if (!loaded.ok) return { ok: false, error: loaded.error, store: storeRoot };
  const result = recall({ claims: loaded.claimsOut, query, scopeKey, budgetTokens, limit });
  const check = validateRecall(result);
  return { ok: check.ok, result, errors: check.errors, store: storeRoot, totalClaims: loaded.claims };
}

/** @param {any} out */
export function renderRecall(out) {
  if (!out.ok && !out.result) return `algo:recall · 失败：${out.error}\n`;
  const r = out.result;
  const lines = [];
  lines.push(`algo:recall · ${ALGO_NAME} v${ALGO_VERSION} · scope=${r.scopeKey ?? "(不过滤)"}`);
  lines.push(`  query=${JSON.stringify(r.query)}`);
  lines.push(`  totalClaims=${r.totalClaims} · matched=${r.matched} · hits=${r.hits.length} · estimate=${r.tokensEstimate}/${r.budgetTokens} tokens · dropped=${r.dropped.count}`);
  lines.push("");
  for (const hit of r.hits) lines.push(`${hit.rank}. [${hit.kind}] ${hit.text} — (${hit.cite.episode} seq ${hit.cite.seq}) score=${hit.score}`);
  if (r.hits.length === 0) lines.push("（没有命中：词面没有重叠，或全部被作用域/状态/预算挡掉）");
  if (out.errors?.length) {
    lines.push("");
    for (const e of out.errors.slice(0, 10)) lines.push(`  ${e.code} ${e.path} — ${e.message}`);
  }
  lines.push("");
  lines.push(`result: ${out.ok ? "PASS" : "FAIL"}`);
  return `${lines.join("\n")}\n`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const value = (n) => {
    const at = args.indexOf(n);
    return at >= 0 ? args[at + 1] : undefined;
  };
  const out = recallFromStore({
    store: value("--store"),
    query: value("--query") ?? "",
    scopeKey: value("--scope") ?? null,
    budgetTokens: Number(value("--budget")) || 300,
    limit: Number(value("--limit")) || 5,
  });
  process.stdout.write(args.includes("--json") ? `${JSON.stringify(out, null, 2)}\n` : renderRecall(out));
  process.exit(out.ok ? 0 : 1);
}