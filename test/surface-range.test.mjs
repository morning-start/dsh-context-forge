import test from "node:test";
import assert from "node:assert/strict";

import { planSurfaceReplacement, surfaceEntries, toolCutBalance } from "../plugin/surface-range.mjs";

/** 极简 surface 替身：按 dsh-session-store 的语义维护 nodes / events。 */
function fakeSession(messages) {
  const events = [];
  const nodes = [];
  const derive = (ev) => {
    if (ev.type === "user/message") return ev.data;
    if (ev.type === "tool/result") return ev.data.message;
    const m = ev.data.message;
    return m.content.length === 0 ? null : m;
  };
  const push = (m) => {
    const seq = events.length;
    if (m.role === "assistant") events.push({ type: "assistant/message", seq, data: { message: m } });
    else if (m.role === "tool") events.push({ type: "tool/result", seq, data: { message: m } });
    else if (m.role === "system") events.push({ type: "system/message", seq, data: { message: m } });
    else events.push({ type: "user/message", seq, data: m });
    nodes.push(seq);
    return seq;
  };
  for (const m of messages) push(m);
  return {
    session: { surface: { nodes }, eventAt: (seq) => events[seq], deriveEventMessage: derive },
    events,
    nodes,
  };
}

const sys = { role: "system", content: [{ type: "text", text: "sys" }] };
const u = (n) => ({ role: "user", id: `u${n}`, content: [{ type: "text", text: `user ${n}` }], source: { kind: "user" } });
const a = (n) => ({ role: "assistant", id: `a${n}`, content: [{ type: "text", text: `assistant ${n}` }], source: { kind: "model" } });
const injected = (kind, text = "[system-reminder]") => ({
  role: "user",
  id: `inj-${kind}`,
  content: [{ type: "text", text }],
  source: { kind },
});

test("planSurfaceReplacement：基本划分 —— H 保护头部 system、T 保护最近 keepRecentTurns 个真 user 轮、中间给 seq 边界", () => {
  const { session } = fakeSession([sys, u(1), a(1), u(2), a(2), u(3), a(3), u(4), a(4)]);
  const p = planSurfaceReplacement(session, { keepRecentTurns: 2 });
  assert.equal(p.ok, true);
  assert.deepEqual(p.middle.map((m) => m.id), ["u1", "a1", "u2", "a2"]);
  assert.equal(p.startSeq, 1);
  assert.equal(p.endSeq, 4);
  assert.deepEqual(p.shadowedSeqs, [1, 2, 3, 4]);
  assert.equal(p.head[0], sys);
  assert.deepEqual(p.tail.map((m) => m.id), ["u3", "a3", "u4", "a4"]);
  assert.equal(p.messages.length, 9);
});

test("planSurfaceReplacement：注入的 user 消息（runtime-context/skill-catalog/model-selection）不算 turn 起点", () => {
  const inj = injected("runtime-context");
  const { session } = fakeSession([sys, u(1), inj, a(1), u(2), a(2), u(3), a(3)]);
  const p = planSurfaceReplacement(session, { keepRecentTurns: 2 });
  assert.equal(p.ok, true);
  // 真 user 轮只有 u1/u2/u3 → 最近 2 轮从 u2 起；注入消息留在可压中段里
  assert.deepEqual(p.middle.map((m) => m.id), ["u1", "inj-runtime-context", "a1"]);
  assert.deepEqual(p.tail.map((m) => m.id), ["u2", "a2", "u3", "a3"]);
  assert.equal(p.startSeq, 1);
  assert.equal(p.endSeq, 3);
});

test("planSurfaceReplacement：不拆 tool-call/tool-result 配对 —— 切口落在半开工具调用里就把终点往前挪", () => {
  const toolCall = { role: "assistant", id: "a-tc", content: [{ type: "tool-call", id: "c1" }], source: { kind: "model" } };
  const toolResult = { role: "tool", id: "t1", content: [{ type: "tool-result", id: "c1" }, { type: "text", text: "boom" }], source: { kind: "tool" } };
  // cuts 索引: 0 sys(T) 1 u1(T) 2 a1(T) 3 toolCall(F) 4 u2(F) 5 toolResult(T) 6 a2(T) 7 u3(T) 8 a3(T)
  const { session, nodes } = fakeSession([sys, u(1), a(1), toolCall, u(2), toolResult, a(2), u(3), a(3)]);
  assert.deepEqual(toolCutBalance(session, nodes), [true, true, true, true, false, false, true, true, true, true]); // 10 个切口：切在 u2(4) 之前 / toolResult(5) 之前 都不平衡
  const p = planSurfaceReplacement(session, { keepRecentTurns: 2 });
  assert.equal(p.ok, true);
  assert.deepEqual(p.middle.map((m) => m.id), ["u1", "a1"], "不能把 a1 单独留成半开调用：终点退到 toolCall 之前");
  assert.equal(p.endSeq, 2);
  assert.deepEqual(p.shadowedSeqs, [1, 2]);
  assert.equal(p.tail[0].id, "a-tc", "整对（调用+结果）都留在 T 里");
  assert.ok(p.tail.map((m) => m.id).includes("t1"));
});

test("planSurfaceReplacement：区间永远不覆盖 node 0 的 system；keepRecentTurns=0 也不", () => {
  const { session } = fakeSession([sys, u(1), a(1)]);
  const p = planSurfaceReplacement(session, { keepRecentTurns: 0 });
  assert.equal(p.ok, true);
  assert.equal(p.startSeq, 1);
  assert.equal(p.head[0], sys);
  assert.deepEqual(p.middle.map((m) => m.id), ["u1", "a1"]);
});

test("planSurfaceReplacement：中段为空 / 没 surface / 事件缺失 → {ok:false}（绝不抛）", () => {
  const one = fakeSession([sys, u(1), a(1)]);
  assert.equal(planSurfaceReplacement(one.session, { keepRecentTurns: 2 }).ok, false);
  assert.equal(planSurfaceReplacement(one.session, { keepRecentTurns: 2 }).reason, "nothing-to-compress");
  assert.equal(planSurfaceReplacement(null).ok, false);
  assert.equal(planSurfaceReplacement({}).ok, false);
  assert.equal(planSurfaceReplacement({ surface: { nodes: [0] }, eventAt: () => undefined }).ok, false);
  const broken = { surface: { nodes: [0, 1] }, eventAt: () => { throw new Error("gone"); } };
  assert.equal(planSurfaceReplacement(broken).ok, false);
  assert.equal(surfaceEntries({ surface: { nodes: [] } }), null);
});

test("surfaceEntries：跳过内容为空的 assistant 节点；空节点不在 entries 里，但落在区间内仍进 shadowedSeqs", () => {
  const { session } = fakeSession([sys, u(1), { role: "assistant", id: "empty", content: [], source: { kind: "model" } }, a(1), u(2), a(2)]);
  const entries = surfaceEntries(session);
  assert.deepEqual(entries.map((e) => e.seq), [0, 1, 3, 4, 5]);
  const p = planSurfaceReplacement(session, { keepRecentTurns: 1 });
  assert.equal(p.ok, true);
  assert.deepEqual(p.middle.map((m) => m.id), ["u1", "a1"]);
  assert.deepEqual(p.shadowedSeqs, [1, 2, 3], "seq2 是空 assistant 节点：不在 entries 里，但被区间遮掉时 sourceEventSeqs 必须带上它");
});

test("planSurfaceReplacement v1.6 增量：紧跟头部的 digest 当已折叠边界保护（不进中段/不进 shadowedSeqs）；只剩 digest → nothing-to-compress", () => {
  const D = { role: "user", id: "d1", content: [{ type: "text", text: "<auto-digest>…</auto-digest>" }], source: { kind: "compress-memory-container", form: "digest" } };
  const { session } = fakeSession([sys, D, u(1), a(1), u(2), a(2), u(3), a(3), u(4), a(4)]);
  const p = planSurfaceReplacement(session, { keepRecentTurns: 2 });
  assert.equal(p.ok, true);
  assert.deepEqual(p.middle.map((m) => m.id), ["u1", "a1", "u2", "a2"], "digest 不再进中段");
  assert.equal(p.startSeq, 2);
  assert.deepEqual(p.shadowedSeqs, [2, 3, 4, 5], "shadowedSeqs 不含 digest 的 seq 1");
  assert.equal(p.head[1], D, "digest 归入受保护前缀");
  assert.deepEqual(p.tail.map((m) => m.id), ["u3", "a3", "u4", "a4"]);

  const only = fakeSession([sys, D, u(1), a(1), u(2), a(2)]);
  const p2 = planSurfaceReplacement(only.session, { keepRecentTurns: 2 });
  assert.equal(p2.ok, false);
  assert.equal(p2.reason, "nothing-to-compress", "只剩 digest + 尾部 → 没有新的可压中段");
});
