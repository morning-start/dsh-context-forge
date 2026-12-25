#!/usr/bin/env node
/**
 * scripts/memory.mjs —— B1：记忆管理 CLI（与 host 工具 `memory_search` / `memory_mark` 共用同一实现）。
 *
 *   node scripts/memory.mjs search [--query <text>] [--limit 20] [--state <state>] [--kind <kind>]
 *                                  (--scope <w:...> | --cwd <dir>) [--home <DSH_HOME>] [--json]
 *   node scripts/memory.mjs mark --id <claim id> --state <state> [--reason <text>]
 *                                  (--scope <w:...> | --cwd <dir>) [--home <DSH_HOME>] [--json]
 *   node scripts/memory.mjs pin --id <claim id> [--pinned true|false]
 *                                  (--scope <w:...> | --cwd <dir>) [--home <DSH_HOME>] [--json]
 *   node scripts/memory.mjs supersede --id <old id> --by <new id> [--reason <text>] ...
 *   node scripts/memory.mjs invalidate --id <claim id> [--reason <text>] ...
 *   node scripts/memory.mjs adjudicate --winner <id> --claims <id,id,...> [--losers <id,...>]
 *                                  [--winner-state observed] [--loser-state invalidated] [--reason <text>] ...
 *
 * scope 必须显式给（或由 --cwd 推 `w:<规范化 cwd>`）—— CLI 没有会话，绝不无 scope 扫描。
 * 只改 state（不物理删除）；写走 claim-store + 写锁（manifest/verify 通过才 ok）。退出码：0 ok / 1 失败。
 */
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

import { workspaceScopeKey } from "@morning-start/dsh-context-forge-sdk/contract/scope.mjs";
import { searchClaims, markClaimState, setClaimPinned, supersedeClaim, invalidateClaim, adjudicateClaims } from "../plugin/memory-tools.mjs";

function makeValue(argv) {
  return (name) => {
    const at = argv.indexOf(name);
    return at >= 0 ? argv[at + 1] : undefined;
  };
}

function scopeFrom(argv, value) {
  const raw = value("--scope");
  if (typeof raw === "string" && raw !== "") return raw;
  const cwd = value("--cwd");
  if (typeof cwd === "string" && cwd !== "") return workspaceScopeKey(cwd);
  return null;
}

/**
 * @param {{argv:string[], home:string}} input
 * @returns {Promise<{code:number, out:any}>}
 */
export async function runMemoryCli({ argv, home }) {
  const [command, ...rest] = argv;
  const value = makeValue(rest);
  const scopeKey = scopeFrom(rest, value);
  if (command === "search") {
    if (!scopeKey) return { code: 1, out: { ok: false, error: { code: "memory/no-scope", message: "需要 --scope <w:...> 或 --cwd <dir>" } } };
    const out = searchClaims({
      home,
      scopeKey,
      query: value("--query") ?? "",
      limit: Number(value("--limit")) || undefined,
      state: value("--state") ?? null,
      kind: value("--kind") ?? null,
    });
    return { code: out.ok ? 0 : 1, out };
  }
  if (command === "mark") {
    if (!scopeKey) return { code: 1, out: { ok: false, error: { code: "memory/no-scope", message: "需要 --scope <w:...> 或 --cwd <dir>" } } };
    const out = await markClaimState({
      home,
      scopeKey,
      id: value("--id"),
      state: value("--state"),
      reason: value("--reason") ?? null,
      now: Date.now(),
    });
    return { code: out.ok ? 0 : 1, out };
  }
  if (command === "pin") {
    if (!scopeKey) return { code: 1, out: { ok: false, error: { code: "memory/no-scope", message: "需要 --scope <w:...> 或 --cwd <dir>" } } };
    const pinnedRaw = value("--pinned");
    const pinned = pinnedRaw === undefined ? true : !/^(false|0|no)$/i.test(String(pinnedRaw));
    const out = await setClaimPinned({
      home,
      scopeKey,
      id: value("--id"),
      pinned,
      now: Date.now(),
    });
    return { code: out.ok ? 0 : 1, out };
  }
  if (command === "supersede") {
    if (!scopeKey) return { code: 1, out: { ok: false, error: { code: "memory/no-scope", message: "需要 --scope <w:...> 或 --cwd <dir>" } } };
    const out = await supersedeClaim({
      home,
      scopeKey,
      id: value("--id"),
      by: value("--by"),
      reason: value("--reason") ?? null,
      now: Date.now(),
    });
    return { code: out.ok ? 0 : 1, out };
  }
  if (command === "invalidate") {
    if (!scopeKey) return { code: 1, out: { ok: false, error: { code: "memory/no-scope", message: "需要 --scope <w:...> 或 --cwd <dir>" } } };
    const out = await invalidateClaim({
      home,
      scopeKey,
      id: value("--id"),
      reason: value("--reason") ?? null,
      now: Date.now(),
    });
    return { code: out.ok ? 0 : 1, out };
  }
  if (command === "adjudicate") {
    if (!scopeKey) return { code: 1, out: { ok: false, error: { code: "memory/no-scope", message: "需要 --scope <w:...> 或 --cwd <dir>" } } };
    const claimIds = String(value("--claims") ?? "").split(",").map((x) => x.trim()).filter(Boolean);
    const loserIds = value("--losers") === undefined ? null : String(value("--losers")).split(",").map((x) => x.trim()).filter(Boolean);
    const out = await adjudicateClaims({
      home,
      scopeKey,
      claimIds,
      winnerId: value("--winner"),
      loserIds,
      winnerState: value("--winner-state") ?? null,
      loserState: value("--loser-state") ?? "invalidated",
      reason: value("--reason") ?? null,
      now: Date.now(),
    });
    return { code: out.ok ? 0 : 1, out };
  }
  return { code: 1, out: { ok: false, error: { code: "memory/unknown-command", message: `未知子命令：${String(command ?? "")}（只支持 search / mark / pin / supersede / invalidate / adjudicate）` } } };
}

/** @param {any} out @param {boolean} json */
export function renderMemoryCli(out, json = false) {
  if (json) return `${JSON.stringify(out, null, 2)}\n`;
  if (!out?.ok) {
    const err = out?.error ?? {};
    return `memory: 失败 — ${err.code ?? "unknown"}: ${err.message ?? ""}\n`;
  }
  if (Array.isArray(out.claims)) {
    const lines = [`memory search · scope=${out.scopeKey} · matched=${out.matched} · returned=${out.returned}（库共 ${out.total} 条）`];
    for (const c of out.claims) {
      const cite = c.cite ? ` — (${c.cite.episode} seq ${c.cite.seq})` : "";
      const recorded = c.recordedBy && typeof c.recordedBy.algorithm === "string" ? c.recordedBy.algorithm : "";
      lines.push(`- ${c.id} · [${c.kind}] ${c.state}${c.state === "observed" ? "" : "（不召回）"}${c.pinned ? " · 核心记忆(pinned)" : ""} · 记录算法：${recorded || "未标注"} · ${c.text}${cite}`);
    }
    if (out.claims.length === 0) lines.push("（没有命中：换关键词，或该 scope 下没有可见的记忆）");
    return `${lines.join("\n")}\n`;
  }
  if (out.by !== undefined) {
    return `memory supersede · ${out.id} → ${out.by} · ${out.previousState} → ${out.newState} · changed=${out.changed}${out.verifyOk === false ? " · VERIFY FAILED" : ""}\n`;
  }
  if (out.adjudicationId !== undefined) {
    return `memory adjudicate · ${out.adjudicationId} · winner=${out.winnerId}(${out.winnerState}) · losers=${out.loserIds.join(",")}(${out.loserState}) · changed=${out.changed}${out.verifyOk === false ? " · VERIFY FAILED" : ""}\n`;
  }
  if (out.pinned !== undefined && out.changed !== undefined) {
    return `memory pin · ${out.id} · pinned=${out.pinned} · changed=${out.changed}${out.verifyOk === false ? " · VERIFY FAILED" : ""}\n`;
  }
  if (out.newState !== undefined) {
    return `memory mark · ${out.id} · ${out.previousState} → ${out.newState} · changed=${out.changed}${out.verifyOk === false ? " · VERIFY FAILED" : ""}\n`;
  }
  return `${JSON.stringify(out)}\n`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const at = argv.indexOf("--home");
  const home = (at >= 0 ? argv[at + 1] : undefined) || process.env.DSH_HOME || path.join(os.homedir(), ".dsh");
  const { code, out } = await runMemoryCli({ argv, home });
  process.stdout.write(renderMemoryCli(out, argv.includes("--json")));
  process.exit(code);
}
