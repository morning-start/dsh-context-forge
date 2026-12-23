#!/usr/bin/env node
/**
 * scripts/algo-compress.mjs —— 用内置压缩算法（failure-first-extractive）压一局，并**当场证明**逐字不变式。
 *
 *   node scripts/algo-compress.mjs --session <sid 前缀> [--root <DSH_HOME>] [--budget 500] [--json]
 *
 * 只读：读该局棋谱 + 会话日志；不写任何文件（除 stdout）。
 * 退出码：0 = digest 合法且每一项都是原文逐字子串；1 = 找不到会话 / 不变式破了。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { compressSession, name as ALGO_NAME, version as ALGO_VERSION } from "@morning-start/dsh-context-forge-core/algorithms/compression-failure-first.mjs";
import { validateDigest, verifyDigest } from "@morning-start/dsh-context-forge-core/contract/validate.mjs";
import { findSessionLog, readSessionLog } from "@morning-start/dsh-context-forge-core/contract/session-log.mjs";

/**
 * @param {{dshHome?: string, sessionPrefix: string, budgetTokens?: number, now?: number}} opts
 */
export function compressForSession({ dshHome = process.env.DSH_HOME || path.join(os.homedir(), ".dsh"), sessionPrefix, budgetTokens = 500, now = Date.now() } = {}) {
  const home = path.resolve(dshHome);
  const graphRoot = path.join(home, "chess-context");
  const sessionsDir = path.join(graphRoot, "sessions");
  let dirs = [];
  try {
    dirs = fs.readdirSync(sessionsDir).filter((sid) => fs.existsSync(path.join(sessionsDir, sid, "graph.json")));
  } catch {
    return { ok: false, error: `找不到棋谱目录：${sessionsDir}` };
  }
  const want = String(sessionPrefix ?? "").replace(/^session-/, "");
  const hits = dirs.filter((sid) => sid.replace(/^session-/, "").startsWith(want) || sid.replace(/^session-/, "").includes(want));
  if (want === "" || hits.length === 0) return { ok: false, error: `没有匹配 "${sessionPrefix}" 的会话（共 ${dirs.length} 局）` };
  if (hits.length > 1) return { ok: false, error: `"${sessionPrefix}" 命中 ${hits.length} 局，请给更长前缀：${hits.slice(0, 5).join(", ")}` };

  const sid = hits[0];
  const graph = JSON.parse(fs.readFileSync(path.join(sessionsDir, sid, "graph.json"), "utf8"));
  const logFile = findSessionLog(graphRoot, sid);
  if (!logFile) return { ok: false, error: `找不到 ${sid} 的会话日志（session.v4.jsonl.zstd）` };
  const log = readSessionLog(logFile);
  if (!log) return { ok: false, error: `日志解不开：${logFile}` };

  const episode = `ep-${sid.replace(/^session-/, "").slice(0, 8)}`;
  const digest = compressSession({ events: log.events, graph, episode, budgetTokens, now });
  const structural = validateDigest(digest);
  const verbatim = verifyDigest(digest, { events: log.events });
  const ok = structural.ok && verbatim.ok;
  return { ok, digest, sid, episode, logFile, events: log.events.length, errors: [...structural.errors, ...verbatim.errors] };
}

/** @param {any} result */
export function renderCompress(result) {
  if (!result.ok && !result.digest) return `algo:compress · 失败：${result.error}\n`;
  const d = result.digest;
  const lines = [];
  lines.push(`algo:compress · ${ALGO_NAME} v${ALGO_VERSION} · ${d.episode}`);
  lines.push(`  budget=${d.budgetTokens} · estimate=${d.tokensEstimate} tokens · kept=${d.items.length}/${d.stats.failureCandidates + d.stats.userCandidates} (failures ${d.stats.failureCandidates} · users ${d.stats.userCandidates})`);
  lines.push(`  dropped: failures [${d.dropped.failures.join(", ")}] · users [${d.dropped.users.join(", ")}]`);
  lines.push("");
  for (const it of d.items) lines.push(`[seq ${it.seq} · ${it.role}] ${it.text}`);
  if (result.errors?.length) {
    lines.push("");
    lines.push("不变式失败：");
    for (const e of result.errors.slice(0, 10)) lines.push(`  ${e.code} ${e.path} — ${e.message}`);
  }
  lines.push("");
  lines.push(`result: ${result.ok ? "PASS" : "FAIL"} · 逐字不变式 ${result.ok ? "全部满足" : "破了"}`);
  return `${lines.join("\n")}\n`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const value = (n) => {
    const at = args.indexOf(n);
    return at >= 0 ? args[at + 1] : undefined;
  };
  const result = compressForSession({
    dshHome: value("--root"),
    sessionPrefix: value("--session"),
    budgetTokens: Number(value("--budget")) || 500,
  });
  process.stdout.write(args.includes("--json") ? `${JSON.stringify({ ok: result.ok, error: result.error, digest: result.digest, errors: result.errors }, null, 2)}\n` : renderCompress(result));
  process.exit(result.ok ? 0 : 1);
}