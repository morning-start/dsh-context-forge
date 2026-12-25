import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { createAutoPreStep, readAutoPolicy, readSelection } from "../plugin/auto-hook.mjs";
import { createCompressTool } from "../plugin/compress-tool.mjs";
import { loadAutoState, autoStatePath } from "../plugin/auto-state.mjs";
import { REGISTRY, DEFAULT_SELECTION } from "../algorithms/index.mjs";
import { DEFAULT_AUTO_POLICY } from "@morning-start/dsh-context-forge-sdk/contract/auto.mjs";
import { compressSession } from "../algorithms/compression-failure-first.mjs";
import { renderDigestMessage, renderDigestText, digestHash } from "@morning-start/dsh-context-forge-sdk/contract/digest-message.mjs";

const POLICY_ON = { ...DEFAULT_AUTO_POLICY, enabled: true };
const SID = "session-abcdefgh-1111-2222-3333-444455556666";

const AUTO_HOOK_SELECTION = {
  compression: "failure-first-extractive",
  memory: "lexical-claim-recall",
  extraction: "user-constraint-extractive",
};

function homeWith(autoPolicy) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "cmc-hook-"));
  fs.writeFileSync(
    path.join(home, "context-forge.json"),
    JSON.stringify({ version: 1, selection: { ...AUTO_HOOK_SELECTION }, ...(autoPolicy ? { autoPolicy } : {}) }, null, 2),
  );
  return home;
}

const LONG = "第一轮目标：不要动 app/ 下的任务，也不要改 examples/。".repeat(120); // ~ 2900+ 字 → 中段估算 > 1000 tokens
const sys = { role: "system", id: "m-sys", content: [{ type: "text", text: "sys prompt" }], source: { kind: "system-prompt" } };
const u1 = { role: "user", id: "m-u1", content: [{ type: "text", text: LONG }], source: { kind: "user" } };
const a1 = { role: "assistant", id: "m-a1", content: [{ type: "text", text: "收到，先看配置。".repeat(200) }], source: { kind: "model" } };
const u2 = { role: "user", id: "m-u2", content: [{ type: "text", text: "第二轮：再加一个接口。" }], source: { kind: "user" } };
const a2 = { role: "assistant", id: "m-a2", content: [{ type: "text", text: "好的。" }], source: { kind: "model" } };
const u3 = { role: "user", id: "m-u3", content: [{ type: "text", text: "第三轮：补测试。" }], source: { kind: "user" } };
const a3 = { role: "assistant", id: "m-a3", content: [{ type: "text", text: "在做。" }], source: { kind: "model" } };
const baseMessages = () => [sys, u1, a1, u2, a2, u3, a3];

/** 把一条消息包装成宿主真实的 surface 事件（seq 由 append 赋）。 */
function wrapEvent(seq, message) {
  if (message.role === "system") return { type: "system/message", seq, time: seq, data: { message } };
  if (message.role === "developer") return { type: "developer/message", seq, time: seq, data: { message } };
  if (message.role === "assistant") return { type: "assistant/message", seq, time: seq, data: { message } };
  if (message.role === "tool") return { type: "tool/result", seq, time: seq, data: { message } };
  return { type: "user/message", seq, time: seq, data: message };
}

/**
 * 最小宿主替身：只模拟 auto-hook 用到的 Session surface 面：
 *   surface.nodes / eventAt(seq) / deriveEventMessage(ev) / snapshotEvents() /
 *   append(type, data, opts) / deriveMessages()。
 * append(replace) 的语义与 `dsh-session-store/src/surface.ts` 一致：
 *   校验 sourceEventSeqs 覆盖每个被遮节点 → nodes.splice(startIdx, len, newSeq)（原位替换）。
 */
function makeSession(messages) {
  const events = [];
  const nodes = [];
  const appends = [];
  const derive = (ev) => {
    if (ev.type === "user/message") return ev.data;
    if (ev.type === "tool/result") return ev.data.message;
    const m = ev.data.message;
    return Array.isArray(m.content) && m.content.length === 0 ? null : m;
  };
  const append = (type, data, opts) => {
    const seq = events.length;
    const ev = { type, seq, time: seq, data, ...(opts && opts.surfaceOp !== undefined ? { surfaceOp: opts.surfaceOp } : {}), ...(opts && opts.sourceEventSeqs !== undefined ? { sourceEventSeqs: opts.sourceEventSeqs } : {}) };
    if (opts?.surfaceOp === "append") {
      events.push(ev);
      nodes.push(seq);
    } else if (opts?.surfaceOp?.op === "replace") {
      const s = nodes.indexOf(opts.surfaceOp.startSeq);
      const e = nodes.indexOf(opts.surfaceOp.endSeq);
      if (s < 0 || e < s) throw new Error("surface replace: range not found");
      const shadowed = nodes.slice(s, e + 1);
      for (const x of shadowed) if (!opts.sourceEventSeqs?.includes(x)) throw new Error("surface replace: missing shadowed " + x);
      events.push(ev);
      nodes.splice(s, e - s + 1, seq);
    } else {
      throw new Error("bad surfaceOp");
    }
    // appends 只记 hook 的替换写（push 造成的普通 append 不算）
    if (opts?.surfaceOp !== "append") appends.push({ type, data, opts, seq });
    return ev;
  };
  const session = {
    id: SID,
    surface: { get nodes() { return nodes.slice(); } },
    eventAt: (seq) => events[seq],
    deriveEventMessage: derive,
    snapshotEvents: () => events.slice(),
    deriveMessages: () => nodes.map((seq) => derive(events[seq])).filter(Boolean),
    append,
    /** 测试用：像宿主那样再追加一条消息（append 语义）。 */
    push(message) {
      if (message.role === "assistant") return append("assistant/message", { message }, { surfaceOp: "append" });
      if (message.role === "system") return append("system/message", { message }, { surfaceOp: "append" });
      if (message.role === "tool") return append("tool/result", { message }, { surfaceOp: "append" });
      return append("user/message", message, { surfaceOp: "append" });
    },
  };
  for (const m of messages) {
    const seq = events.length;
    events.push(wrapEvent(seq, m));
    nodes.push(seq);
  }
  return { session, events, appends };
}

function makeHandler({ home, usage, messages = baseMessages(), registry = REGISTRY, session } = {}) {
  const fake = session ? null : makeSession(messages);
  const s = session ?? fake.session;
  let current = usage;
  const ctx = { get: (k) => (k === "tokenMeter" ? { contextPressure: () => current } : undefined) };
  const handler = createAutoPreStep({ home, registry, ctx, now: () => 1_800_000_000_000 });
  const run = async (nextDecision) => {
    const claimed = { role: "user", id: "m-new", content: [{ type: "text", text: "下一步" }], source: { kind: "user" } };
    const payload = { agent: { id: SID, session: s }, messages: [claimed], turn: 1, step: 1, signal: null };
    const decision = nextDecision ?? { kind: "enter", messages: [claimed] };
    const out = await handler(payload, async () => decision);
    return { out, decision, claimed };
  };
  return { handler, run, session: s, appends: fake?.appends ?? [], setUsage: (u) => { current = u; } };
}

test("readAutoPolicy / readSelection：没有配置 → 默认开启（2026-12-23）、默认选择", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "cmc-nocfg-"));
  assert.equal(readAutoPolicy(home).enabled, true);
  assert.deepEqual(readSelection(home, REGISTRY), { ...DEFAULT_SELECTION });
  fs.writeFileSync(path.join(home, "context-forge.json"), "{broken");
  assert.equal(readAutoPolicy(home).enabled, true, "坏配置也回落默认（开启）");
  assert.deepEqual(readSelection(home, REGISTRY), { ...DEFAULT_SELECTION });
});

test("策略显式关（autoPolicy.enabled=false）→ 返回同一个 decision、不 append、不写状态文件", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "cmc-hook-off-"));
  fs.writeFileSync(path.join(home, "context-forge.json"), JSON.stringify({ version: 1, selection: { ...DEFAULT_SELECTION }, autoPolicy: { ...DEFAULT_AUTO_POLICY, enabled: false } }));
  const { run, session, appends } = makeHandler({ home, usage: { pressureTokens: 8000, contextWindow: 20000 } });
  const before = session.deriveMessages();
  const { out, decision } = await run();
  assert.equal(out, decision, "关着时原样返回同一个 decision");
  assert.equal(appends.length, 0);
  assert.deepEqual(session.deriveMessages(), before);
  assert.equal(fs.existsSync(autoStatePath(home, SID)), false, "关着不记账");
});

test("没写 autoPolicy（只保存了 selection）→ 按默认开启走：0.35 命中就压", async () => {
  const home = homeWith(undefined); // 只有 version + selection（设置页保存后就是这个形状）
  assert.equal(readAutoPolicy(home).enabled, true);
  const { run, session, appends } = makeHandler({ home, usage: { pressureTokens: 7000, contextWindow: 20000 } });
  const { out, decision } = await run();
  assert.equal(out, decision);
  assert.equal(appends.length, 1, "默认开启后不需要显式写 autoPolicy 也会触发");
  assert.equal(session.deriveMessages()[1].source.form, "digest");
  const st = loadAutoState(home, SID);
  assert.equal(st.autoRuns, 1);
  assert.equal(st.lastOutcome.benefit, true);
});

test("usage 读不到（contextPressure 返回 {}）→ 不压、不猜、不 append、不写状态", async () => {
  const home = homeWith(POLICY_ON);
  const { run, session, appends } = makeHandler({ home, usage: {} });
  const before = session.deriveMessages();
  const { out, decision } = await run();
  assert.equal(out, decision);
  assert.equal(appends.length, 0);
  assert.deepEqual(session.deriveMessages(), before);
  assert.equal(fs.existsSync(autoStatePath(home, SID)), false);
});

test("happy path：usage 0.35 → 往 session 追加一条 surfaceOp replace 的 digest，旧的 H/M/T 原位变成 H+digest+T；sidecar 记账", async () => {
  const home = homeWith(POLICY_ON);
  const { run, session, appends } = makeHandler({ home, usage: { pressureTokens: 7000, contextWindow: 20000 } }); // 0.35 → 丢完 ~0.26 ≤ 0.30
  const { out, decision, claimed } = await run();

  // 1) decision 原样返回：本步新认领的消息仍由宿主 append（绝不改 decision.messages）
  assert.equal(out, decision, "decision 对象原样返回");
  assert.equal(out.messages.length, 1);
  assert.equal(out.messages[0], claimed);

  // 2) 唯一的写入：session.append('user/message', digest, {surfaceOp:{op:'replace',startSeq,endSeq}, sourceEventSeqs})
  assert.equal(appends.length, 1);
  const { type, data: digestMsg, opts } = appends[0];
  assert.equal(type, "user/message");
  assert.equal(digestMsg.role, "user");
  assert.equal(digestMsg.source.form, "digest");
  assert.equal(digestMsg.source.algorithm, "failure-first-extractive");
  assert.match(digestMsg.source.digestHash, /^[0-9a-f]{16}$/);
  assert.ok(typeof digestMsg.id === "string" && digestMsg.id.length > 0, "宿主校验 user/message 必须有非空 id");
  assert.deepEqual(opts.surfaceOp, { op: "replace", startSeq: 1, endSeq: 2 }, "中段 = u1(seq1)..a1(seq2)");
  assert.deepEqual(opts.sourceEventSeqs, [1, 2], "sourceEventSeqs 覆盖每个被遮节点");
  assert.match(digestMsg.content[0].text, /<auto-digest alg="failure-first-extractive"[^>]*kept="1"/);
  assert.match(digestMsg.content[0].text, /\[seq 1 · user\] 第一轮目标：/);
  assert.equal(digestMsg.content[0].text.includes("第二轮"), false, "digest 只从中段事件里选（tail 里的 u2/u3 不再是候选）");
  const quote = [...digestMsg.content[0].text.match(/\[seq 1 · user\] ([\s\S]*?)\n<\/auto-digest>/)[1]].slice(0, 200).join("");
  assert.equal(digestMsg.content[0].text.includes(quote), true);
  assert.ok(quote.length < LONG.length, "只取原文前缀 200 字，不是整段复读");

  // 3) surface 折叠后：H(原对象) + digest + T(原对象)，旧中段消失
  const surface = session.deriveMessages();
  assert.equal(surface.length, 6, "1 头部 + 1 digest + 4 尾部");
  assert.equal(surface[0], sys);
  assert.equal(surface[1], digestMsg);
  assert.equal(surface[2], u2, "尾部用原对象");
  assert.equal(surface[3], a2);
  assert.equal(surface[4], u3);
  assert.equal(surface[5], a3);
  assert.equal(surface.includes(u1), false);
  assert.equal(surface.includes(a1), false);
  const surfaceText = JSON.stringify(surface);
  assert.equal(surfaceText.includes(LONG), false, "被压掉的整段中段不再进模型可见历史（digest 只留前缀 200 字）");
  assert.deepEqual(session.surface.nodes, [0, 7, 3, 4, 5, 6], "新节点在原位（seq7），不是末尾追加");

  // 4) sidecar 记账
  const st = loadAutoState(home, SID);
  assert.equal(st.autoRuns, 1);
  assert.equal(st.stepsSinceLast, 0);
  assert.equal(st.baselinePromptTokens, 7000);
  assert.equal(st.windowTokens, 20000);
  assert.equal(st.consecutiveNoBenefit, 0);
  assert.equal(st.lastDigestHash, digestMsg.source.digestHash);
  assert.equal(st.lastOutcome.benefit, true);
  assert.ok(st.lastOutcome.droppedTokens > 1000);
  assert.deepEqual(st.lastOutcome.replacedSeqs, [1, 2]);
});

test("增长闸：第一次之后同水位只涨 100 tokens → 不压；步数够但增长不够也不压；涨够（≥1000）且步数够 → 再压", async () => {
  const home = homeWith(POLICY_ON);
  const { run, session, appends, setUsage } = makeHandler({ home, usage: { pressureTokens: 8000, contextWindow: 20000 } });
  await run(); // 第 1 次：autoRuns=1 baseline=8000；surface 变成 [sys, digest, u2, a2, u3, a3]
  assert.equal(appends.length, 1);

  // 第 2 次：prompt 8100 → grown 100 < floor=min(40000, 5%×20000=1000)，且步数 1 < 5 → min-steps-cooldown
  setUsage({ pressureTokens: 8100, contextWindow: 20000 });
  let r = await run();
  assert.equal(r.out, r.decision, "没压：decision 原样");
  assert.equal(appends.length, 1, "没有新的 append");
  let st = loadAutoState(home, SID);
  assert.equal(st.autoRuns, 1);
  assert.equal(st.stepsSinceLast, 1);
  assert.equal(st.tokensGrownSinceLast, 100);

  // 再空走 4 步（步数到 5）仍不压（增长只有 100 < floor 1000）
  for (let i = 0; i < 4; i += 1) await run();
  st = loadAutoState(home, SID);
  assert.equal(st.stepsSinceLast, 5);
  assert.equal(st.autoRuns, 1);
  assert.equal(appends.length, 1);

  // 宿主又追加了 3 轮（新内容让中段再次有东西可压）
  const LONG2 = "第二轮追加的背景资料：接口要幂等，不要改 examples/。".repeat(300);
  const LONG3 = "第二轮补充的说明：先写失败用例再修。".repeat(300);
  const u4 = { role: "user", id: "m-u4", content: [{ type: "text", text: LONG2 }], source: { kind: "user" } };
  const a4 = { role: "assistant", id: "m-a4", content: [{ type: "text", text: LONG3 }], source: { kind: "model" } };
  const u5 = { role: "user", id: "m-u5", content: [{ type: "text", text: "第四轮：继续。" }], source: { kind: "user" } };
  const a5 = { role: "assistant", id: "m-a5", content: [{ type: "text", text: "好。" }], source: { kind: "model" } };
  const u6 = { role: "user", id: "m-u6", content: [{ type: "text", text: "第五轮：收尾。" }], source: { kind: "user" } };
  const a6 = { role: "assistant", id: "m-a6", content: [{ type: "text", text: "收到。" }], source: { kind: "model" } };
  for (const m of [u4, a4, u5, a5, u6, a6]) session.push(m);

  // 涨到 10000（grown 2000 ≥ 1000）且步数够 → 压
  setUsage({ pressureTokens: 10000, contextWindow: 20000 });
  await run();
  st = loadAutoState(home, SID);
  assert.equal(st.autoRuns, 2, "第二次自动压缩发生");
  assert.equal(st.baselinePromptTokens, 10000);
  assert.equal(appends.length, 2);
  const second = appends[1];
  assert.equal(second.data.source.form, "digest");
  assert.equal(second.opts.surfaceOp.op, "replace");
  assert.deepEqual(second.opts.surfaceOp, { op: "replace", startSeq: 3, endSeq: 9 }, "中段从 u2(seq3) 到 a4(seq9)");
  assert.deepEqual(second.data.source.covers, { startSeq: 3, endSeq: 9 }, "digest.covers 落进 digest 消息的 source.covers");
  assert.match(second.data.content[0].text, /covers="3-9"/, "digest 头里也写了覆盖区间（模型可回查）");
  assert.equal(second.opts.sourceEventSeqs.includes(7), false, "上一条 digest(seq7) 被当已折叠边界保护，不再纳入中段");
  assert.deepEqual(second.opts.sourceEventSeqs, [3, 4, 5, 6, 8, 9]);
  assert.equal(st.lastOutcome.covers.startSeq, 3);
  assert.equal(st.lastOutcome.covers.endSeq, 9);
  const surface2 = session.deriveMessages();
  assert.equal(surface2.length, 7, "sys + 旧 digest + 新 digest + 4 条尾部");
  assert.equal(surface2[0], sys);
  assert.equal(surface2[1], appends[0].data, "第一条 digest 原位保留（每段只摘一次）");
  assert.equal(surface2[2], second.data, "新 digest 紧跟在旧 digest 之后");
  assert.deepEqual(surface2.slice(3).map((m) => m.id), ["m-u5", "m-a5", "m-u6", "m-a6"]);
  assert.equal(surface2[surface2.length - 1], a6);
});

test("幂等：surface 里已有同 hash 的 digest → 不再替换（不重复 append、不重复计一次压缩）", async () => {
  const home = homeWith(POLICY_ON);
  // 构造一个“表面里已经躺着一条 digest”的会话：它的文本 == 本次对中段事件算出来的 digest 文本
  //   surface = [sys, D, u2, a2, u3, a3, u4, a4]，真 user 轮 u2/u3/u4 → keep 2 → 中段 = [D, u2, a2]
  const dEventSeq = 1;
  const u2e = { type: "user/message", seq: 2, data: u2 };
  const a2e = { type: "assistant/message", seq: 3, data: { message: a2 } };
  const wouldBe = compressSession({ events: [u2e, a2e], graph: null, episode: "ep-abcdefgh", budgetTokens: 1000, now: 1_800_000_000_000 });
  const D = renderDigestMessage(wouldBe);
  assert.equal(digestHash(renderDigestText(wouldBe)), D.source.digestHash, "构造的 D 就是 hook 对同一中段事件会算出的那条 digest");

  const messages = [sys, D, u2, a2, u3, a3, { role: "user", id: "m-u4", content: [{ type: "text", text: "第四轮" }], source: { kind: "user" } }, { role: "assistant", id: "m-a4", content: [{ type: "text", text: "ok" }], source: { kind: "model" } }];
  const { run, session, appends } = makeHandler({ home, usage: { pressureTokens: 7000, contextWindow: 20000 }, messages });
  // 把 seq1 的“digest 事件”换成本测试构造的那条（fakeSession 用 messages 里的同一对象作为 data）
  assert.equal(session.eventAt(dEventSeq).data.id, D.id);
  const before = session.deriveMessages();
  const r = await run();
  assert.equal(r.out, r.decision);
  assert.equal(appends.length, 0, "同 hash 已在 surface → 不再 append");
  assert.deepEqual(session.deriveMessages(), before, "surface 没变");
  const st = loadAutoState(home, SID);
  assert.equal(st.autoRuns, 0, "没有计一次压缩");
  assert.equal(st.stepsSinceLast, 1);
});

test("digest 为空（中段里没有真人 user、没有 failure）→ 不替换，记一次 no-benefit", async () => {
  const home = homeWith(POLICY_ON);
  const inj = { role: "user", id: "inj-1", content: [{ type: "text", text: "[runtime-context] 注入" }], source: { kind: "runtime-context" } };
  const messages = [sys, inj, a1, u2, a2, u3, a3];
  const { run, session, appends } = makeHandler({ home, usage: { pressureTokens: 7000, contextWindow: 20000 }, messages });
  const before = session.deriveMessages();
  const r = await run();
  assert.equal(r.out, r.decision);
  assert.equal(appends.length, 0, "空 digest 不压：不能用一个空头把中段整段丢掉");
  assert.deepEqual(session.deriveMessages(), before);
  const st = loadAutoState(home, SID);
  assert.equal(st.autoRuns, 1);
  assert.equal(st.lastOutcome.reason, "digest-empty");
  assert.equal(st.consecutiveNoBenefit, 1);
});

test("决策是 reject 时原样返回；netSaving 不够时不改 surface 但记一次无收益", async () => {
  const home = homeWith(POLICY_ON);
  const { run, session, appends } = makeHandler({ home, usage: { pressureTokens: 8000, contextWindow: 20000 } });
  const before = session.deriveMessages();
  const r = await run({ kind: "reject" });
  assert.equal(r.out, r.decision);
  assert.equal(appends.length, 0);
  assert.equal(fs.existsSync(autoStatePath(home, SID)), false);

  // 小窗口 + 中段很小 → 净省不够（removed − digest < 1000）
  const small = fs.mkdtempSync(path.join(os.tmpdir(), "cmc-hook-small-"));
  fs.writeFileSync(path.join(small, "context-forge.json"), JSON.stringify({ version: 1, selection: { ...DEFAULT_SELECTION }, autoPolicy: POLICY_ON }));
  const tinyMsg = [
    sys,
    { role: "user", id: "t-u1", content: [{ type: "text", text: "短" }], source: { kind: "user" } },
    { role: "assistant", id: "t-a1", content: [{ type: "text", text: "短" }], source: { kind: "model" } },
    u2, a2, u3, a3,
  ];
  const tiny = makeHandler({ home: small, usage: { pressureTokens: 800, contextWindow: 2000 }, messages: tinyMsg });
  const beforeTiny = tiny.session.deriveMessages();
  const out = await tiny.run();
  assert.equal(out.out, out.decision, "不净省 → decision 原样");
  assert.equal(tiny.appends.length, 0, "不净省 → 不改 surface");
  assert.deepEqual(tiny.session.deriveMessages(), beforeTiny);
  const st = loadAutoState(small, SID);
  assert.equal(st.autoRuns, 1);
  assert.equal(st.lastOutcome.benefit, false);
  assert.equal(st.lastOutcome.reason, "not-enough-net-saving");
  assert.equal(st.consecutiveNoBenefit, 1);
  assert.equal(session.deriveMessages().length, before.length);
});

test("model 算法不进自动通道：usesModel=true 的压缩算法在默认策略下不跑", async () => {
  const home = homeWith(POLICY_ON);
  let called = 0;
  const fake = {
    id: "fake-model",
    version: 1,
    title: "会调模型的假压缩",
    deterministic: false,
    usesModel: true,
    run: () => {
      called += 1;
      return {};
    },
  };
  // 直接用注册表 + 覆盖选择文件里的 id
  const reg = { select: (kind, id) => (kind === "compression" ? fake : REGISTRY.select(kind, id)), get: REGISTRY.get, list: REGISTRY.list };
  fs.writeFileSync(path.join(home, "context-forge.json"), JSON.stringify({ version: 1, selection: { compression: "fake-model", memory: "lexical-claim-recall" }, autoPolicy: POLICY_ON }));
  const { run, session, appends } = makeHandler({ home, usage: { pressureTokens: 8000, contextWindow: 20000 }, registry: reg });
  const before = session.deriveMessages();
  const r = await run();
  assert.equal(r.out, r.decision);
  assert.equal(called, 0);
  assert.equal(appends.length, 0);
  assert.deepEqual(session.deriveMessages(), before);
  const st = loadAutoState(home, SID);
  assert.equal(st.autoRuns, 0);
  assert.equal(st.stepsSinceLast, 1);
  assert.equal(st.lastDecision.reason, "model-algorithm-not-allowed", "A3：没跑也要有每会话理由");
});

test("每压缩算法的增长闸接进钩子：autoTrigger.growthFloorTokens=500 时 grown 900 能过闸（全局闸 1000 会拦）", async () => {
  // (a) 对照：默认算法（不带自带增长闸）→ 策略闸 min(40000, 20000×5%)=1000 > 900 → 不压
  const homeA = homeWith(POLICY_ON);
  const a = makeHandler({ home: homeA, usage: { pressureTokens: 7000, contextWindow: 20000 } });
  await a.run(); // 第 1 次：autoRuns 1，baseline 8000
  assert.equal(a.appends.length, 1);
  a.setUsage({ pressureTokens: 7900, contextWindow: 20000 }); // grown 900（基线 7000）
  // 推 3 轮新内容：增量 fold 之后中段（digest 之后）才有东西可压
  const LONG2 = "第二轮追加的背景资料：接口要幂等，不要改 examples/。".repeat(200);
  const LONG3 = "第二轮补充的说明：先写失败用例再修。".repeat(200);
  const u4 = { role: "user", id: "m-u4", content: [{ type: "text", text: LONG2 }], source: { kind: "user" } };
  const a4 = { role: "assistant", id: "m-a4", content: [{ type: "text", text: LONG3 }], source: { kind: "model" } };
  const u5 = { role: "user", id: "m-u5", content: [{ type: "text", text: "第四轮：继续。" }], source: { kind: "user" } };
  const a5 = { role: "assistant", id: "m-a5", content: [{ type: "text", text: "好。" }], source: { kind: "model" } };
  const u6 = { role: "user", id: "m-u6", content: [{ type: "text", text: "第五轮：收尾。" }], source: { kind: "user" } };
  const a6 = { role: "assistant", id: "m-a6", content: [{ type: "text", text: "收到。" }], source: { kind: "model" } };
  for (const m of [u4, a4, u5, a5, u6, a6]) a.session.push(m);
  for (let i = 0; i < 5; i += 1) await a.run(); // 步数 1..5：前 4 步冷却，第 5 步看增长闸
  let st = loadAutoState(homeA, SID);
  assert.equal(st.autoRuns, 1, "策略闸 1000：900 不够，不压");
  assert.equal(st.stepsSinceLast, 5);
  assert.equal(a.appends.length, 1);

  // (b) 换成声明了 autoTrigger.growthFloorTokens: 500 的压缩算法 → 同一个 900 过闸
  const homeB = homeWith(POLICY_ON);
  const ffe = REGISTRY.select("compression", "failure-first-extractive");
  const fast = { ...ffe, autoTrigger: { growthFloorTokens: 500 } };
  const reg = { select: (kind, id) => (kind === "compression" ? fast : REGISTRY.select(kind, id)), get: REGISTRY.get, list: REGISTRY.list };
  const b = makeHandler({ home: homeB, usage: { pressureTokens: 7000, contextWindow: 20000 }, registry: reg });
  await b.run();
  assert.equal(b.appends.length, 1);
  b.setUsage({ pressureTokens: 7900, contextWindow: 20000 }); // grown 900
  // 与 (a) 同一批新内容（同一个 session 形状）：增量 fold 之后中段 = [u2,a2,u3,a3,u4,a4]
  for (const m of [u4, a4, u5, a5, u6, a6]) b.session.push(m);
  for (let i = 0; i < 5; i += 1) await b.run();
  st = loadAutoState(homeB, SID);
  assert.equal(st.autoRuns, 2, "算法自带 500：grown 900 ≥ 500 → 过了增长闸，真的压了第二次");
  assert.equal(b.appends.length, 2, "第二次 replace 落盘");
  assert.equal(st.consecutiveNoBenefit, 0);
  assert.equal(st.lastOutcome.benefit, true);
  assert.deepEqual(b.appends[1].data.source.covers, { startSeq: 3, endSeq: 9 });
  assert.equal(b.appends[1].opts.sourceEventSeqs.includes(7), false, "第一条 digest 不进第二次中段");
});

test("v1.6 兼容：旧提供方不返回 covers → 宿主按将要替换的区间补上；covers 与区间不符 → 不压、记 covers-mismatch", async () => {
  const home = homeWith(POLICY_ON);
  const ffe = REGISTRY.select("compression", "failure-first-extractive");
  const legacyRun = (s) => { const d = ffe.run(s); delete d.covers; return d; };
  const regNo = { select: (kind, id) => (kind === "compression" ? { ...ffe, run: legacyRun } : REGISTRY.select(kind, id)), get: REGISTRY.get, list: REGISTRY.list };
  const a = makeHandler({ home, usage: { pressureTokens: 7000, contextWindow: 20000 }, registry: regNo });
  const r = await a.run();
  assert.equal(r.out, r.decision);
  assert.equal(a.appends.length, 1);
  assert.deepEqual(a.appends[0].data.source.covers, { startSeq: 1, endSeq: 2 }, "宿主补 covers = plan 的边界");
  assert.match(a.appends[0].data.content[0].text, /covers="1-2"/);
  assert.equal(loadAutoState(home, SID).lastOutcome.benefit, true);

  const home2 = homeWith(POLICY_ON);
  const wrong = { ...ffe, run: (s) => ({ ...ffe.run(s), covers: { startSeq: 1, endSeq: 99 } }) };
  const regBad = { select: (kind, id) => (kind === "compression" ? wrong : REGISTRY.select(kind, id)), get: REGISTRY.get, list: REGISTRY.list };
  const b = makeHandler({ home: home2, usage: { pressureTokens: 7000, contextWindow: 20000 }, registry: regBad });
  const r2 = await b.run();
  assert.equal(r2.out, r2.decision);
  assert.equal(b.appends.length, 0, "covers 不符不改 surface");
  const st = loadAutoState(home2, SID);
  assert.equal(st.autoRuns, 1);
  assert.equal(st.lastOutcome.reason, "covers-mismatch");
  assert.equal(st.lastOutcome.benefit, false);
  assert.equal(st.consecutiveNoBenefit, 1);
});

test("v1.9.6：surface 顺序 ≠ seq 数值顺序（先前 replace 的检查点节点后面跟着更早 append 的节点）→ covers 按 seq 跨度校验，照样能压", async () => {
  const home = homeWith(POLICY_ON);
  const u4 = { role: "user", id: "m-u4", content: [{ type: "text", text: "第四轮：收尾。" }], source: { kind: "user" } };
  const a4 = { role: "assistant", id: "m-a4", content: [{ type: "text", text: "好。" }], source: { kind: "model" } };
  const s = makeSession(baseMessages()); // seq 0=sys,1=u1,2=a1,3=u2,4=a2,5=u3,6=a3
  // 宿主先前做过一次原生 compaction：一个 compact-checkpoint（user/message）replace 掉 seq 1..2。
  // 之后 nodes = [0, 7, 3, 4, 5, 6]：7 是新的 replace 节点，后面跟着 seq 更小的 3/4/5/6。
  const checkpoint = {
    role: "user", id: "m-ckpt",
    content: [{ type: "text", text: LONG.repeat(2) }],
    source: { kind: "compact-checkpoint", compactionId: "c-1" },
  };
  s.session.append("user/message", checkpoint, { surfaceOp: { op: "replace", startSeq: 1, endSeq: 2 }, sourceEventSeqs: [1, 2] });
  s.session.push(u4); // seq 8
  s.session.push(a4); // seq 9
  assert.deepEqual(s.session.surface.nodes, [0, 7, 3, 4, 5, 6, 8, 9], "surface 顺序：7(replace) 之后是更早的 3/4/5/6");

  const before = s.appends.length;
  const { run } = makeHandler({ home, usage: { pressureTokens: 7000, contextWindow: 20000 }, session: s.session });
  const { out, decision } = await run();
  assert.equal(out, decision);
  assert.equal(s.appends.length, before + 1, "covers 不再误报，digest 落盘");

  const { type, data: digestMsg, opts } = s.appends[s.appends.length - 1];
  assert.equal(type, "user/message");
  assert.equal(digestMsg.source.form, "digest");
  // 中段 = 检查点(seq7) + u2(seq3) + a2(seq4)；surface 边界仍是 7..4（surfaceOp 用位置，不是数值区间）
  assert.deepEqual(opts.surfaceOp, { op: "replace", startSeq: 7, endSeq: 4 });
  assert.deepEqual(opts.sourceEventSeqs, [7, 3, 4]);
  // covers = 被摘事件的 seq 数值跨度 min..max，而不是 surface 首尾节点
  assert.deepEqual(digestMsg.source.covers, { startSeq: 3, endSeq: 7 });
  assert.match(digestMsg.content[0].text, /covers="3-7"/);
  assert.deepEqual(s.session.surface.nodes, [0, 10, 5, 6, 8, 9], "新 digest 原位落在检查点的位置");
  const st = loadAutoState(home, SID);
  assert.equal(st.autoRuns, 1);
  assert.equal(st.lastOutcome.benefit, true);
  assert.equal(st.lastOutcome.reason, undefined, "不再是 covers-mismatch");
});

test("v1.6-c：auto-hook 会 await generative 的 async run；概括句（非 quoted）的 digest 能落地", async () => {
  const home = homeWith(POLICY_ON);
  const ffe = REGISTRY.select("compression", "failure-first-extractive");
  const gen = {
    ...ffe, mode: "generative", deterministic: false, guarantees: ["user"],
    run: async (s) => ({
      algorithm: "m-gen", version: 1, episode: s.episode, budgetTokens: s.budgetTokens, tokensEstimate: 20, mode: "generative",
      covers: { startSeq: 1, endSeq: 2 },
      items: [{ seq: 1, role: "user", text: "概括：第一轮要求不动 app/ 与 examples/", reason: "paraphrase" }],
      dropped: { failures: [], users: [], count: 0 },
    }),
  };
  const reg = { select: (kind, id) => (kind === "compression" ? gen : REGISTRY.select(kind, id)), get: REGISTRY.get, list: REGISTRY.list };
  const { run, appends } = makeHandler({ home, usage: { pressureTokens: 7000, contextWindow: 20000 }, registry: reg });
  const r = await run();
  assert.equal(r.out, r.decision);
  assert.equal(appends.length, 1, "async generative digest 被 await 后落盘");
  assert.equal(appends[0].data.source.form, "digest");
  assert.match(appends[0].data.content[0].text, /概括：第一轮要求不动/);
  assert.deepEqual(appends[0].data.source.covers, { startSeq: 1, endSeq: 2 });
  const st = loadAutoState(home, SID);
  assert.equal(st.autoRuns, 1);
  assert.equal(st.lastOutcome.benefit, true);
});

/** C1：生成式 / usesModel 压缩器的假 digest（概括句，非逐字）。 */
function fakeGenerativeDigest(s) {
  return {
    algorithm: "fake-model",
    version: 1,
    episode: s.episode,
    budgetTokens: s.budgetTokens,
    tokensEstimate: 20,
    mode: "generative",
    covers: { startSeq: 1, endSeq: 2 },
    items: [{ seq: 1, role: "user", text: "概括：第一轮要求不动 app/ 与 examples/", reason: "paraphrase" }],
    dropped: { failures: [], users: [], count: 0 },
  };
}

function modelHome(policy) {
  const home = homeWith(policy);
  fs.writeFileSync(path.join(home, "context-forge.json"), JSON.stringify({
    version: 1,
    selection: { compression: "fake-model", memory: "lexical-claim-recall" },
    autoPolicy: { ...DEFAULT_AUTO_POLICY, ...policy },
  }));
  return home;
}

function modelRegistry(run) {
  const ffe = REGISTRY.select("compression", "failure-first-extractive");
  const model = { ...ffe, id: "fake-model", title: "调模型的生成压缩", deterministic: false, usesModel: true, mode: "generative", run };
  return {
    model,
    reg: {
      select: (kind, id) => (kind === "compression" ? model : REGISTRY.select(kind, id)),
      get: (kind, id) => (kind === "compression" && id === "fake-model" ? model : REGISTRY.get(kind, id)),
      list: REGISTRY.list,
    },
  };
}

test("C1：modelAlgorithmsAllowed=true → usesModel 生成式压缩器在自动通道真的运行；signal 传入；lastDecision=compressed", async () => {
  const home = modelHome({ enabled: true, modelAlgorithmsAllowed: true, timeoutMs: 500 });
  let calls = 0;
  let sawSignal = false;
  const { reg } = modelRegistry(async (s) => {
    calls += 1;
    sawSignal = s.signal instanceof AbortSignal;
    return fakeGenerativeDigest(s);
  });
  const { run, appends } = makeHandler({ home, usage: { pressureTokens: 7000, contextWindow: 20000 }, registry: reg });
  const r = await run();
  assert.equal(r.out, r.decision);
  assert.equal(calls, 1, "模型压缩器被调用一次");
  assert.equal(sawSignal, true, "run 收到 AbortSignal");
  assert.equal(appends.length, 1, "生成式 digest 落盘");
  assert.match(appends[0].data.content[0].text, /概括：第一轮要求不动/);
  const st = loadAutoState(home, SID);
  assert.equal(st.autoRuns, 1);
  assert.equal(st.lastDecision.reason, "compressed");
  assert.equal(st.lastDecision.mode, "generative");
  assert.equal(st.lastOutcome.benefit, true);
});

test("C1：timeoutMs 真执行 —— 模型超时不改 surface，lastDecision/lastOutcome 记 timeout；抛错记 algorithm-error", async () => {
  const home = modelHome({ enabled: true, modelAlgorithmsAllowed: true, timeoutMs: 25 });
  const { reg } = modelRegistry((s) => new Promise((resolve) => {
    const t = setTimeout(() => resolve(fakeGenerativeDigest(s)), 400);
    if (s.signal) s.signal.addEventListener("abort", () => clearTimeout(t));
  }));
  const a = makeHandler({ home, usage: { pressureTokens: 7000, contextWindow: 20000 }, registry: reg });
  const before = a.session.deriveMessages();
  const r = await a.run();
  assert.equal(r.out, r.decision, "超时也原样返回 decision");
  assert.equal(a.appends.length, 0, "超时不改 surface");
  assert.deepEqual(a.session.deriveMessages(), before);
  const st = loadAutoState(home, SID);
  assert.equal(st.lastDecision.reason, "timeout");
  assert.equal(st.lastOutcome.reason, "timeout");
  assert.equal(st.lastOutcome.benefit, false);
  assert.equal(st.autoRuns, 1);

  const home2 = modelHome({ enabled: true, modelAlgorithmsAllowed: true, timeoutMs: 500 });
  const { reg: reg2 } = modelRegistry(async () => { throw new Error("model boom"); });
  const b = makeHandler({ home: home2, usage: { pressureTokens: 7000, contextWindow: 20000 }, registry: reg2 });
  await b.run();
  assert.equal(b.appends.length, 0);
  const st2 = loadAutoState(home2, SID);
  assert.equal(st2.lastDecision.reason, "algorithm-error");
  assert.match(String(st2.lastDecision.error), /model boom/);
  assert.equal(st2.lastOutcome.reason, "algorithm-error");
});

test("C1：手动 compressNow 不受 autoPolicy.enabled / modelAlgorithmsAllowed 限制；写 lastManualOutcome；工具包装可用", async () => {
  const home = modelHome({ enabled: false, modelAlgorithmsAllowed: false, timeoutMs: 500 });
  let calls = 0;
  const { reg } = modelRegistry(async (s) => {
    calls += 1;
    return fakeGenerativeDigest(s);
  });
  const { handler, session, appends } = makeHandler({ home, usage: { pressureTokens: 7000, contextWindow: 20000 }, registry: reg });

  // 自动通道被关：跑 pre-step 不压
  const auto = await handler({ agent: { id: SID, session } }, async () => ({ kind: "enter", messages: [] }));
  assert.ok(auto && auto.kind === "enter");
  assert.equal(appends.length, 0);

  const out = await handler.compressNow({ agent: { id: SID, session } });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(calls, 1);
  assert.equal(out.mode, "generative");
  assert.equal(out.algorithm, "fake-model");
  assert.equal(appends.length, 1, "手动触发替换了 surface");
  const st = loadAutoState(home, SID);
  assert.equal(st.lastManualOutcome.ok, true);
  assert.equal(st.lastManualOutcome.algorithm, "fake-model");
  assert.equal(st.lastManualOutcome.mode, "generative");
  assert.equal(st.stepsSinceLast, 0, "自动通道没跑过，步数仍 0");

  const tool = createCompressTool({ autoPreStep: handler });
  assert.equal(tool.name, "context_compress_now");
  const again = await tool.execute({}, { agent: { id: SID, session } });
  assert.equal(again.ok, false, "已无可压中段 → 不压");
  assert.equal(appends.length, 1);
});
