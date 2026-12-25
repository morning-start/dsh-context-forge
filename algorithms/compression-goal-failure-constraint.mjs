/**
 * algorithms/compression-goal-failure-constraint.mjs —— 目标 + 失败 + 约束抽取（GFC）。
 *
 * 与 FFE / UCF 互补：长任务里最怕丢的是「最初目标」；其次是「为什么失败」和「用户后来补充的约束」。
 * 本算法把这三类放在同一份预算里：
 *   1. initial-goal：最早一条真人 user/message（原文前缀，逐字）；
 *   2. failure：图里 result=failure / 悬空边对应的错误行（与 FFE 同口径）；
 *   3. recent-user：最近 N 条真人 user/message 的原文前缀。
 *
 * 全部是逐字抽取，不调模型；每一项都满足 verifyDigest 的引文不变式。
 */
import { classifyDangling } from "@morning-start/dsh-context-forge-sdk/contract/classify.mjs";
import { estimateTokens } from "@morning-start/dsh-context-forge-sdk/contract/tokens.mjs";
import { eventText, normalizeText } from "@morning-start/dsh-context-forge-sdk/contract/session-log.mjs";
import { pickQuoteLine } from "./compression-failure-first.mjs";

export const name = "goal-failure-constraint";
export const version = 1;

export const SETTINGS = Object.freeze([
  Object.freeze({
    key: "maxQuoteChars", label: "引文最长字数", type: "number", integer: true, default: 200, min: 20, max: 2000, step: 10, unit: "字符",
    hint: "每条保留项最多取事件原文的前多少字（逐字截取，不加省略号）。",
  }),
  Object.freeze({
    key: "recentUserMessages", label: "保留最近几条真人消息", type: "number", integer: true, default: 2, min: 0, max: 10, step: 1, unit: "条",
    hint: "初始目标之外，再保留最近几条真人 user/message；0 = 不保留。",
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

/**
 * @param {{events:any[], graph?:any|null, episode?:string, budgetTokens?:number, maxQuoteChars?:number, recentUserMessages?:number, settings?:any, now?:number}} input
 */
export function compressGoalFailureConstraint({ events = [], graph = null, episode = "", budgetTokens = 500, maxQuoteChars = undefined, recentUserMessages = undefined, settings = null, now = Date.now() } = {}) {
  const list = Array.isArray(events) ? events : [];
  const configured = settings && typeof settings === "object" ? settings : {};
  const quoteChars = pickCount(maxQuoteChars, configured.maxQuoteChars) ?? 200;
  const userCount = pickCount(recentUserMessages, configured.recentUserMessages) ?? 2;
  const seqs = list.map((ev) => ev?.seq).filter((n) => Number.isInteger(n));
  const covers = seqs.length > 0 ? { startSeq: Math.min(...seqs), endSeq: Math.max(...seqs) } : undefined;
  /** @type {Map<number, any>} */
  const bySeq = new Map();
  for (const ev of list) if (Number.isInteger(ev?.seq)) bySeq.set(ev.seq, ev);

  /** @type {{seq:number, role:"user", reason:string, text:string}[]} */
  const users = list.filter(isRealUser).filter((ev) => Number.isInteger(ev?.seq));
  const goalEvent = users[0] ?? null;
  const goal = goalEvent
    ? { seq: goalEvent.seq, role: "user", reason: "initial-goal", text: clipChars(normalizeText(eventText(goalEvent)), quoteChars) }
    : null;

  /** @type {{seq:number, role:"failure", reason:string, text:string, ref?:{edgeId:string}}[]} */
  const failures = [];
  const seenFailures = new Set();
  for (const edge of Object.values(graph?.edges ?? {})) {
    if (!edge) continue;
    const kind = classifyDangling(edge, { graph, now });
    const isFailure = edge.result === "failure";
    const isDangling = kind === "residue" || kind === "candidate" || kind === "live-unsettled";
    if (!isFailure && !isDangling) continue;
    const ev = edge.evidence ?? {};
    let seq = null;
    for (const candidate of [ev.end, ev.start]) {
      if (Number.isInteger(candidate) && bySeq.has(candidate)) {
        seq = candidate;
        break;
      }
    }
    if (seq === null || seenFailures.has(seq) || seq === goal?.seq) continue;
    const text = pickQuoteLine(eventText(bySeq.get(seq)), quoteChars);
    if (!text) continue;
    seenFailures.add(seq);
    failures.push({
      seq,
      role: "failure",
      reason: isFailure ? `failure:${edge.id ?? "?"}` : `dangling:${kind}:${edge.id ?? "?"}`,
      text,
      ...(edge.id !== undefined && edge.id !== null && String(edge.id) !== "" ? { ref: { edgeId: String(edge.id) } } : {}),
    });
  }
  failures.sort((a, b) => a.seq - b.seq);

  const recentUsers = (userCount <= 0 ? [] : users.filter((ev) => ev.seq !== goalEvent?.seq).slice(-userCount))
    .map((ev) => ({ seq: ev.seq, role: "user", reason: "recent-user", text: clipChars(normalizeText(eventText(ev)), quoteChars) }))
    .filter((it) => it.text !== "");

  const render = (items) => items.map((it) => `[seq ${it.seq} · ${it.role}] ${it.text}`).join("\n");
  /** @type {any[]} */
  const kept = [];
  const droppedFailures = [];
  const droppedUsers = [];
  const tryAdd = (item, droppedList) => {
    if (kept.some((it) => it.seq === item.seq)) return;
    const next = [...kept, item].sort((a, b) => a.seq - b.seq);
    if (estimateTokens(render(next)) <= budgetTokens) kept.push(item);
    else droppedList.push(item.seq);
  };
  if (goal) tryAdd(goal, droppedUsers);
  for (const item of [...failures].reverse()) tryAdd(item, droppedFailures);
  for (const item of [...recentUsers].reverse()) tryAdd(item, droppedUsers);
  kept.sort((a, b) => a.seq - b.seq);
  droppedFailures.sort((a, b) => a - b);
  droppedUsers.sort((a, b) => a - b);

  return {
    algorithm: name,
    version,
    episode: String(episode ?? ""),
    budgetTokens,
    tokensEstimate: estimateTokens(render(kept)),
    items: kept,
    dropped: { failures: droppedFailures, users: droppedUsers, count: droppedFailures.length + droppedUsers.length },
    stats: { goal: Boolean(goal), failureCandidates: failures.length, userCandidates: users.length, kept: kept.length },
    ...(covers ? { covers } : {}),
  };
}

const GOAL_STATE_KEY = "goal";

function loadGoal(context) {
  try {
    const value = context?.state?.load?.(GOAL_STATE_KEY);
    if (value && typeof value === "object" && Number.isInteger(value.seq) && typeof value.text === "string" && value.text) return value;
  } catch {
    /* 状态端口不可用：退回纯函数路径 */
  }
  return null;
}

function saveGoal(context, goal) {
  if (!goal) return;
  try {
    context?.state?.save?.(GOAL_STATE_KEY, goal);
  } catch {
    /* 状态端口不可用：忽略持久化，不阻塞压缩 */
  }
}

/**
 * 对象会话形态：跨步记住 initial-goal；即使压缩输入只剩中段，也能在 reinject 时补回目标。
 * 只在有「初始目标」状态需要时接 observe / reinject；不伪造 shouldCompress。
 */
export function createGoalFailureSession(context = {}) {
  const quoteChars = pickCount(context?.settings?.maxQuoteChars) ?? 200;
  let goal = loadGoal(context);

  function rememberGoal(event) {
    if (goal || !isRealUser(event) || !Number.isInteger(event?.seq)) return;
    const text = clipChars(normalizeText(eventText(event)), quoteChars);
    if (!text) return;
    goal = { seq: event.seq, text };
    saveGoal(context, goal);
  }

  return {
    observe(event) {
      rememberGoal(event);
    },
    compress(input = {}) {
      const list = Array.isArray(input.events) ? input.events : [];
      if (!goal) {
        const firstUser = list.find((ev) => isRealUser(ev) && Number.isInteger(ev?.seq));
        rememberGoal(firstUser);
      }
      return compressGoalFailureConstraint(input);
    },
    reinject(input = {}) {
      const digestItems = Array.isArray(input?.compression?.digest?.items) ? input.compression.digest.items : [];
      if (!goal || digestItems.some((it) => it?.reason === "initial-goal")) return [];
      return [{
        slot: "compression:goal",
        kind: "dsh-context-forge",
        form: "goal",
        priority: 6,
        text: `[initial-goal · seq ${goal.seq}] ${goal.text}`,
      }];
    },
    dispose() {
      goal = null;
    },
  };
}

export default { compressGoalFailureConstraint, createGoalFailureSession };
