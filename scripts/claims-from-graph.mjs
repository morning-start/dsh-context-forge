#!/usr/bin/env node
/**
 * scripts/claims-from-graph.mjs —— 把棋谱根里待搬运的悬空边导出成 `claims.jsonl`。
 *
 *   node scripts/claims-from-graph.mjs [--root <棋谱根>] [--out <file>] [--include-settled] [--json]
 *
 * 缺省：root = DSH_HOME/chess-context，out = 标准输出。
 * 只读棋谱；只写 --out 指定的文件（不给就只打印）。
 * 退出码：0 = 生成成功（含"0 条"）；1 = 根不存在或写失败。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { candidatesFromGraph } from "../contract/claim-candidates.mjs";

/**
 * @param {{graphRoot?: string, now?: number, includeSettled?: boolean}} [opts]
 * @returns {{ok:boolean, error?:string, root:string, sessions:number, candidates:number, claims:any[], skipped:any[], droppedDuplicates:number}}
 */
export function claimsFromGraph({ graphRoot, now = Date.now(), includeSettled = false } = {}) {
  const root = graphRoot
    ? path.resolve(graphRoot)
    : path.join(process.env.DSH_HOME || path.join(os.homedir(), ".dsh"), "chess-context");
  const sessionsDir = path.join(root, "sessions");
  if (!fs.existsSync(sessionsDir)) {
    return { ok: false, error: `sessions 目录不存在：${sessionsDir}`, root, sessions: 0, candidates: 0, claims: [], skipped: [], droppedDuplicates: 0 };
  }

  const claims = [];
  const skipped = [];
  let candidates = 0;
  let droppedDuplicates = 0;
  let sessions = 0;

  for (const sid of fs.readdirSync(sessionsDir).sort()) {
    const file = path.join(sessionsDir, sid, "graph.json");
    if (!fs.existsSync(file)) continue;
    let graph;
    try {
      graph = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      skipped.push({ edgeId: "-", reason: `unreadable-graph: ${sid}` });
      continue;
    }
    sessions += 1;
    const result = candidatesFromGraph(graph, { sessionId: graph.sessionId ?? sid, now, includeSettled });
    candidates += result.candidates;
    claims.push(...result.claims);
    skipped.push(...result.skipped.map((s) => ({ ...s, episode: `ep-${String(sid).replace(/^session-/, "").slice(0, 8)}` })));
    droppedDuplicates += result.droppedDuplicates;
  }

  claims.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { ok: true, root, sessions, candidates, claims, skipped, droppedDuplicates };
}

/** @param {any} result @returns {string} */
export function renderClaimsFromGraph(result) {
  if (!result.ok) return `claims:from-graph · 失败：${result.error}\n`;
  const lines = [];
  lines.push(`claims:from-graph · root=${result.root}`);
  lines.push(`  sessions=${result.sessions} · candidates=${result.candidates} · claims=${result.claims.length} · droppedDuplicates=${result.droppedDuplicates} · skipped=${result.skipped.length}`);
  if (result.skipped.length > 0) {
    for (const s of result.skipped.slice(0, 10)) lines.push(`  skip ${s.episode ?? "-"} ${s.edgeId} — ${s.reason}`);
    if (result.skipped.length > 10) lines.push(`  …共 ${result.skipped.length} 条跳过`);
  }
  lines.push(`result: ${result.ok ? "PASS" : "FAIL"}`);
  return `${lines.join("\n")}\n`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const value = (name) => {
    const at = args.indexOf(name);
    return at >= 0 ? args[at + 1] : undefined;
  };
  const result = claimsFromGraph({
    graphRoot: value("--root"),
    includeSettled: args.includes("--include-settled"),
  });

  if (!result.ok) {
    process.stderr.write(renderClaimsFromGraph(result));
    process.exit(1);
  }

  const jsonl = result.claims.map((claim) => JSON.stringify(claim)).join("\n") + (result.claims.length > 0 ? "\n" : "");
  const out = value("--out");
  if (out) {
    try {
      fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
      fs.writeFileSync(path.resolve(out), jsonl, "utf8");
    } catch (error) {
      process.stderr.write(`写 ${out} 失败：${error.message}\n`);
      process.exit(1);
    }
  }

  if (args.includes("--json")) {
    process.stdout.write(`${JSON.stringify({ ...result, jsonl }, null, 2)}\n`);
  } else if (out) {
    process.stdout.write(renderClaimsFromGraph(result));
  } else {
    process.stdout.write(jsonl);
  }
  process.exit(0);
}