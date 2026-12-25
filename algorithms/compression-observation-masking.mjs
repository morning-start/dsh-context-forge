/**
 * algorithms/compression-observation-masking.mjs —— 观测掩码（Observation Masking，OM）。
 *
 * 来自 agent 上下文管理的经验结论：对工具观察（tool/result）来说，**只保留最近几条、旧的直接掩码**
 * 往往和昂贵的 LLM 摘要一样有效，而且零模型成本、零改写风险（JetBrains Research, "The Complexity Trap", 2025）。
 *
 * 与 TOC 的分工：
 *   · TOC 对**每个**长工具输出挑错误/退出码/摘要/头尾几行；
 *   · OM 只看**保留最近几条**工具输出，更早的整条掩码（不进入 items，记入 dropped / stats）；
 *     同时保留最初目标、最近真人消息与最近助手结论，避免整段中段被换掉后会话失去锚点。
 *
 * 纯确定性、抽取式：每条 item.text 都是该 seq 事件原文（normalizeText 后）的逐字子串。
 */
import { estimateTokens } from "@morning-start/dsh-context-forge-sdk/contract/tokens.mjs";
import { eventText, normalizeText } from "@morning-start/dsh-context-forge-sdk/contract/session-log.mjs";
import { linesForEvent } from "./compression-tool-output-compact.mjs";

export const name = "observation-masking";
export const version = 1;

export const SETTINGS = Object.freeze([
  Object.freeze({
    key: "keepRecentToolEvents", label: "最近几条工具输出原样保留", type: "number", integer: true, default: 2, min: 0, max: 20, step: 1, unit: "条",
    hint: "按 seq 最新的这么多条 tool/result 保留关键行；更早的工具输出整条掩码（不进入摘要，记入 dropped）。",
  }),
  Object.freeze({
    key: "maxQuoteChars", label: "每条保留行最长字数", type: "number", integer: true, default: 200, min: 20, max: 2000, step: 10, unit: "字符",
    hint: "每行最多保留多少字（截断仍是事件原文前缀）。",
  }),
  Object.freeze({
    key: "maxLinesPerRecentEvent", label: "每条保留工具输出最多几行", type: "number", integer: true, default: 3, min: 1, max: 10, step: 1, unit: "行",
    hint: "最近一条工具输出按「错误 → 退出码 → 摘要 → 头部 → 尾部」最多保留这么多行。",
  }),
  Object.freeze({
    key: "minEventChars", label: "只处理超过多长的工具输出", type: "number", integer: true, default: 80, min: 0, max: 10000, step: 20, unit: "字符",
    hint: "归一化后短于这个长度的工具输出不进入观测候选，也不计入掩码。",
  }),
]);

const HARD_RE = /(必须|务必|不要|不能|不许|禁止|只能|一定要|永远|绝不|千万|别改|别动|别删|别写|别用|never|must|do not|don't|shall not|always|only)/i;
const ERROR_LINE_RE = /(error|cannot|can't|could not|failed|failure|not found|no such|denied|refused|invalid|unexpected|traceback|timeout|timed out|already exists|missing|exception|错误|失败|异常)/i;

function pickCount(...candidates) {
  for (const c of candidates) if (Number.isInteger(c) && c >= 0) return c;
  return undefined;
}

function clipChars(text, max) {
  const chars = [...String(text ?? "")];
  return chars.length <= max ? String(text ?? "") : chars.slice(0, Math.max(1, max)).join("");
}

function isRealUser(ev) {
  return ev?.type === "user/message" && (ev?.data?.source?.kind ?? "user") === "user";
}

function coversOf(list) {
  const seqs = list.map((ev) => ev?.seq).filter((n) => Number.isInteger(n));
  return seqs.length > 0 ? { startSeq: Math.min(...seqs), endSeq: Math.max(...seqs) } : undefined;
}

function renderItems(items) {
  return items.map((it) => `[seq ${it.seq} · ${it.role}] ${it.text}`).join("\n");
}

function anchorLine(ev, quoteChars) {
  const lines = String(eventText(ev) ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const hit = lines.find((line) => ERROR_LINE_RE.test(line));
  const chosen = hit ?? normalizeText(eventText(ev));
  return clipChars(chosen, quoteChars).trim();
}

/**
 * @param {{events?:any[], episode?:string, budgetTokens?:number, settings?:any}} input
 */
export function compressObservationMasking({ events = [], episode = "", budgetTokens = 500, settings = null } = {}) {
  const list = Array.isArray(events) ? events.filter((ev) => ev && typeof ev === "object") : [];
  const configured = settings && typeof settings === "object" ? settings : {};
  const keepRecent = pickCount(configured.keepRecentToolEvents) ?? 2;
  const quoteChars = pickCount(configured.maxQuoteChars) ?? 200;
  const maxLines = pickCount(configured.maxLinesPerRecentEvent) ?? 3;
  const minEventChars = pickCount(configured.minEventChars) ?? 80;
  const covers = coversOf(list);

  const toolEvents = list
    .filter((ev) => ev?.type === "tool/result" && Number.isInteger(ev?.seq))
    .filter((ev) => normalizeText(eventText(ev)).length >= minEventChars)
    .sort((a, b) => a.seq - b.seq);
  const recent = keepRecent <= 0 ? [] : toolEvents.slice(-keepRecent);
  const recentSeq = new Set(recent.map((ev) => ev.seq));
  const masked = toolEvents.filter((ev) => !recentSeq.has(ev.seq));
  const maskedFailures = masked.filter((ev) => ERROR_LINE_RE.test(normalizeText(eventText(ev)))).map((ev) => ev.seq);

  // 非观察锚点：最初目标、最近真人消息、最近助手结论（避免整段中段被换掉后丢掉会话锚点）。
  const users = list.filter((ev) => isRealUser(ev) && Number.isInteger(ev?.seq)).sort((a, b) => a.seq - b.seq);
  const assistants = list.filter((ev) => ev?.type === "assistant/message" && Number.isInteger(ev?.seq)).sort((a, b) => a.seq - b.seq);
  /** @type {any[]} */
  const anchors = [];
  if (users.length > 0) {
    const text = anchorLine(users[0], quoteChars);
    if (text) anchors.push({ seq: users[0].seq, role: "goal", reason: "initial-goal", text, quoted: true });
  }
  if (users.length > 1) {
    const text = anchorLine(users[users.length - 1], quoteChars);
    if (text) anchors.push({ seq: users[users.length - 1].seq, role: "user", reason: "recent-user", text, quoted: true });
  }
  if (assistants.length > 0) {
    const ev = assistants[assistants.length - 1];
    const text = anchorLine(ev, quoteChars);
    if (text) anchors.push({ seq: ev.seq, role: "decision", reason: "recent-decision", text, quoted: true });
  }

  // 最近工具输出：按新→旧装，失败行优先；每条事件最多 maxLines 行。
  const toolItems = [];
  for (const ev of [...recent].sort((a, b) => b.seq - a.seq)) {
    const lines = linesForEvent(ev, { quoteChars, maxLines });
    for (const line of lines) toolItems.push({ ...line, quoted: true });
  }
  toolItems.sort((a, b) => (a.role === "failure" ? 0 : 1) - (b.role === "failure" ? 0 : 1) || b.seq - a.seq);

  const kept = [];
  const droppedFailures = [];
  const droppedUsers = [];
  const tryAdd = (item, droppedList) => {
    const next = [...kept, item];
    if (estimateTokens(renderItems(next)) <= budgetTokens) kept.push(item);
    else if (item.role === "failure") droppedList.push(item.seq);
    else if (item.role === "user") droppedList.push(item.seq);
    else droppedList.push(item.seq);
  };
  for (const item of anchors) tryAdd(item, item.role === "failure" ? droppedFailures : item.role === "user" ? droppedUsers : droppedFailures);
  for (const item of toolItems) tryAdd(item, droppedFailures);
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
      failures: [...new Set([...maskedFailures, ...droppedFailures])].sort((a, b) => a - b),
      users: [...new Set(droppedUsers)].sort((a, b) => a - b),
      count: maskedFailures.length + droppedFailures.length + droppedUsers.length,
    },
    stats: {
      toolCandidates: toolEvents.length,
      recentToolEvents: recent.length,
      maskedToolEvents: masked.length,
      kept: kept.length,
    },
    ...(covers ? { covers } : {}),
  };
}

export default { compressObservationMasking, name, version };
