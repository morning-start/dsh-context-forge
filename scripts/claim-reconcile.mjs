#!/usr/bin/env node
/**
 * scripts/claim-reconcile.mjs —— claim 侧只读对账。
 *
 *   node scripts/claim-reconcile.mjs --claims <file.jsonl> [--root <graphRoot>] [--json]
 *
 * `claims.jsonl` 是本仓定义的**导出信封**（一行一个 claim），字段来自
 * `longmemory:docs/数据契约.md` 的 claim 形状。它不是长记忆仓的原生存储格式——
 * 真实 store 的适配属于跨仓批次 B3，本仓只保证"信封一落地就能被图证伪"。
 *
 * 退出码：0 = 全部 claim 通过；1 = 有失败（或文件读不到）。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { checkClaims } from "@morning-start/dsh-context-forge-core/contract/claims.mjs";

/**
 * @param {{claimsFile?: string, graphRoot?: string}} [opts]
 */
export function claimReconcile({ claimsFile, graphRoot } = {}) {
  // --root 就是棋谱根（含 sessions/）；不给则用 DSH_HOME/chess-context。
  const root = graphRoot
    ? path.resolve(graphRoot)
    : path.join(process.env.DSH_HOME || path.join(os.homedir(), ".dsh"), "chess-context");
  const file = claimsFile ? path.resolve(claimsFile) : null;
  if (!file) return { ok: false, error: "missing --claims <file.jsonl>", file: null, root };
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    return { ok: false, error: `读不到 ${file}：${error.message}`, file, root };
  }
  const report = checkClaims(text, { graphRoot: root });
  // 注意：report.ok 是"通过条数"，不能拿来当布尔；布尔叫 passed。
  return { passed: report.failures.length === 0, file, root, ...report };
}

/**
 * @param {any} result
 * @returns {string}
 */
export function renderClaimReport(result) {
  if (result.error) return `claim-reconcile · 失败：${result.error}\n`;
  const c = result.counts;
  const lines = [];
  lines.push(`claim-reconcile · file=${result.file}`);
  lines.push(`  root=${result.root}`);
  lines.push("");
  lines.push(`claims=${result.claims} · ok=${result.ok}`);
  lines.push(
    `  schema=${c.schema} episode-unresolved=${c["episode-unresolved"]} log-missing=${c["log-missing"] ?? 0} seq-unresolved=${c["seq-unresolved"]} quote-unresolved=${c["quote-unresolved"]} edge-unresolved=${c["edge-unresolved"] ?? 0} node-unresolved=${c["node-unresolved"] ?? 0} duplicate=${c.duplicate} json=${c.json}`,
  );
  if (result.episodes.length > 0) lines.push(`  episodes: ${result.episodes.join(", ")}`);
  if (result.failures.length > 0) {
    lines.push("");
    lines.push("失败明细");
    for (const f of result.failures.slice(0, 20)) {
      lines.push(`  L${f.line} ${f.code} ${f.path || "-"} — ${f.message}`);
    }
    if (result.failures.length > 20) lines.push(`  …共 ${result.failures.length} 条`);
  }
  lines.push("");
  lines.push(`result: ${result.passed ? "PASS" : "FAIL"}`);
  return `${lines.join("\n")}\n`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const value = (name) => {
    const at = args.indexOf(name);
    return at >= 0 ? args[at + 1] : undefined;
  };
  const result = claimReconcile({ claimsFile: value("--claims"), graphRoot: value("--root") });
  process.stdout.write(args.includes("--json") ? `${JSON.stringify(result, null, 2)}\n` : renderClaimReport(result));
  process.exit(result.passed ? 0 : 1);
}