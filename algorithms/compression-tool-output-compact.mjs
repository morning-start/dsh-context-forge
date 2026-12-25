/**
 * algorithms/compression-tool-output-compact.mjs —— 工具输出压缩（Tool Output Compact，TOC）。
 *
 * 长会话里最吃 token 的往往不是对话，而是整段整段的工具输出（构建日志、测试输出、JSON、PowerShell 报错）。
 * 这个算法只做一件事：给每个足够长的 `tool/result` 事件挑出少量**逐字**关键行：
 *   错误行（最高优先级）→ 退出码 → 摘要/计数行 → 头部 → 尾部。
 * 不调模型、不重写、不总结；每一项仍是事件原文（normalizeText 后）的逐字子串，能通过 verifyDigest。
 *
 * 为什么不是摘要：FFE/GFC 已经在「挑失败行」；TOC 补的是「非失败的长观察也要压，但只压成可回溯的几行」。
 * 想接模型概括可另配 structured-handoff；两个算法可以按会话选择。
 */
import { estimateTokens } from "@morning-start/dsh-context-forge-sdk/contract/tokens.mjs";
import { eventText, normalizeText } from "@morning-start/dsh-context-forge-sdk/contract/session-log.mjs";

export const name = "tool-output-compact";
export const version = 1;

export const SETTINGS = Object.freeze([
  Object.freeze({
    key: "maxQuoteChars", label: "每条保留行最长字数", type: "number", integer: true, default: 200, min: 20, max: 2000, step: 10, unit: "字符",
    hint: "每行最多保留多少字（截断仍是事件原文前缀，不加省略号）。",
  }),
  Object.freeze({
    key: "minEventChars", label: "只压缩超过多长的工具输出", type: "number", integer: true, default: 120, min: 0, max: 10000, step: 20, unit: "字符",
    hint: "归一化后短于这个长度的工具输出不进入候选，交给其他算法或原样保留。",
  }),
  Object.freeze({
    key: "maxLinesPerEvent", label: "每个工具输出最多保留几行", type: "number", integer: true, default: 4, min: 1, max: 10, step: 1, unit: "行",
    hint: "每个长输出按「错误 → 退出码 → 摘要 → 头部 → 尾部」的顺序最多挑这么多行。",
  }),
]);

const ERROR_LINE_RE = /(error|cannot|can't|could not|failed|failure|not found|no such|denied|refused|invalid|unexpected|traceback|timeout|timed out|already exists|missing|exception|错误|失败|异常)/i;
const BOILERPLATE_RE = /^\+?\s*(CategoryInfo|FullyQualifiedErrorId|~+)/;
const EXIT_RE = /\[?exit code\s*[:=]?\s*\d+\]?/i;
const SUMMARY_RE = /(\bpassed\b|\bfailed\b|\btests?\b|\bpassing\b|\bfailing\b|suites?|total|通过|失败|测试|错误数|warning)/i;

function pickCount(...candidates) {
  for (const c of candidates) if (Number.isInteger(c) && c >= 0) return c;
  return undefined;
}

function clipChars(text, max) {
  const chars = [...String(text ?? "")];
  return chars.length <= max ? String(text ?? "") : chars.slice(0, Math.max(1, max)).join("");
}

function coversOf(list) {
  const seqs = list.map((ev) => ev?.seq).filter((n) => Number.isInteger(n));
  return seqs.length > 0 ? { startSeq: Math.min(...seqs), endSeq: Math.max(...seqs) } : undefined;
}

function renderItems(items) {
  return items.map((it) => `[seq ${it.seq} · ${it.role}] ${it.text}`).join("\n");
}

/**
 * 从一个工具输出事件里挑关键行（每条都是 normalizeText 后的原文逐字子串）。
 * 也供 observation-masking 复用（保持两条压缩算法对「工具输出的关键行」口径一致）。
 * @param {any} ev
 * @param {{quoteChars:number, maxLines:number}} opts
 */
export function linesForEvent(ev, { quoteChars, maxLines }) {
  const raw = String(eventText(ev) ?? "");
  const rawLines = raw.split(/\r?\n/);
  const lines = rawLines
    .map((line) => normalizeText(line))
    .filter((line) => line !== "" && !BOILERPLATE_RE.test(line) && !/^\+?\s*~+$/.test(line));
  if (lines.length === 0) return [];
  const picked = [];
  const seen = new Set();
  const add = (line, reason, role = "decision") => {
    if (!line || picked.length >= maxLines) return;
    const text = clipChars(line, quoteChars).trim();
    if (!text || seen.has(text)) return;
    seen.add(text);
    picked.push({ seq: ev.seq, role, reason, text, quoted: true });
  };
  const errorLine = lines.find((line) => ERROR_LINE_RE.test(line));
  if (errorLine) add(errorLine, "tool-error", "failure");
  const exitLine = lines.find((line) => EXIT_RE.test(line));
  if (exitLine) add(exitLine, "tool-exit");
  const summaryLine = lines.find((line) => SUMMARY_RE.test(line) && line !== errorLine && line !== exitLine);
  if (summaryLine) add(summaryLine, "tool-summary");
  const head = lines[0];
  add(head, "tool-head");
  const tail = lines[lines.length - 1];
  add(tail, "tool-tail");
  return picked;
}

/**
 * @param {{events?:any[], episode?:string, budgetTokens?:number, settings?:any}} input
 */
export function compressToolOutput({ events = [], episode = "", budgetTokens = 500, settings = null } = {}) {
  const list = Array.isArray(events) ? events.filter((ev) => ev && typeof ev === "object") : [];
  const configured = settings && typeof settings === "object" ? settings : {};
  const quoteChars = pickCount(configured.maxQuoteChars) ?? 200;
  const minEventChars = pickCount(configured.minEventChars) ?? 120;
  const maxLines = pickCount(configured.maxLinesPerEvent) ?? 4;
  const covers = coversOf(list);

  const perEvent = [];
  for (const ev of list) {
    if (ev?.type !== "tool/result" || !Number.isInteger(ev?.seq)) continue;
    const normalized = normalizeText(eventText(ev));
    if (normalized.length === 0 || normalized.length < minEventChars) continue;
    const lines = linesForEvent(ev, { quoteChars, maxLines });
    if (lines.length > 0) perEvent.push({ seq: ev.seq, lines });
  }
  // 失败行整体优先（新的优先），其次是非失败行（新的优先）。
  const failures = [];
  const others = [];
  for (const entry of [...perEvent].sort((a, b) => b.seq - a.seq)) {
    for (const line of entry.lines) {
      (line.role === "failure" ? failures : others).push(line);
    }
  }

  const kept = [];
  const droppedFailures = [];
  const droppedOthers = [];
  const tryAdd = (item, dropped) => {
    const next = [...kept, item].sort((a, b) => a.seq - b.seq || String(a.reason).localeCompare(String(b.reason)));
    if (estimateTokens(renderItems(next)) <= budgetTokens) kept.push(item);
    else dropped.push(item.seq);
  };
  for (const item of failures) tryAdd(item, droppedFailures);
  for (const item of others) tryAdd(item, droppedOthers);
  kept.sort((a, b) => a.seq - b.seq || String(a.reason).localeCompare(String(b.reason)));

  const tokensEstimate = estimateTokens(renderItems(kept));
  return {
    algorithm: name,
    version,
    episode: String(episode ?? ""),
    budgetTokens,
    tokensEstimate,
    items: kept,
    dropped: {
      failures: [...new Set(droppedFailures)].sort((a, b) => a - b),
      users: [],
      count: droppedFailures.length + droppedOthers.length,
    },
    stats: {
      eventsScanned: list.filter((ev) => ev?.type === "tool/result").length,
      eventsKept: new Set(kept.map((it) => it.seq)).size,
      kept: kept.length,
      droppedNonFailure: droppedOthers.length,
    },
    ...(covers ? { covers } : {}),
  };
}

export default { compressToolOutput, name, version };
