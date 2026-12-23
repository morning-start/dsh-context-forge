import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { renderDigestText, renderDigestMessage, digestHash, hasDigestMessage, DIGEST_SOURCE_KIND } from "@morning-start/dsh-context-forge-core/contract/digest-message.mjs";
import { selectReplaceRange, middleTokens, digestBudgetTokens, netSaving, applyReplacement, isToolMessage, messageText, isUserTurnStart } from "@morning-start/dsh-context-forge-core/contract/auto-range.mjs";
import { initialState, autoStatePath as statePath, autoStateDir, loadAutoState, saveAutoState, tickStep, observeUsage, applyRunOutcome, pruneAutoStates } from "../plugin/auto-state.mjs";

const digest = {
  algorithm: "failure-first-extractive",
  version: 1,
  episode: "ep-02cd0466",
  budgetTokens: 500,
  tokensEstimate: 231,
  items: [
    { seq: 14, role: "user", reason: "recent-user", text: "这个服务要上生产了：现在只有 /health 直接返回 ok" },
    { seq: 67, role: "failure", reason: "failure:e12", text: "INFO: Could not find files for the given pattern(s)." },
    { seq: 104, role: "failure", reason: "failure:e18", text: "error: Failed to download `annotated-doc==0.0.6`" },
  ],
  dropped: { failures: [], users: [], count: 0 },
};

test("digest 消息：逐字行 + 头尾标签 + 头里的 kept/dropped", () => {
  const text = renderDigestText(digest);
  const lines = text.split("\n");
  assert.match(lines[0], /^<auto-digest alg="failure-first-extractive" v="1" episode="ep-02cd0466" kept="3" dropped="0"/);
  assert.equal(lines[1], "[seq 14 · user] 这个服务要上生产了：现在只有 /health 直接返回 ok");
  assert.equal(lines[2], "[seq 67 · failure] INFO: Could not find files for the given pattern(s).");
  assert.equal(lines.at(-1), "</auto-digest>");
  assert.equal(lines.length, 5);
});

test("digest 消息：形状（role/source/content/id）与幂等 hash", () => {
  const m = renderDigestMessage(digest, { id: "fixed-id" });
  assert.equal(m.role, "user");
  assert.equal(m.id, "fixed-id");
  assert.equal(m.content.length, 1);
  assert.equal(m.content[0].type, "text");
  assert.equal(m.content[0].text, renderDigestText(digest));
  assert.equal(m.source.kind, DIGEST_SOURCE_KIND);
  assert.equal(m.source.form, "digest");
  assert.equal(m.source.algorithm, "failure-first-extractive");
  assert.equal(m.source.episode, "ep-02cd0466");
  assert.equal(m.source.kept, 3);
  assert.equal(m.source.digestHash, digestHash(renderDigestText(digest)));
  assert.match(m.source.digestHash, /^[0-9a-f]{16}$/);

  const m2 = renderDigestMessage(digest); // 新 id 但 hash 相同
  assert.notEqual(m2.id, m.id);
  assert.equal(m2.source.digestHash, m.source.digestHash);
  const changed = { ...digest, items: digest.items.slice(0, 2) };
  assert.notEqual(renderDigestMessage(changed).source.digestHash, m.source.digestHash);

  assert.equal(hasDigestMessage([{ role: "system" }, m], m.source.digestHash), true);
  assert.equal(hasDigestMessage([m], "0000000000000000"), false);
  assert.equal(hasDigestMessage([], m.source.digestHash), false);
});

const sys = { role: "system", content: "you are" };
const u1 = { role: "user", content: "第一轮目标：不要动 app/" };
const a1 = { role: "assistant", content: "好的" };
const u2 = { role: "user", content: "第二轮补充" };
const a2 = { role: "assistant", content: "收到" };
const u3 = { role: "user", content: "第三轮：再加一个接口" };
const a3 = { role: "assistant", content: "在做" };

test("selectReplaceRange：头保护 system，尾保护最近 2 轮，中间全部可压；H/T 用原对象", () => {
  const messages = [sys, u1, a1, u2, a2, u3, a3];
  const r = selectReplaceRange(messages, { keepRecentTurns: 2 });
  assert.equal(r.ok, true);
  assert.deepEqual(r.head, [sys]);
  assert.deepEqual(r.middle, [u1, a1]);
  assert.deepEqual(r.tail, [u2, a2, u3, a3]);
  assert.equal(r.head[0], sys);
  assert.equal(r.tail[0], u2, "尾保护保持原对象引用");
  assert.equal(r.middle[0], u1);
});

test("selectReplaceRange：可压中段为空 → nothing-to-compress；keepRecentTurns=0 时全压尾部以外", () => {
  const short = [sys, u1, a1];
  const r = selectReplaceRange(short, { keepRecentTurns: 2 });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "nothing-to-compress");
  assert.deepEqual(r.middle, []);

  const all = selectReplaceRange([sys, u1, a1], { keepRecentTurns: 0 });
  assert.equal(all.ok, true, "keepRecentTurns=0 ⇒ 头保护之后全部可压");
  assert.deepEqual(all.middle, [u1, a1]);
  assert.deepEqual(all.tail, []);
});

test("selectReplaceRange：工具配对原子——T 的开头若是工具结果，往前挪到调用方", () => {
  const assistantTool = { role: "assistant", content: [{ type: "tool-call", id: "c1" }] };
  const toolResult = { role: "tool", content: [{ type: "tool-result", id: "c1" }, { type: "text", text: "boom" }] };
  const x1 = { role: "assistant", content: "x1" };
  const messages = [sys, a1, assistantTool, toolResult, x1, a2];
  const r = selectReplaceRange(messages, { keepRecentTurns: 2, tailProtectMessages: 3 });
  assert.equal(r.ok, true);
  assert.equal(r.tail[0], assistantTool, "工具调用与结果整对进 T");
  assert.equal(r.tail[1], toolResult);
  assert.deepEqual(r.middle, [a1]);
  assert.equal(isToolMessage(toolResult), true);
  assert.equal(isToolMessage(assistantTool), false);
  assert.equal(messageText(toolResult), "boom");
});

test("可压中段估算 + digest 预算 + 净省门槛（2% 窗口 / 1000 取大）", () => {
  assert.equal(middleTokens([{ role: "user", content: "123456" }]), 2);
  assert.equal(middleTokens([]), 0);
  assert.equal(digestBudgetTokens(1_000_000), 2000);
  assert.equal(digestBudgetTokens(100_000), 2000);
  assert.equal(digestBudgetTokens(20_000), 1000);
  assert.equal(digestBudgetTokens(2_000), 200);
  assert.equal(digestBudgetTokens(undefined), 200);

  assert.equal(netSaving({ removedTokens: 50000, digestTokens: 500, windowTokens: 1_000_000 }).ok, true);
  assert.equal(netSaving({ removedTokens: 50000, digestTokens: 500, windowTokens: 1_000_000 }).droppedTokens, 49500);
  assert.equal(netSaving({ removedTokens: 5000, digestTokens: 100, windowTokens: 1_000_000 }).ok, false, "低于 2% 窗口");
  assert.equal(netSaving({ removedTokens: 3000, digestTokens: 200, windowTokens: 100_000 }).ok, true);
  assert.equal(netSaving({ removedTokens: 1000, digestTokens: 100, windowTokens: 1_000 }).ok, false, "低于 1000 tokens");
  assert.equal(netSaving({ removedTokens: 300, digestTokens: 500, windowTokens: 1000 }).ok, false, "净省为负");
});

test("applyReplacement：H + digest + T；middle 不在结果里；H/T 引用不变", () => {
  const messages = [sys, u1, a1, u2, a2];
  const r = selectReplaceRange(messages, { keepRecentTurns: 1 });
  const m = renderDigestMessage(digest);
  const next = applyReplacement(r, m);
  assert.equal(next[0], sys);
  assert.equal(next[1], m);
  assert.equal(next[2], u2);
  assert.equal(next[3], a2);
  assert.equal(next.includes(u1), false);
  assert.equal(next.includes(a1), false);
  assert.equal(next.length, 4);
});

test("auto-state：sidecar 读写往返；缺失/坏文件 → 全新状态；文件名被消毒", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "cmc-auto-"));
  const sid = "session/weird:*id";
  assert.equal(statePath(home, sid).startsWith(autoStateDir(home)), true);
  assert.equal(path.basename(statePath(home, sid)).includes("/"), false);
  assert.match(path.basename(statePath(home, sid)), /\.json$/);

  const fresh = loadAutoState(home, sid);
  assert.deepEqual(fresh, initialState(sid));
  assert.equal(fresh.autoRuns, 0);
  assert.equal(fresh.stepsSinceLast, 0);

  const s1 = { ...initialState(sid), autoRuns: 2, stepsSinceLast: 3, tokensGrownSinceLast: 12000, baselinePromptTokens: 350000, windowTokens: 1000000, lastDigestHash: "abc" };
  const file = saveAutoState(home, sid, s1);
  assert.ok(fs.existsSync(file));
  assert.deepEqual(loadAutoState(home, sid), s1);

  fs.writeFileSync(file, "{broken json");
  assert.deepEqual(loadAutoState(home, sid), initialState(sid), "坏文件当全新状态，不抛");
  fs.writeFileSync(file, JSON.stringify({ version: 99, sessionId: sid }));
  assert.deepEqual(loadAutoState(home, sid), initialState(sid), "版本/会话不匹配 → 全新");
});

test("auto-state：tickStep / observeUsage / applyRunOutcome / 挂起", () => {
  const sid = "s1";
  let s = initialState(sid);
  s = tickStep(s);
  s = tickStep(s);
  assert.equal(s.stepsSinceLast, 2);
  assert.equal(observeUsage(s, 123456, 1_000_000).tokensGrownSinceLast, 0, "没有基线时增长为 0");
  assert.equal(observeUsage(s, 123456, 1_000_000).windowTokens, 1_000_000);

  s = applyRunOutcome(s, { benefit: true, promptTokens: 350000, now: 1000, digestHash: "h1" });
  assert.equal(s.autoRuns, 1);
  assert.equal(s.stepsSinceLast, 0);
  assert.equal(s.consecutiveNoBenefit, 0);
  assert.equal(s.baselinePromptTokens, 350000);
  assert.equal(s.lastDigestHash, "h1");
  assert.equal(s.lastRunAt, 1000);

  s = observeUsage(s, 400000, 1_000_000);
  assert.equal(s.tokensGrownSinceLast, 50000);
  s = observeUsage(s, 300000, 1_000_000);
  assert.equal(s.tokensGrownSinceLast, 0, "倒退截为 0");

  s = applyRunOutcome(s, { benefit: false, promptTokens: 400000, now: 2000 });
  assert.equal(s.consecutiveNoBenefit, 1);
  assert.equal(s.autoRuns, 2);
  s = applyRunOutcome(s, { benefit: false, now: 3000 });
  assert.equal(s.consecutiveNoBenefit, 2, "连续两次无收益 → 交给 shouldAutoCompress 判 suspended-no-benefit");
  assert.equal(s.baselinePromptTokens, 400000, "没给 promptTokens 时保留上次 baseline");
  s = applyRunOutcome(s, { benefit: true, now: 4000 });
  assert.equal(s.consecutiveNoBenefit, 0);
});

test("auto-state：pruneAutoStates 按 mtime 清 14 天前的；新鲜的不动", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "cmc-prune-"));
  const old = statePath(home, "old-one");
  const fresh = statePath(home, "fresh-one");
  saveAutoState(home, "old-one", initialState("old-one"));
  saveAutoState(home, "fresh-one", initialState("fresh-one"));
  const oldTime = new Date(Date.now() - 20 * 24 * 60 * 60 * 1000);
  fs.utimesSync(old, oldTime, oldTime);
  const removed = pruneAutoStates(home, { now: Date.now() });
  assert.equal(removed, 1);
  assert.equal(fs.existsSync(old), false);
  assert.equal(fs.existsSync(fresh), true);
  assert.equal(pruneAutoStates(path.join(home, "no-such-home")), 0);
});
test("selectReplaceRange：turn 起点只认真 user —— 宿主注入的 user/message（source.kind≠user）不占 keepRecentTurns", () => {
  const inj = (kind, id) => ({ role: "user", id, content: [{ type: "text", text: `[${kind}] 注入上下文` }], source: { kind } });
  const i1 = inj("runtime-context", "i1");
  const i2 = inj("skill-catalog", "i2");
  const i3 = inj("time-context", "i3");
  const i4 = inj("model-selection", "i4");
  // 实机形状：真 user 轮 3 个（u1/u2/u3），中间夹着 4 条注入的 user 消息
  const messages = [sys, u1, i1, i2, i3, a1, u2, i4, a2, u3, a3];
  assert.equal(isUserTurnStart(u1), true, "没有 source 的旧消息/测试消息按 user 算");
  assert.equal(isUserTurnStart(i1), false);
  assert.equal(isUserTurnStart(a1), false);
  const r = selectReplaceRange(messages, { keepRecentTurns: 2 });
  assert.equal(r.ok, true);
  assert.equal(r.tail[0], u2, "最近 2 个真 user 轮 = u2/u3；注入不把 T 顶掉");
  assert.deepEqual(r.tail.slice(1), [i4, a2, u3, a3]);
  assert.deepEqual(r.middle, [u1, i1, i2, i3, a1], "注入上下文留在可压中段里，不会被当成轮次保护");
  assert.equal(r.head[0], sys);
});

test("digest 消息 v1.6：有 covers 时文本头写 covers=\"14-104\"、source.covers 同步；没有 covers 时文本不变", () => {
  const withCovers = { ...digest, covers: { startSeq: 14, endSeq: 104 } };
  const text = renderDigestText(withCovers);
  assert.match(text.split("\n")[0], /covers="14-104">$/);
  const m = renderDigestMessage(withCovers);
  assert.deepEqual(m.source.covers, { startSeq: 14, endSeq: 104 });
  assert.equal(renderDigestText(digest).includes("covers="), false, "旧 digest 文本不变");
  assert.equal(renderDigestMessage(digest).source.covers, undefined);
});
