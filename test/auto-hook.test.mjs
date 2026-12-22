import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { createAutoPreStep, readAutoPolicy, readSelection } from "../plugin/auto-hook.mjs";
import { loadAutoState, autoStatePath } from "../plugin/auto-state.mjs";
import { REGISTRY, DEFAULT_SELECTION } from "../algorithms/index.mjs";
import { DEFAULT_AUTO_POLICY } from "../contract/auto.mjs";
import { renderDigestMessage, renderDigestText } from "../contract/digest-message.mjs";

const POLICY_ON = { ...DEFAULT_AUTO_POLICY, enabled: true };
const SID = "session-abcdefgh-1111-2222-3333-444455556666";

function homeWith(autoPolicy) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "cmc-hook-"));
  fs.writeFileSync(
    path.join(home, "compress-memory-container.json"),
    JSON.stringify({ version: 1, selection: { ...DEFAULT_SELECTION }, ...(autoPolicy ? { autoPolicy } : {}) }, null, 2),
  );
  return home;
}

const LONG = "第一轮目标：不要动 app/ 下的任务，也不要改 examples/。".repeat(120); // ~ 2400+ 字 → 中段估算 > 1000 tokens
const sys = { role: "system", content: [{ type: "text", text: "sys prompt" }] };
const u1 = { role: "user", id: "m-u1", content: [{ type: "text", text: LONG }] };
const a1 = { role: "assistant", id: "m-a1", content: [{ type: "text", text: "收到，先看配置。".repeat(200) }] };
const u2 = { role: "user", id: "m-u2", content: [{ type: "text", text: "第二轮：再加一个接口。" }] };
const a2 = { role: "assistant", id: "m-a2", content: [{ type: "text", text: "好的。" }] };
const u3 = { role: "user", id: "m-u3", content: [{ type: "text", text: "第三轮：补测试。" }] };
const a3 = { role: "assistant", id: "m-a3", content: [{ type: "text", text: "在做。" }] };
const baseMessages = () => [sys, u1, a1, u2, a2, u3, a3];
const events = () => [
  { type: "user/message", seq: 1, time: 1, data: { content: [{ type: "text", text: LONG }], source: { kind: "user" } } },
  { type: "user/message", seq: 2, time: 2, data: { content: [{ type: "text", text: "第二轮：再加一个接口。" }], source: { kind: "user" } } },
  { type: "user/message", seq: 3, time: 3, data: { content: [{ type: "text", text: "第三轮：补测试。" }], source: { kind: "user" } } },
];

function makeHandler({ home, usage, evs = events(), registry = REGISTRY }) {
  const session = { id: SID, snapshotEvents: () => evs };
  const ctx = { get: (k) => (k === "tokenMeter" ? { contextPressure: () => usage } : undefined) };
  const handler = createAutoPreStep({ home, registry, ctx, now: () => 1_800_000_000_000 });
  const run = async (messages, nextDecision) => {
    const payload = { agent: { id: SID, session }, messages, turn: 1, step: 1, signal: null };
    return handler(payload, async () => nextDecision ?? { kind: "enter", messages });
  };
  return { handler, run, session };
}

test("readAutoPolicy / readSelection：没有配置 → 默认关闭、默认选择", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "cmc-nocfg-"));
  assert.equal(readAutoPolicy(home).enabled, false);
  assert.deepEqual(readSelection(home, REGISTRY), { ...DEFAULT_SELECTION });
  fs.writeFileSync(path.join(home, "compress-memory-container.json"), "{broken");
  assert.equal(readAutoPolicy(home).enabled, false);
  assert.deepEqual(readSelection(home, REGISTRY), { ...DEFAULT_SELECTION });
});

test("策略关（默认）→ 原样返回同一个 messages 数组，不写任何状态文件", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "cmc-hook-off-"));
  const { run } = makeHandler({ home, usage: { pressureTokens: 8000, contextWindow: 20000 } });
  const messages = baseMessages();
  const out = await run(messages, { kind: "enter", messages });
  assert.equal(out.messages, messages, "关着时连数组都不换");
  assert.equal(fs.existsSync(autoStatePath(home, SID)), false, "关着不记账");
});

test("usage 读不到（contextPressure 返回 {}）→ 不压、不猜、不写状态", async () => {
  const home = homeWith(POLICY_ON);
  const { run } = makeHandler({ home, usage: {} });
  const messages = baseMessages();
  const out = await run(messages);
  assert.equal(out.messages, messages);
  assert.equal(fs.existsSync(autoStatePath(home, SID)), false);
});

test("happy path：usage 0.40 ≥ 35% → 历史中段换成一条 digest；H/T 引用不变；sidecar 记账", async () => {
  const home = homeWith(POLICY_ON);
  const { run } = makeHandler({ home, usage: { pressureTokens: 7000, contextWindow: 20000 } }); // 0.35 → 丢完 ~0.27 ≤ 0.30
  const messages = baseMessages();
  const out = await run(messages);
  assert.equal(out.kind, "enter");
  assert.equal(out.messages.length, 6, "1 头部 + 1 digest + 4 尾部");
  assert.equal(out.messages[0], sys);
  const digestMsg = out.messages[1];
  assert.equal(digestMsg.role, "user");
  assert.equal(digestMsg.source.form, "digest");
  assert.equal(digestMsg.source.algorithm, "failure-first-extractive");
  assert.match(digestMsg.source.digestHash, /^[0-9a-f]{16}$/);
  assert.equal(out.messages[2], u2, "尾部用原对象");
  assert.equal(out.messages[3], a2);
  assert.equal(out.messages[4], u3);
  assert.equal(out.messages[5], a3);
  assert.equal(out.messages.includes(u1), false);
  assert.equal(out.messages.includes(a1), false);
  assert.match(digestMsg.content[0].text, /<auto-digest alg="failure-first-extractive"/);
  assert.match(digestMsg.content[0].text, /\[seq 2 · user\] 第二轮：再加一个接口。/);
  assert.equal(JSON.stringify(out.messages).includes("第一轮目标"), false, "被压掉的中段不进结果");

  const st = loadAutoState(home, SID);
  assert.equal(st.autoRuns, 1);
  assert.equal(st.stepsSinceLast, 0);
  assert.equal(st.baselinePromptTokens, 7000);
  assert.equal(st.windowTokens, 20000);
  assert.equal(st.consecutiveNoBenefit, 0);
  assert.equal(st.lastDigestHash, digestMsg.source.digestHash);
  assert.equal(st.lastOutcome.benefit, true);
  assert.ok(st.lastOutcome.droppedTokens > 1000);
});

test("增长闸：第一次之后同水位只涨 100 tokens → 不压、stepsSinceLast 增加；涨够（≥ 1000）且步数够 → 再压", async () => {
  const home = homeWith(POLICY_ON);
  const { run } = makeHandler({ home, usage: { pressureTokens: 8000, contextWindow: 20000 } });
  await run(baseMessages()); // 第 1 次：autoRuns=1 baseline=8000

  // 第 2 次：prompt 8100 → grown 100 < floor=min(40000, 5%×20000=1000)
  const { run: run2 } = makeHandler({ home, usage: { pressureTokens: 8100, contextWindow: 20000 } });
  const out2 = await run2(baseMessages());
  assert.equal(out2.messages[0], sys);
  assert.equal(out2.messages[1], u1, "没压：messages 原样");
  assert.equal(out2.messages.some((m) => m.source?.form === "digest"), false);
  let st = loadAutoState(home, SID);
  assert.equal(st.autoRuns, 1);
  assert.equal(st.stepsSinceLast, 1);
  assert.equal(st.tokensGrownSinceLast, 100);

  // 再空走 4 步（步数到 5）仍不压
  for (let i = 0; i < 4; i += 1) await run2(baseMessages());
  st = loadAutoState(home, SID);
  assert.equal(st.stepsSinceLast, 5);
  assert.equal(st.autoRuns, 1);

  // 涨到 10000（grown 2000 ≥ 1000）且步数够 → 压（此时 0.50 ≥ 硬顶 0.50 → 硬顶放行）
  const { run: run3 } = makeHandler({ home, usage: { pressureTokens: 10000, contextWindow: 20000 } });
  const out3 = await run3(baseMessages());
  assert.equal(out3.messages[1].source.form, "digest");
  st = loadAutoState(home, SID);
  assert.equal(st.autoRuns, 2);
  assert.equal(st.baselinePromptTokens, 10000);
});

test("幂等：messages 里已有同 hash 的 digest → 不再替换（不重复注入）", async () => {
  const home = homeWith(POLICY_ON);
  const first = makeHandler({ home, usage: { pressureTokens: 8000, contextWindow: 20000 } });
  const out = await first.run(baseMessages());
  const withDigest = out.messages;
  // 下一次 pre-step 的消息由宿主派生，假定已经带着上次的 digest
  const second = makeHandler({ home, usage: { pressureTokens: 8000, contextWindow: 20000 } });
  const out2 = await second.run(withDigest);
  assert.equal(out2.messages, withDigest, "原样返回同数组");
  const st = loadAutoState(home, SID);
  assert.equal(st.autoRuns, 1, "没有重复计一次压缩");
});

test("决策是 reject 时原样返回；netSaving 不够时原样返回但记一次无收益", async () => {
  const home = homeWith(POLICY_ON);
  const { run } = makeHandler({ home, usage: { pressureTokens: 8000, contextWindow: 20000 } });
  const rejected = await run(baseMessages(), { kind: "reject" });
  assert.deepEqual(rejected, { kind: "reject" });
  assert.equal(fs.existsSync(autoStatePath(home, SID)), false);

  // 小窗口 + 中段很小 → 净省不够（removed − digest < 1000）
  const small = fs.mkdtempSync(path.join(os.tmpdir(), "cmc-hook-small-"));
  fs.writeFileSync(path.join(small, "compress-memory-container.json"), JSON.stringify({ version: 1, selection: { ...DEFAULT_SELECTION }, autoPolicy: POLICY_ON }));
  const tiny = makeHandler({ home: small, usage: { pressureTokens: 800, contextWindow: 2000 } });
  const msgs = [sys, { role: "user", content: "短" }, { role: "assistant", content: "短" }, u2, a2, u3, a3];
  const out = await tiny.run(msgs);
  assert.equal(out.messages, msgs, "不净省 → messages 原样");
  const st = loadAutoState(small, SID);
  assert.equal(st.autoRuns, 1);
  assert.equal(st.lastOutcome.benefit, false);
  assert.equal(st.consecutiveNoBenefit, 1);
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
  fs.writeFileSync(path.join(home, "compress-memory-container.json"), JSON.stringify({ version: 1, selection: { compression: "fake-model", memory: "lexical-claim-recall" }, autoPolicy: POLICY_ON }));
  const { run } = makeHandler({ home, usage: { pressureTokens: 8000, contextWindow: 20000 }, registry: reg });
  const messages = baseMessages();
  const out = await run(messages);
  assert.equal(out.messages, messages);
  assert.equal(called, 0);
  const st = loadAutoState(home, SID);
  assert.equal(st.autoRuns, 0);
  assert.equal(st.stepsSinceLast, 1);
});