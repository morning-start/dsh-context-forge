/**
 * contract/auto-range.mjs —— D-101「替换式」的纯函数部分：选可压中段、估算、净省判定、digest 预算。
 *
 * 规则（保守、按索引）：
 *   头部保护 H = 开头连续的 role ∈ {system, developer} 消息；
 *   尾部保护 T = 从末尾数最近 keepRecentTurns 个"turn 起点"之前的全部消息；
 *                turn 起点 = 真人/外部发起的一轮：role==='user' 且 source.kind 缺省或 === 'user'。
 *                实机上宿主会把 runtime-context / skill-catalog / model-selection 等注入也写进
 *                user/message（role 同样是 'user'）—— 它们**不是**轮次起点，不能用来数 keepRecentTurns
 *                （2026-12-23 沙盒实测：3 轮对话在 surface 上有 7 条 role==='user' 的节点）。
 *                没有 user 消息 → 保护最后 tailProtectMessages 条（默认 8）；
 *                T 的开头若落在工具结果上 → 往前挪到它的 assistant/工具调用，整对进 T（不拆配对）；
 *   可压中段 M = H 与 T 之间；M 为空 → 不可压（nothing-to-compress）。
 *   H 与 T 的对象引用原样保留（负断言：替换不得改它们的对象身份/顺序）。
 */
import { estimateTokens } from "./tokens.mjs";

/** 净省门槛：至少 max(1000 tokens, 窗口的 5%) 且为正。 */
export const MIN_NET_SAVING_TOKENS = 1000;
export const MIN_NET_SAVING_RATIO = 0.02;

/** @param {any} message */
export function messageText(message) {
  const c = message?.content ?? message?.message?.content;
  if (typeof c === "string") return c;
  if (Array.isArray(c)) {
    return c
      .map((part) => (typeof part === "string" ? part : typeof part?.text === "string" ? part.text : ""))
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

/** @param {any} message */
export function isToolMessage(message) {
  if (!message || typeof message !== "object") return false;
  if (message.role === "tool" || message.role === "toolResult" || message.role === "tool-result") return true;
  const c = message.content;
  return Array.isArray(c) && c.some((part) => part && (part.type === "tool-result" || part.type === "tool_result"));
}

/**
 * 一轮对话的起点：真人（或外部 agent 输入）发来的 user 消息。
 * 宿主写进 history 的注入（runtime-context / skill-catalog / time-context / model-selection…）也是
 * role==='user'，但 source.kind 不是 'user' —— 不计入 keepRecentTurns。
 * 没有 source 的测试消息/旧消息按 'user' 算（与 FFE 的 isRealUser 同口径）。
 * @param {any} message
 */
export function isUserTurnStart(message) {
  if (message?.role !== "user") return false;
  const kind = message?.source?.kind;
  return kind === undefined || kind === null || kind === "user";
}

/**
 * @param {any[]} messages 完整模型历史（实机上是 session surface 的派生消息，不是 pre-step 的 decision.messages）
 * @param {{keepRecentTurns?: number, tailProtectMessages?: number}} [opts]
 * @returns {{ok:boolean, reason?:string, head:any[], middle:any[], tail:any[], headLen:number, tailStart:number}}
 */
export function selectReplaceRange(messages, { keepRecentTurns = 2, tailProtectMessages = 8 } = {}) {
  if (!Array.isArray(messages) || messages.length === 0) {
    return { ok: false, reason: "messages-invalid", head: [], middle: [], tail: [], headLen: 0, tailStart: 0 };
  }
  let headLen = 0;
  while (headLen < messages.length && (messages[headLen]?.role === "system" || messages[headLen]?.role === "developer")) headLen += 1;

  const userIdx = [];
  for (let i = 0; i < messages.length; i += 1) if (isUserTurnStart(messages[i])) userIdx.push(i);

  const keep = Math.max(0, Math.trunc(Number(keepRecentTurns) || 0));
  let tailStart;
  if (userIdx.length === 0) {
    tailStart = Math.max(headLen, messages.length - Math.max(1, Math.trunc(Number(tailProtectMessages) || 8)));
  } else if (keep <= 0) {
    tailStart = messages.length;
  } else if (userIdx.length <= keep) {
    tailStart = userIdx[0];
  } else {
    tailStart = userIdx[userIdx.length - keep];
  }
  if (tailStart < headLen) tailStart = headLen;

  // 工具配对原子：T 的开头若是工具结果，往前挪到它的调用方（assistant / 带 tool-call 的消息）。
  while (tailStart > headLen && isToolMessage(messages[tailStart])) tailStart -= 1;

  const head = messages.slice(0, headLen);
  const middle = messages.slice(headLen, tailStart);
  const tail = messages.slice(tailStart);
  if (middle.length === 0) return { ok: false, reason: "nothing-to-compress", head, middle, tail, headLen, tailStart };
  return { ok: true, head, middle, tail, headLen, tailStart };
}

/** 中段文本估算 tokens（估算口径 estimateTokens，只用于预算/净省判定，不当真实用量）。 */
export function middleTokens(middle) {
  const text = (Array.isArray(middle) ? middle : []).map(messageText).join("\n");
  return estimateTokens(text);
}

/** digest 的 token 预算：clamp(floor(window×5%), 200, 2000)；窗口未知 → 200。 */
export function digestBudgetTokens(windowTokens, { ratio = 0.05, min = 200, max = 2000 } = {}) {
  const w = Number(windowTokens);
  if (!Number.isFinite(w) || w <= 0) return min;
  return Math.max(min, Math.min(max, Math.floor(w * ratio)));
}

/**
 * 净省：dropped = removedTokens − digestTokens；要 ≥ max(1000, ceil(window×2%)) 才算收益（否则回滚）。
 * 为什么是 2%：触发在 35% 想压回 30% ⇒ 毛省约 5% 窗口，扣掉 digest 后约 4.x%；若门槛也取 5% 就永远过不了。
 * @param {{removedTokens:number, digestTokens:number, windowTokens?:number}} p
 */
export function netSaving({ removedTokens, digestTokens, windowTokens = 0 }) {
  const removed = Number(removedTokens) || 0;
  const digest = Number(digestTokens) || 0;
  const droppedTokens = removed - digest;
  const w = Number(windowTokens) || 0;
  const threshold = Math.max(MIN_NET_SAVING_TOKENS, Math.ceil(w * MIN_NET_SAVING_RATIO));
  return { ok: droppedTokens > 0 && droppedTokens >= threshold, droppedTokens, threshold };
}

/** 组装替换后的 messages：H + digest + T（新数组；H/T 里的对象引用不变）。 */
export function applyReplacement({ head, tail }, digestMessage) {
  return [...head, digestMessage, ...tail];
}
