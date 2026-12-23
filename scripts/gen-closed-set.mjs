#!/usr/bin/env node
/**
 * scripts/gen-closed-set.mjs —— 从 `contract/names.mjs` 生成 `contract/closed-set.json`，或检查漂移。
 *
 *   node scripts/gen-closed-set.mjs            打印将生成的 JSON
 *   node scripts/gen-closed-set.mjs --write    写文件
 *   node scripts/gen-closed-set.mjs --check     与文件比对，漂移则 exit 1
 *
 * 为什么单独一个脚本而不是塞进 wiring：生成器必须能"只生成、不检查"，
 * 否则第一次生成时还没有文件可比，门禁永远红。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { closedSet } from "@morning-start/dsh-context-forge-core/contract/names.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");
const target = path.join(repoRoot, "packages", "core", "contract", "closed-set.json");

const json = `${JSON.stringify(closedSet(), null, 2)}\n`;
const mode = process.argv[2] ?? "";

if (mode === "--write") {
  fs.writeFileSync(target, json, "utf8");
  process.stdout.write(`wrote ${path.relative(repoRoot, target)}\n`);
  process.exit(0);
}

if (mode === "--check") {
  if (!fs.existsSync(target)) {
    process.stderr.write(`missing ${path.relative(repoRoot, target)}; run: npm run names:write\n`);
    process.exit(1);
  }
  const onDisk = fs.readFileSync(target, "utf8");
  let parsed;
  try {
    parsed = JSON.parse(onDisk);
  } catch (error) {
    process.stderr.write(`closed-set.json is not JSON: ${error.message}\n`);
    process.exit(1);
  }
  const want = closedSet();
  const drift = diff(parsed, want);
  if (drift.length > 0) {
    process.stderr.write(`closed-set drift (${drift.length}):\n`);
    for (const line of drift.slice(0, 20)) process.stderr.write(`  - ${line}\n`);
    process.stderr.write("run: npm run names:write\n");
    process.exit(1);
  }
  process.stdout.write("closed-set: ok\n");
  process.exit(0);
}

process.stdout.write(json);
process.exit(0);

/**
 * 浅层结构化比对，只报"哪条路径不同"，够定位就停。
 * @returns {string[]}
 */
function diff(a, b, prefix = "") {
  const out = [];
  if (a === b) return out;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== "object") {
    out.push(`${prefix || "<root>"}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`);
    return out;
  }
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) {
    out.push(...diff(a[key], b[key], prefix ? `${prefix}.${key}` : key));
  }
  return out;
}
