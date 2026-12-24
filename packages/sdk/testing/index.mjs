/**
 * testing —— 第三方不装宿主也能验的支撑：conformance 套件、fixtures、fake host。
 *
 *   checkCompressionConformance / checkMemoryConformance / checkExtractionConformance
 *   createFakeSession  —— 最小 session 替身（surface.nodes / eventAt / deriveEventMessage / snapshotEvents / append）
 *   createFakeHost     —— 内存状态端口 + 内存 claim store + 常量时钟
 */
import { checkCompressionConformance, checkMemoryConformance, checkExtractionConformance } from "../contract/conformance.mjs";
import { createMemoryStateStore, createFileStateStore } from "../infra/state-store.mjs";
import { createClaimStorePort } from "../infra/claim-store-port.mjs";
import { createClock, createLogger, createNullLogger } from "../ports/index.mjs";
export {
  checkCompressionConformance,
  checkMemoryConformance,
  checkExtractionConformance,
  createMemoryStateStore,
  createFileStateStore,
  createClaimStorePort,
  createClock,
  createLogger,
  createNullLogger,
};

function wrapMessageEvent(seq, message) {
  if (message.role === "system") return { type: "system/message", seq, time: seq, data: { message } };
  if (message.role === "developer") return { type: "developer/message", seq, time: seq, data: { message } };
  if (message.role === "assistant") return { type: "assistant/message", seq, time: seq, data: { message } };
  if (message.role === "tool") return { type: "tool/result", seq, time: seq, data: { message } };
  return { type: "user/message", seq, time: seq, data: message };
}

/**
 * 最小 session 替身：只模拟压缩/召回用到的那一面。
 *   surface.nodes / eventAt(seq) / deriveEventMessage(ev) / snapshotEvents() / deriveMessages() / append(type, data, opts)
 * append(replace) 语义与 DSH surface 折叠一致：校验 sourceEventSeqs 覆盖每个被遮节点 → nodes.splice(startIdx, len, newSeq)。
 *
 * @param {{id?:string, messages?:any[]}} [input]
 */
export function createFakeSession({ id = "session-fake-00000000", messages = [] } = {}) {
  const events = [];
  const nodes = [];
  const appends = [];
  const derive = (ev) => {
    if (ev.type === "user/message") return ev.data;
    if (ev.type === "tool/result") return ev.data.message;
    const m = ev.data?.message ?? null;
    return m && Array.isArray(m.content) && m.content.length === 0 ? null : m;
  };
  const append = (type, data, opts) => {
    const seq = events.length;
    const ev = {
      type,
      seq,
      time: seq,
      data,
      ...(opts && opts.surfaceOp !== undefined ? { surfaceOp: opts.surfaceOp } : {}),
      ...(opts && opts.sourceEventSeqs !== undefined ? { sourceEventSeqs: opts.sourceEventSeqs } : {}),
    };
    if (opts?.surfaceOp === "append") {
      events.push(ev);
      nodes.push(seq);
    } else if (opts?.surfaceOp?.op === "replace") {
      const s = nodes.indexOf(opts.surfaceOp.startSeq);
      const e = nodes.indexOf(opts.surfaceOp.endSeq);
      if (s < 0 || e < s) throw new Error("surface replace: range not found");
      const shadowed = nodes.slice(s, e + 1);
      for (const x of shadowed) if (!opts.sourceEventSeqs?.includes(x)) throw new Error(`surface replace: missing shadowed ${x}`);
      events.push(ev);
      nodes.splice(s, e - s + 1, seq);
    } else {
      throw new Error("bad surfaceOp");
    }
    if (opts?.surfaceOp !== "append") appends.push({ type, data, opts, seq });
    return ev;
  };
  const session = {
    id,
    surface: { get nodes() { return nodes.slice(); } },
    eventAt: (seq) => events[seq],
    deriveEventMessage: derive,
    snapshotEvents: () => events.slice(),
    deriveMessages: () => nodes.map((seq) => derive(events[seq])).filter(Boolean),
    append,
    push(message) {
      if (message.role === "assistant") return append("assistant/message", { message }, { surfaceOp: "append" });
      if (message.role === "system") return append("system/message", { message }, { surfaceOp: "append" });
      if (message.role === "tool") return append("tool/result", { message }, { surfaceOp: "append" });
      return append("user/message", message, { surfaceOp: "append" });
    },
  };
  for (const m of messages) {
    const seq = events.length;
    events.push(wrapMessageEvent(seq, m));
    nodes.push(seq);
  }
  return { session, events, appends };
}

/**
 * fake host：内存状态端口 + 内存 claim store + 常量时钟。
 * 用于第三方在没装 DSH 的普通 Node 里跑 SDK 流程/测试。
 *
 * @param {{now?:number, claims?:any[], id?:string}} [input]
 */
export function createFakeHost({ now = 1_800_000_000_000, claims = [], id = "session-fake-00000000" } = {}) {
  const state = createMemoryStateStore();
  const stored = Array.isArray(claims) ? [...claims] : [];
  const store = {
    root: "(memory)",
    read: () => ({ ok: true, claims: stored.map((c) => ({ ...c })), total: stored.length }),
    write: async (list, { at = now } = {}) => {
      const added = Array.isArray(list) ? list : [];
      stored.push(...added.map((c) => ({ ...c })));
      return { ok: true, available: true, total: added.length, written: added.length, unchanged: 0, verifyOk: true, at };
    },
  };
  const clock = createClock({ now: () => now });
  const { session, events } = createFakeSession({ id });
  return { state, store, clock, session, events, now, claims: stored };
}

export default { createFakeSession, createFakeHost, createMemoryStateStore, createFileStateStore, createClaimStorePort, createClock, createLogger, createNullLogger };
