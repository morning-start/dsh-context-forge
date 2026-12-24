/**
 * algorithms/compression-user-constraint-first.mjs —— 内置压缩算法之二：**用户约束优先抽取**（UCF）。
 *
 * 与 FFE 互补的口径：FFE 保"失败教训"（依赖棋谱），UCF 保"用户说过的话"（不依赖棋谱）。
 * 适合：需求/约束/偏好写得多的会话；没有棋谱或图里没有 failure 边时；代理在长任务里忘了最初要求时。
 *
 * 选什么（机械）：
 *   · 只取**真人** `user/message`（`source.kind === 'user'` 或缺省）——注入的 `chess-context`、`agent-instructions`
 *     等一律不算（与 FFE / longmemory 的 isUserMessage 同口径）；
 *   · 从最新的往前装预算，每条取**原文前缀**（去 ANSI + 空白折叠后的前 maxQuoteChars 个码点，**不加省略号**）；
 *   · 装不下的记进 `dropped.users`，不静默丢。
 *
 * 不变式：每一项的 text 都是该 seq 事件文本（normalizeText 后）的子串 —— 由 verifyDigest 证明。
 */
import { estimateTokens } from "@morning-start/dsh-context-forge-sdk/contract/tokens.mjs";
import { eventText, normalizeText } from "@morning-start/dsh-context-forge-sdk/contract/session-log.mjs";

export const name = "user-constraint-first";
export const version = 1;

/** v1.10：每算法可调参数（宿主把有效值放进 run 的 input.settings）。 */
export const SETTINGS = Object.freeze([
  Object.freeze({
    key: "maxQuoteChars", label: "引文最长字数", type: "number", integer: true, default: 200, min: 20, max: 2000, step: 10, unit: "字符",
    hint: "每条保留的用户原话最多取前多少字（去 ANSI/空白折叠后逐字前缀，不加省略号）。",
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

/**
 * @param {{events:any[], graph?:any|null, episode?:string, budgetTokens?:number, maxQuoteChars?:number, settings?:any, now?:number}} input
 */
export function compressUserConstraintFirst({ events = [], graph = null, episode = "", budgetTokens = 500, maxQuoteChars = undefined, settings = null, now = Date.now() } = {}) {
  const list = Array.isArray(events) ? events : [];
  const configured = settings && typeof settings === "object" ? settings : {};
  const quoteChars = pickCount(maxQuoteChars, configured.maxQuoteChars) ?? 200;
  // v1.6：digest.covers = 本次输入事件覆盖的 seq 区间（首尾）。
  const seqs = list.map((ev) => ev?.seq).filter((n) => Number.isInteger(n));
  const covers = seqs.length > 0 ? { startSeq: Math.min(...seqs), endSeq: Math.max(...seqs) } : undefined;
  const isRealUser = (ev) => ev?.type === "user/message" && (ev?.data?.source?.kind ?? "user") === "user";
  const users = list
    .filter(isRealUser)
    .filter((ev) => Number.isInteger(ev?.seq))
    .map((ev) => ({ seq: ev.seq, role: "user", reason: "user-constraint", text: clipChars(normalizeText(eventText(ev)), quoteChars) }))
    .filter((it) => it.text !== "");

  const render = (items) => items.map((it) => `[seq ${it.seq} · ${it.role}] ${it.text}`).join("\n");
  /** @type {{seq:number, role:"user", reason:string, text:string}[]} */
  const kept = [];
  const droppedUsers = [];
  for (const item of [...users].reverse()) {
    const next = [...kept, item].sort((a, b) => a.seq - b.seq);
    if (estimateTokens(render(next)) <= budgetTokens) kept.push(item);
    else droppedUsers.push(item.seq);
  }
  kept.sort((a, b) => a.seq - b.seq);
  droppedUsers.sort((a, b) => a - b);

  return {
    algorithm: name,
    version,
    episode: String(episode ?? ""),
    budgetTokens,
    tokensEstimate: estimateTokens(render(kept)),
    items: kept,
    dropped: { failures: [], users: droppedUsers, count: droppedUsers.length },
    stats: { failureCandidates: 0, userCandidates: users.length, kept: kept.length },
    ...(covers ? { covers } : {}),
  };
}