#!/usr/bin/env node
/**
 * scripts/claims-gate.mjs —— 写库前闸门 CLI：对「一批待写入的 claims」跑 claimsGate（= checkExtractionConformance）。
 *
 *   node scripts/claims-gate.mjs --claims <claims.json> --events <events.json> --episode <ep-…>
 *                                [--scope <scopeKey>] [--limit <n>] [--json]
 *
 * claims.json：claim 的数组；events.json：该 episode 的事件数组（{type,seq,data,…}）。
 * 只读两个文件；不写任何东西。退出码：0 = 过检；1 = 不过检 / 读不了。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { claimsGate } from "@morning-start/dsh-context-forge-core/contract/conformance.mjs";

function parseArgs(argv) {
  /** @type {Record<string, any>} */
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const k = a.slice(2);
    const v = argv[i + 1];
    if (v !== undefined && !v.startsWith("--")) {
      out[k] = v;
      i += 1;
    } else out[k] = true;
  }
  return out;
}

function readJsonFile(file) {
  try {
    return { ok: true, value: JSON.parse(fs.readFileSync(file, "utf8")) };
  } catch (error) {
    return { ok: false, error: String(error?.message ?? error) };
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = parseArgs(process.argv.slice(2));
  if (!args.claims || !args.events || !args.episode) {
    process.stderr.write("用法：node scripts/claims-gate.mjs --claims <claims.json> --events <events.json> --episode <ep-xxxx> [--scope <scopeKey>] [--limit n] [--json]\n");
    process.exit(1);
  }
  const claims = readJsonFile(args.claims);
  const events = readJsonFile(args.events);
  if (!claims.ok || !events.ok) {
    process.stderr.write(`claims:gate · 读文件失败：${claims.error ?? events.error}\n`);
    process.exit(1);
  }
  const sample = {
    events: events.value,
    episode: String(args.episode),
    ...(typeof args.scope === "string" && args.scope !== "" ? { scopeKey: args.scope } : {}),
    ...(args.limit !== undefined && Number.isFinite(Number(args.limit)) ? { limit: Number(args.limit) } : {}),
  };
  const result = await claimsGate(claims.value, sample);
  if (args.json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  else {
    const lines = [`claims:gate · checked=${result.checked} · ${result.ok ? "✓ 过检" : `✗ ${result.errors.length} 条不合规`}`];
    for (const e of result.errors.slice(0, 10)) lines.push(`  - ${e.code} @ ${e.path || "—"}：${e.message}`);
    process.stdout.write(`${lines.join("\n")}\n`);
  }
  process.exit(result.ok ? 0 : 1);
}
