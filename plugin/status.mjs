/**
 * plugin/status.mjs —— A3：按会话的诊断（只读）。
 *
 * 解决：「我选了算法，为什么没压 / 没召回 / 没写入？」
 * 数据来源全部是**每会话**状态文件（`<home>/context-forge/{auto,recall,memory-auto}/<safe sid>.json`）与配置；
 * **不读** `extract-last.json` / `recall-last.json`（那是全局 last-writer-wins，不能代表某个会话）。
 * 不写任何文件；不进设置页（D-123：设置页只放设置）。CLI：`scripts/context-forge-status.mjs`。
 */
import fs from "node:fs";
import path from "node:path";

import { readAutoPolicy, readSelection } from "./auto-hook.mjs";
import { readMemoryPolicy } from "./memory-auto.mjs";
import { readRecallPolicy } from "./recall-inject.mjs";
import { readStateText } from "./paths.mjs";
import { safeSessionName } from "./session-meta.mjs";

const STATE_KINDS = ["auto", "recall", "memory-auto"];

function safeName(sessionId) {
  return String(sessionId ?? "unknown").replace(/[^0-9a-zA-Z._-]/g, "_").slice(0, 120) || "unknown";
}

function readJsonState(home, kind, fileStem) {
  const raw = readStateText(home, kind, `${fileStem}.json`);
  if (raw === null) return null;
  try {
    const obj = JSON.parse(raw);
    return obj && typeof obj === "object" && !Array.isArray(obj) ? obj : null;
  } catch {
    return null;
  }
}

function dirStems(home, kind) {
  const dir = path.join(home, "context-forge", kind);
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  return names.filter((n) => n.endsWith(".json")).map((n) => n.slice(0, -".json".length));
}

/** 列出有状态文件的会话（按 sid 排序）。 @param {string} home */
export function listSessionStates(home) {
  const bySid = new Map();
  for (const kind of STATE_KINDS) {
    for (const stem of dirStems(home, kind)) {
      if (!bySid.has(stem)) bySid.set(stem, { sessionId: stem, kinds: {} });
      bySid.get(stem).kinds[kind] = true;
    }
  }
  return [...bySid.values()].sort((a, b) => (a.sessionId < b.sessionId ? -1 : a.sessionId > b.sessionId ? 1 : 0));
}

/**
 * 按前缀找会话（忽略可选 `session-` 前缀的差异；state 文件名是 sanitize 后的）。
 * @param {string} home @param {string} prefix
 */
export function findSessionStates(home, prefix) {
  const all = listSessionStates(home);
  const wanted = String(prefix ?? "").trim();
  if (wanted === "") return { ok: false, reason: "no-prefix", candidates: all.map((s) => s.sessionId) };
  const strip = (s) => String(s).replace(/^session-/, "");
  const matches = all.filter((s) => s.sessionId === wanted || s.sessionId.startsWith(wanted) || strip(s.sessionId) === strip(wanted) || strip(s.sessionId).startsWith(strip(wanted)));
  if (matches.length === 1) return { ok: true, sessionId: matches[0].sessionId };
  if (matches.length === 0) return { ok: false, reason: "not-found", candidates: all.map((s) => s.sessionId) };
  return { ok: false, reason: "ambiguous", candidates: matches.map((s) => s.sessionId) };
}

/**
 * 按完整 sessionId 直接组报告（即使还没有任何状态文件，也返回 ok:true + 空的 last*；会话视图用）。
 * @param {{home:string, sessionId:string, registry:any}} input
 */
export function readSessionReportForId({ home, sessionId, registry }) {
  const sid = String(sessionId ?? "");
  const stem = safeSessionName(sid);
  const autoState = readJsonState(home, "auto", stem);
  const recallState = readJsonState(home, "recall", stem);
  const memoryState = readJsonState(home, "memory-auto", stem);
  return {
    ok: true,
    sessionId: sid,
    config: {
      selection: readSelection(home, registry),
      autoPolicy: readAutoPolicy(home),
      memoryAuto: readMemoryPolicy(home),
      recall: readRecallPolicy(home),
    },
    compression: {
      stateFileFound: autoState !== null,
      lastDecision: autoState?.lastDecision ?? null,
      lastOutcome: autoState?.lastOutcome ?? null,
      lastManualOutcome: autoState?.lastManualOutcome ?? null,
      counters: {
        autoRuns: Number.isFinite(autoState?.autoRuns) ? autoState.autoRuns : null,
        stepsSinceLast: Number.isFinite(autoState?.stepsSinceLast) ? autoState.stepsSinceLast : null,
        tokensGrownSinceLast: Number.isFinite(autoState?.tokensGrownSinceLast) ? autoState.tokensGrownSinceLast : null,
        consecutiveNoBenefit: Number.isFinite(autoState?.consecutiveNoBenefit) ? autoState.consecutiveNoBenefit : null,
        windowTokens: Number.isFinite(autoState?.windowTokens) ? autoState.windowTokens : null,
      },
    },
    recall: {
      stateFileFound: recallState !== null,
      injected: Array.isArray(recallState?.injected) ? recallState.injected.length : 0,
      last: recallState?.last ?? null,
    },
    extraction: {
      stateFileFound: memoryState !== null,
      lastDecision: memoryState?.lastDecision ?? null,
      lastResult: memoryState?.lastResult ?? null,
      sinceLast: memoryState?.sinceLast ?? null,
      lastSeq: memoryState?.lastSeq ?? null,
    },
  };
}

/**
 * 组一份「某会话为什么没生效」的报告（纯读；按前缀找唯一会话，要求有状态文件）。
 * @param {{home:string, sessionPrefix:string, registry:any}} input
 */
export function buildSessionStatus({ home, sessionPrefix, registry }) {
  const found = findSessionStates(home, sessionPrefix);
  if (!found.ok) {
    return { ok: false, reason: found.reason, candidates: found.candidates ?? [] };
  }
  return readSessionReportForId({ home, sessionId: found.sessionId, registry });
}

/** 给人看的多行文本。 @param {any} report */
export function formatSessionStatus(report) {
  if (!report || report.ok !== true) {
    const lines = [`status: 未找到唯一会话（${report?.reason ?? "unknown"}）`];
    if (Array.isArray(report?.candidates) && report.candidates.length > 0) {
      lines.push("有状态文件的会话：");
      for (const sid of report.candidates) lines.push(`  - ${sid}`);
    }
    return lines.join("\n");
  }
  const lines = [];
  lines.push(`会话：${report.sessionId}`);
  const c = report.config;
  lines.push(`选择：压缩 ${c.selection.compression} / 记忆 ${c.selection.memory} / 提取 ${c.selection.extraction ?? "（不提取）"}`);
  lines.push(`策略：自动压缩 ${c.autoPolicy.enabled ? "开" : "关"}（压力阀 ${Math.round(c.autoPolicy.defaultPressureThreshold * 100)}%，模型算法 ${c.autoPolicy.modelAlgorithmsAllowed ? "允许" : "不允许"}，超时 ${c.autoPolicy.timeoutMs}ms）；自动召回 ${c.recall.enabled ? "开" : "关"}（${c.recall.budgetTokens} tokens / ${c.recall.limit} 条）；自动写入记忆 ${c.memoryAuto.enabled ? "开" : "关"}（每 ${c.memoryAuto.afterTurns} 轮 / ${c.memoryAuto.afterSteps} 步 / ${c.memoryAuto.afterCompressions} 次压缩）`);
  lines.push("");
  lines.push("压缩：");
  lines.push(`  最近判定：${report.compression.lastDecision ? `${report.compression.lastDecision.reason} @ ${new Date(report.compression.lastDecision.at || 0).toISOString()}` : "（无记录）"}`);
  if (report.compression.lastDecision?.error) lines.push(`  错误：${report.compression.lastDecision.error}`);
  if (report.compression.lastOutcome) lines.push(`  上次执行：benefit=${report.compression.lastOutcome.benefit}${report.compression.lastOutcome.reason ? ` · reason=${report.compression.lastOutcome.reason}` : ""}`);
  if (report.compression.lastManualOutcome) lines.push(`  上次手动压缩：${report.compression.lastManualOutcome.ok ? "成功" : report.compression.lastManualOutcome.reason}`);
  lines.push("召回：");
  lines.push(`  上次召回：${report.recall.last ? `${report.recall.last.ok ? "命中 " + report.recall.last.hits : report.recall.last.skipped ?? report.recall.last.error ?? "未命中"}` : "（无记录）"} · 已注入 ${report.recall.injected} 条`);
  if (report.recall.last?.skipped) lines.push(`  skipped：${report.recall.last.skipped}${report.recall.last.error ? " · " + report.recall.last.error : ""}`);
  lines.push("提取/写入：");
  lines.push(`  最近判定：${report.extraction.lastDecision ? report.extraction.lastDecision.reason : "（无记录）"}`);
  if (report.extraction.lastResult) {
    const r = report.extraction.lastResult;
    lines.push(`  上次结果：ok=${r.ok} · claims=${r.claims} · accepted=${r.accepted} · written=${r.written}${r.error ? ` · error=${r.error}` : ""}`);
  }
  if (report.extraction.sinceLast) {
    const s = report.extraction.sinceLast;
    lines.push(`  计数：turns=${s.turns} / steps=${s.steps} / compressions=${s.compressions}`);
  }
  return lines.join("\n");
}

export default { buildSessionStatus, readSessionReportForId, formatSessionStatus, listSessionStates, findSessionStates };
