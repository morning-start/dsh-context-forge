/**
 * plugin/surface-range.mjs —— 在**真实宿主**（DSH 0.3.0-rc.4）的会话 surface 上选可压区间。
 *
 * 为什么不能直接用 `decision.messages`（2026-12-23 沙盒实机 + 读源码后改正）：
 *   `agent/pre-step` 是 waterfall：`(payload, next) => Promise<PreStepDecision>`，
 *   `next()` 返回的 `{kind:'enter', messages}` 里 **只有本步新认领的消息**（claimed + runtime-context），
 *   不是完整历史。宿主随后在 `step()` 里把这些 messages 逐条 `session.append('user/message', m, {surfaceOp:'append'})`
 *   —— 它们是往历史末尾追加，并不会替换任何旧消息。所以「把 decision.messages 换成 H+digest+T」是无效的，
 *   只会多追加几条 user 消息、旧历史原封不动。
 *
 * 真正的替换机制（`@deepseek-ai/dsh-session` / `dsh-session-store` surface 折叠）：
 *   session.append('user/message', digestMessage, {
 *     surfaceOp: { op: 'replace', startSeq, endSeq },   // 当前 surface 上一段连续节点的首尾 seq
 *     sourceEventSeqs: [...shadowedSeqs],               // 必须包含被遮掉的每个节点 seq
 *   })
 *   → 折叠时 `nodes.splice(startIdx, endIdx - startIdx + 1, newSeq)`：新节点落在**原位**（H 之后、T 之前），
 *     被遮掉的节点从模型可见历史里消失（事件日志只增不减，UI 仍能回放）。
 *   约束：node 0 若为 system/message 不能用 user/message 覆盖；range 必须连续且都在当前 surface 上；
 *   不能拆开 assistant(tool-call)/tool-result 配对；sourceEventSeqs 必须晚于自身之外的全部被遮节点。
 *
 * v1.6 增量（每段只摘一次）：紧跟在受保护头部之后的 **digest 节点 = 已经折叠过的边界**，不纳入中段；
 * 中段只从第一条非 digest 开始 → 上一轮的 digest 会被当作已折叠成果保留，不会被重新摘要/覆盖。
 *
 * 本文件只做「读 surface → 选区间 → 返回 seq 边界」，不写、不抛：任何异常 → `{ok:false}`。
 */
import { selectReplaceRange } from "@morning-start/dsh-context-forge-core/contract/auto-range.mjs";
import { isDigestMessage } from "@morning-start/dsh-context-forge-core/contract/digest-message.mjs";

/** 从一条 session 事件导出它模型可见的消息（与 host 的 deriveEventMessage 同口径的兜底）。 */
function rawMessageOfEvent(event) {
  switch (event?.type) {
    case "user/message":
      return event.data ?? null;
    case "system/message":
    case "developer/message":
    case "assistant/message": {
      const msg = event.data?.message ?? null;
      if (!msg) return null;
      return Array.isArray(msg.content) && msg.content.length === 0 ? null : msg;
    }
    case "tool/result":
      return event.data?.message ?? null;
    default:
      return null;
  }
}

/**
 * 当前 surface 的全部节点 → [{seq, message}]（跳过投影为空内容的节点）。
 * @param {any} session
 * @returns {{seq:number, message:any}[] | null} 拿不到可信的 surface → null
 */
export function surfaceEntries(session) {
  const nodes = session?.surface?.nodes;
  if (!Array.isArray(nodes) || nodes.length === 0) return null;
  if (typeof session.eventAt !== "function") return null;
  const out = [];
  for (const seq of nodes) {
    let ev;
    try {
      ev = session.eventAt(seq);
    } catch {
      return null;
    }
    if (!ev || ev.seq !== seq) return null;
    let msg = null;
    try {
      msg = typeof session.deriveEventMessage === "function" ? session.deriveEventMessage(ev) : null;
    } catch {
      msg = null;
    }
    if (msg === null || msg === undefined) msg = rawMessageOfEvent(ev);
    if (msg) out.push({ seq, message: msg });
  }
  return out;
}

/**
 * 每个切口的工具配对平衡（与宿主 `toolPairingBalancedBefore/After` 同口径）：
 *   assistant/message 里每个 tool-call 块 +1，每条 tool/result −1；切口前 open===0 才平衡。
 * @param {any} session
 * @param {number[]} nodes
 * @returns {boolean[] | null} 长度 nodes.length + 1；负库存/读不到事件 → null
 */
export function toolCutBalance(session, nodes) {
  if (!Array.isArray(nodes) || typeof session?.eventAt !== "function") return null;
  const cuts = new Array(nodes.length + 1).fill(false);
  cuts[0] = true;
  let open = 0;
  for (let i = 0; i < nodes.length; i += 1) {
    let ev;
    try {
      ev = session.eventAt(nodes[i]);
    } catch {
      return null;
    }
    if (!ev) return null;
    if (ev.type === "assistant/message") {
      const blocks = ev.data?.message?.content;
      if (Array.isArray(blocks)) open += blocks.filter((b) => b && b.type === "tool-call").length;
    } else if (ev.type === "tool/result") {
      open -= 1;
    }
    if (open < 0) return null;
    cuts[i + 1] = open === 0;
  }
  return cuts;
}

/**
 * 选一段可替换的连续 surface 区间。
 *
 * @param {any} session 真实 Session（需要 surface.nodes / eventAt / deriveEventMessage）
 * @param {{keepRecentTurns?: number, tailProtectMessages?: number}} [opts]
 * @returns {{ok:boolean, reason?:string, head?:any[], middle?:any[], tail?:any[], messages?:any[],
 *            startSeq?:number, endSeq?:number, shadowedSeqs?:number[]}}
 */
export function planSurfaceReplacement(session, { keepRecentTurns = 2, tailProtectMessages = 8 } = {}) {
  try {
    const entries = surfaceEntries(session);
    if (!entries || entries.length === 0) return { ok: false, reason: "no-surface" };
    const nodes = session.surface.nodes.slice();
    const cuts = toolCutBalance(session, nodes);
    if (!cuts) return { ok: false, reason: "unbalanced-history" };

    const messages = entries.map((e) => e.message);
    // 这里只借用它的 H/T 划分（头部 system/developer、最近 keepRecentTurns 个真 user 轮）。
    const range = selectReplaceRange(messages, { keepRecentTurns, tailProtectMessages });
    if (!range.ok) return { ok: false, reason: range.reason };

    const nodeIndex = new Map();
    nodes.forEach((seq, i) => nodeIndex.set(seq, i));
    const entryNodeIndex = entries.map((e) => nodeIndex.get(e.seq));
    if (entryNodeIndex.some((i) => i === undefined)) return { ok: false, reason: "surface-mismatch" };

    let s = range.headLen;
    let e = range.tailStart - 1;
    // v1.6 增量 fold：跳过头部之后连续的 digest（已经折叠过的区间），每段只摘一次。
    while (s <= e && isDigestMessage(entries[s].message)) s += 1;
    if (s > e) return { ok: false, reason: "nothing-to-compress" };
    // 起止切口都必须工具配对平衡：把起点往后挪到下一个平衡切口，把终点往前挪到上一个平衡切口。
    while (s <= e && cuts[entryNodeIndex[s]] !== true) s += 1;
    while (e >= s && cuts[entryNodeIndex[e] + 1] !== true) e -= 1;
    if (s > e) return { ok: false, reason: "no-balanced-range" };

    const startNodeIdx = entryNodeIndex[s];
    const endNodeIdx = entryNodeIndex[e];
    const startSeq = nodes[startNodeIdx];
    const endSeq = nodes[endNodeIdx];
    if (startNodeIdx === 0 && session.eventAt(nodes[0])?.type === "system/message") {
      return { ok: false, reason: "protected-system-head" };
    }
    return {
      ok: true,
      messages,
      head: entries.slice(0, s).map((x) => x.message),
      middle: entries.slice(s, e + 1).map((x) => x.message),
      tail: entries.slice(e + 1).map((x) => x.message),
      startSeq,
      endSeq,
      shadowedSeqs: nodes.slice(startNodeIdx, endNodeIdx + 1),
    };
  } catch {
    return { ok: false, reason: "surface-read-failed" };
  }
}
