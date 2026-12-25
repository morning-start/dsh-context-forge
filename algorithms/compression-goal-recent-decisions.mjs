/**
 * algorithms/compression-goal-recent-decisions.mjs —— 目标 + 最近决定抽取（GRD）。
 *
 * 适合「恢复现场」：保留最早一条真人目标，再保留最近几条 assistant/message 的原文前缀（role=decision）。
 * 不保留失败行（交给 FFE/GFC），也不调模型；每条都是事件原文的逐字前缀。
 */
import { estimateTokens } from "@morning-start/dsh-context-forge-sdk/contract/tokens.mjs";
import { eventText, normalizeText } from "@morning-start/dsh-context-forge-sdk/contract/session-log.mjs";

export const name = "goal-and-recent-decisions";
export const version = 1;

export const SETTINGS = Object.freeze([
  Object.freeze({
    key: "maxQuoteChars", label: "引文最长字数", type: "number", integer: true, default: 200, min: 20, max: 2000, step: 10, unit: "字符",
    hint: "每条保留项最多取事件原文的前多少字（逐字截取）。",
  }),
  Object.freeze({
    key: "recentAssistantMessages", label: "保留最近几条助手消息", type: "number", integer: true, default: 2, min: 0, max: 10, step: 1, unit: "条",
    hint: "最近几条 assistant/message 的原文前缀（新的优先装入预算）。",
  }),
]);

function pickCount(...candidates) {
  for (const c of candidates) if (Number.isInteger(c) && c >= 0) return c;
  return undefined;
}

function clipChars(text, max) {
  const chars = [...String(text ?? "")];
  return chars.length <= max ? String(text ?? "") : chars.slice(0, Math.max(1, max)).join("");
}

const isRealUser = (ev) => ev?.type === "user/message" && (ev?.data?.source?.kind ?? "user") === "user";
const isAssistant = (ev) => ev?.type === "assistant/message";

export function compressGoalRecentDecisions({ events = [], episode = "", budgetTokens = 500, maxQuoteChars = undefined, recentAssistantMessages = undefined, settings = null } = {}) {
  const list = Array.isArray(events) ? events : [];
  const configured = settings && typeof settings === "object" ? settings : {};
  const quoteChars = pickCount(maxQuoteChars, configured.maxQuoteChars) ?? 200;
  const assistantCount = pickCount(recentAssistantMessages, configured.recentAssistantMessages) ?? 2;
  const seqs = list.map((ev) => ev?.seq).filter((n) => Number.isInteger(n));
  const covers = seqs.length > 0 ? { startSeq: Math.min(...seqs), endSeq: Math.max(...seqs) } : undefined;
  const users = list.filter(isRealUser).filter((ev) => Number.isInteger(ev?.seq));
  const goalEvent = users[0] ?? null;
  const goal = goalEvent
    ? { seq: goalEvent.seq, role: "user", reason: "initial-goal", text: clipChars(normalizeText(eventText(goalEvent)), quoteChars) }
    : null;
  const decisions = (assistantCount <= 0 ? [] : list.filter(isAssistant).filter((ev) => Number.isInteger(ev?.seq)).slice(-assistantCount))
    .map((ev) => ({ seq: ev.seq, role: "decision", reason: "recent-assistant", text: clipChars(normalizeText(eventText(ev)), quoteChars) }))
    .filter((it) => it.text !== "");

  const render = (items) => items.map((it) => `[seq ${it.seq} · ${it.role}] ${it.text}`).join("\n");
  /** @type {any[]} */
  const kept = [];
  const droppedUsers = [];
  const droppedDecisions = [];
  const tryAdd = (item, droppedList) => {
    if (kept.some((it) => it.seq === item.seq)) return;
    const next = [...kept, item].sort((a, b) => a.seq - b.seq);
    if (estimateTokens(render(next)) <= budgetTokens) kept.push(item);
    else droppedList.push(item.seq);
  };
  if (goal) tryAdd(goal, droppedUsers);
  for (const item of [...decisions].reverse()) tryAdd(item, droppedDecisions);
  kept.sort((a, b) => a.seq - b.seq);
  droppedUsers.sort((a, b) => a - b);
  droppedDecisions.sort((a, b) => a - b);

  return {
    algorithm: name,
    version,
    episode: String(episode ?? ""),
    budgetTokens,
    tokensEstimate: estimateTokens(render(kept)),
    items: kept,
    dropped: { failures: [], users: droppedUsers, decisions: droppedDecisions, count: droppedUsers.length + droppedDecisions.length },
    stats: { goal: Boolean(goal), assistantCandidates: list.filter(isAssistant).length, kept: kept.length },
    ...(covers ? { covers } : {}),
  };
}

const GOAL_KEY = "goal";
const DECISIONS_KEY = "recentDecisions";

function loadValue(context, key) {
  try {
    return context?.state?.load?.(key) ?? null;
  } catch {
    return null;
  }
}

function saveValue(context, key, value) {
  try {
    context?.state?.save?.(key, value);
  } catch {
    /* 状态端口不可用：忽略持久化 */
  }
}

function createGoalRecentDecisionsSession(context = {}) {
  const quoteChars = pickCount(context?.settings?.maxQuoteChars) ?? 200;
  const maxDecisions = pickCount(context?.settings?.recentAssistantMessages) ?? 2;
  let goal = loadValue(context, GOAL_KEY);
  let decisions = Array.isArray(loadValue(context, DECISIONS_KEY)) ? loadValue(context, DECISIONS_KEY) : [];

  function rememberGoal(event) {
    if (goal || !isRealUser(event) || !Number.isInteger(event?.seq)) return;
    const text = clipChars(normalizeText(eventText(event)), quoteChars);
    if (!text) return;
    goal = { seq: event.seq, text };
    saveValue(context, GOAL_KEY, goal);
  }

  function rememberDecision(event) {
    if (!isAssistant(event) || !Number.isInteger(event?.seq) || maxDecisions <= 0) return;
    const text = clipChars(normalizeText(eventText(event)), quoteChars);
    if (!text) return;
    decisions = [...decisions.filter((it) => it.seq !== event.seq), { seq: event.seq, text }].slice(-maxDecisions);
    saveValue(context, DECISIONS_KEY, decisions);
  }

  return {
    observe(event) {
      rememberGoal(event);
      rememberDecision(event);
    },
    compress(input = {}) {
      const list = Array.isArray(input.events) ? input.events : [];
      if (!goal) rememberGoal(list.find((ev) => isRealUser(ev)));
      if (decisions.length === 0) {
        for (const ev of list.filter(isAssistant).slice(-maxDecisions)) rememberDecision(ev);
      }
      return compressGoalRecentDecisions(input);
    },
    reinject(input = {}) {
      const items = Array.isArray(input?.compression?.digest?.items) ? input.compression.digest.items : [];
      const out = [];
      if (goal && !items.some((it) => it?.reason === "initial-goal")) {
        out.push({
          slot: "compression:goal",
          kind: "dsh-context-forge",
          form: "goal",
          priority: 6,
          text: `[initial-goal · seq ${goal.seq}] ${goal.text}`,
        });
      }
      const latest = decisions[decisions.length - 1];
      if (latest && !items.some((it) => it?.role === "decision" && it?.seq === latest.seq)) {
        out.push({
          slot: "compression:recent-decision",
          kind: "dsh-context-forge",
          form: "decision",
          priority: 5,
          text: `[recent-decision · seq ${latest.seq}] ${latest.text}`,
        });
      }
      return out;
    },
    dispose() {
      goal = null;
      decisions = [];
    },
  };
}

export { createGoalRecentDecisionsSession };
export default { compressGoalRecentDecisions, createGoalRecentDecisionsSession };
