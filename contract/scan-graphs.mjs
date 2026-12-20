/**
 * contract/scan-graphs.mjs —— 棋谱目录扫描。门禁与对账探针共用一份，避免两处数字不一致。
 *
 * 只读；任何单图坏掉都不许中断整轮（`parseErrors` 计数后继续），因为"一局坏图"是常态，
 * 而"整轮因为一局坏图没跑"会让门禁失去意义。
 */
import fs from "node:fs";
import path from "node:path";

import { danglingStats } from "./classify.mjs";
import { validateGraph } from "./validate.mjs";

/**
 * @param {string} root 棋谱根（含 `sessions/<sid>/graph.json`）
 * @param {{now?: number, violationsPerGraph?: number, validate?: boolean}} [opts]
 * @returns {{
 *   root: string, rootMissing: boolean, sessions: number, nodes: number, edges: number,
 *   kinds: Record<string, number>, parseErrors: number, unknownVersions: number,
 *   violations: {code:string, path:string, message:string}[]
 * }}
 */
export function scanGraphRoot(root, { now = Date.now(), violationsPerGraph = 3, validate = true } = {}) {
  const kinds = { none: 0, residue: 0, candidate: 0, "live-unsettled": 0, "from-broken": 0 };
  /** @type {{code:string, path:string, message:string}[]} */
  const violations = [];
  const sessionsDir = path.join(root, "sessions");
  const out = { root, rootMissing: !fs.existsSync(sessionsDir), sessions: 0, nodes: 0, edges: 0, kinds, parseErrors: 0, unknownVersions: 0, violations };

  if (out.rootMissing) {
    violations.push({ code: "wiring/root-missing", path: sessionsDir, message: "sessions dir not found under graph root" });
    return out;
  }

  for (const sid of fs.readdirSync(sessionsDir)) {
    const file = path.join(sessionsDir, sid, "graph.json");
    if (!fs.existsSync(file)) continue;
    out.sessions += 1;

    let graph;
    try {
      graph = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (error) {
      out.parseErrors += 1;
      violations.push({ code: "wiring/parse", path: `${sid}/graph.json`, message: String(error?.message ?? error) });
      continue;
    }
    if (graph?.version !== 1) out.unknownVersions += 1;
    out.nodes += Object.keys(graph?.nodes ?? {}).length;
    out.edges += Object.keys(graph?.edges ?? {}).length;

    const stats = danglingStats(graph, { now });
    for (const key of Object.keys(kinds)) kinds[key] += stats[key] ?? 0;

    if (validate) {
      for (const error of validateGraph(graph).errors.slice(0, violationsPerGraph)) {
        violations.push({ code: error.code, path: `${sid}/${error.path}`, message: error.message });
      }
    }
  }
  return out;
}