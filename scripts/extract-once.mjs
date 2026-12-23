#!/usr/bin/env node
/**
 * scripts/extract-once.mjs —— 「提取一次」：读一局会话事件 → 选中的 extraction provider → run → checkExtractionConformance。
 *
 *   node scripts/extract-once.mjs --session <sid 前缀> --scope <scopeKey> [--limit 12] [--home <DSH_HOME>]
 *                                 [--provider <id>] [--json]
 *
 * 只读：读会话日志；**不写 claim store**。会把最近一次结果写到
 *   <home>/compress-memory-container/extract-last.json（供设置页显示最近一次）。
 * 退出码：0 = 过检（ok:true）；1 = 被拒 / 找不到 / 没选 provider / run 抛错。
 */
import path from "node:path";
import { fileURLToPath } from "node:url";

import { REGISTRY } from "../algorithms/index.mjs";
import { extractOnce } from "../plugin/extract-once.mjs";

/** @param {string[]} argv */
function parseArgs(argv) {
  /** @type {Record<string, any>} */
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith("--")) continue;
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith("--")) {
      out[key] = next;
      i += 1;
    } else out[key] = true;
  }
  return out;
}

/** @param {any} res */
export function renderExtract(res) {
  const lines = [];
  lines.push(`extract:once · provider=${res.provider ?? "（无）"} · session=${res.sessionId ?? "（无）"} · episode=${res.episode ?? "（无）"}`);
  lines.push(`  scope=${res.scopeKey ?? "（无）"} · limit=${res.limit} · claims=${res.claims} · accepted=${res.accepted} · ${res.elapsedMs}ms`);
  if (res.error) lines.push(`  ✗ ${res.error}`);
  if (Array.isArray(res.errors) && res.errors.length > 0) {
    lines.push(`  校验不过（${res.errors.length} 条），前 5 条：`);
    for (const e of res.errors.slice(0, 5)) lines.push(`    - ${e.code} @ ${e.path || "—"}：${e.message}`);
  }
  if (!res.error && res.ok) lines.push(res.claims === 0 ? "  ✓ 过检（0 条：这局里没有可抽的约束）" : `  ✓ 过检（${res.accepted} 条 claim）`);
  if (!res.error && !res.ok) lines.push(`  ✗ 未通过校验：accepted=0（这 ${res.claims} 条不会写库）`);
  return lines.join("\n");
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = parseArgs(process.argv.slice(2));
  const res = await extractOnce({
    home: args.home,
    sessionPrefix: args.session ?? "",
    scope: args.scope,
    limit: args.limit !== undefined ? Number(args.limit) : 12,
    providerId: args.provider ?? null,
    registry: REGISTRY,
    saveLast: true,
  });
  if (args.json) process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
  else process.stdout.write(`${renderExtract(res)}\n`);
  process.exit(res.ok ? 0 : 1);
}
