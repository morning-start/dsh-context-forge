#!/usr/bin/env node
/**
 * scripts/context-forge-status.mjs —— A3：按会话的只读诊断（「为什么没压 / 没召回 / 没写入」）。
 *
 *   node scripts/context-forge-status.mjs --session <sid 前缀> [--home <DSH_HOME>] [--json]
 *   node scripts/context-forge-status.mjs [--home <DSH_HOME>] [--json]        # 不带 --session：列出有状态文件的会话
 *
 * 只读：读 `<home>/context-forge.json` 与 `<home>/context-forge/{auto,recall,memory-auto}/<sid>.json`。
 * 不读全局 `extract-last.json` / `recall-last.json`（last-writer-wins，不代表某会话）。
 * 退出码：0 = 读到会话（或成功列出）；1 = 找不到 / 前缀不唯一 / 参数错。
 */
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

import { REGISTRY } from "@morning-start/dsh-context-forge-sdk/index.mjs";
import { buildSessionStatus, formatSessionStatus, listSessionStates } from "../plugin/status.mjs";

/**
 * @param {{home:string, sessionPrefix?:string, registry?:any}} opts
 */
export function statusFromHome({ home, sessionPrefix = "", registry = REGISTRY } = {}) {
  if (!sessionPrefix) {
    const sessions = listSessionStates(home);
    return { ok: true, sessions, listing: true };
  }
  return buildSessionStatus({ home, sessionPrefix, registry });
}

/**
 * @param {any} out
 * @param {boolean} [json]
 */
export function renderStatus(out, json = false) {
  if (json) return `${JSON.stringify(out, null, 2)}\n`;
  if (out?.listing) {
    const lines = ["有状态文件的会话（`node scripts/context-forge-status.mjs --session <前缀>` 查看详情）："];
    if (out.sessions.length === 0) lines.push("  （没有：还没有任何会话触发过压缩/召回/写入的记录）");
    for (const s of out.sessions) {
      const kinds = Object.keys(s.kinds).join(" / ");
      lines.push(`  - ${s.sessionId}  [${kinds}]`);
    }
    return `${lines.join("\n")}\n`;
  }
  return `${formatSessionStatus(out)}\n`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const value = (n) => {
    const at = args.indexOf(n);
    return at >= 0 ? args[at + 1] : undefined;
  };
  const home = value("--home") || process.env.DSH_HOME || path.join(os.homedir(), ".dsh");
  const sessionPrefix = value("--session") ?? "";
  if (args.includes("--session") && !sessionPrefix) {
    process.stderr.write("--session 需要一个会话 id 或前缀\n");
    process.exit(1);
  }
  const out = statusFromHome({ home, sessionPrefix, registry: REGISTRY });
  process.stdout.write(renderStatus(out, args.includes("--json")));
  process.exit(out.ok ? 0 : 1);
}
