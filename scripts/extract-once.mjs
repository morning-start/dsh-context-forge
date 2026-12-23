#!/usr/bin/env node
/**
 * scripts/extract-once.mjs —— 「提取一次」：读一局会话事件 → 选中的 extraction provider → run → checkExtractionConformance。
 *
 *   node scripts/extract-memory.mjs --session <sid 前缀> [--scope <scopeKey>] [--limit 12] [--home <DSH_HOME>]
 *                                    [--provider <id>] [--write] [--json]
 *
 * 手动触发一次记忆提取：读会话日志 → 选中的 extraction provider → run → checkExtractionConformance。
 *   · 默认**只读预览**（不写 claim store）；最近一次结果写 <home>/context-forge/extract-last.json。
 *   · `--write`：过检后再写进 longmemory 的 claim store（与自动触发同一条写路径）。
 *   · `--scope` 省略时从会话 header.cwd 推（w:<规范化 cwd>，与自动触发同规则）。
 * 退出码：0 = 过检（ok:true）；1 = 被拒 / 找不到 / 没选 provider / run 抛错 / 写库失败。
 */
import path from "node:path";
import { fileURLToPath } from "node:url";

import { REGISTRY } from "@morning-start/dsh-context-forge-core/index.mjs";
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
  if (res.written !== undefined) lines.push(`  写入 claim store：${res.written} 条`);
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
    write: Boolean(args.write),
  });
  if (args.json) process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
  else process.stdout.write(`${renderExtract(res)}\n`);
  process.exit(res.ok ? 0 : 1);
}
