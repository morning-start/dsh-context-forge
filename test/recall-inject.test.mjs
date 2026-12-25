import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  createRecallInjector,
  recallOnce,
  readRecallPolicy,
  readLastRecall,
  lastUserQuery,
  buildRecallMessage,
  recallStatePath,
  DEFAULT_RECALL_POLICY,
} from "../plugin/recall-inject.mjs";
import { createClaimStore, readClaimsFromStore } from "../plugin/claim-store.mjs";
import { REGISTRY } from "../algorithms/index.mjs";
import { memoryStoreRoot } from "../plugin/memory-store.mjs";

const SID = "session-aaaa1111-bbbb-cccc-dddd-eeeeeeeeeeee";
const SCOPE = "w:d:/work/demo";
const tmpHome = () => fs.mkdtempSync(path.join(os.tmpdir(), "forge-recall-"));

function writeCfg(home, { memory = "lexical-claim-recall", recall, selectionMissing = false } = {}) {
  const obj = { version: 1 };
  if (!selectionMissing) obj.selection = { compression: "failure-first-extractive", memory, extraction: "user-constraint-extractive" };
  if (recall !== undefined) obj.recall = recall;
  fs.writeFileSync(path.join(home, "context-forge.json"), JSON.stringify(obj));
}

function seedClaims(home, claims) {
  const root = memoryStoreRoot(home);
  const store = createClaimStore({ root });
  store.ensureDirs();
  store.putMany("claims", claims, { at: 1 });
  store.writeManifest(2);
  return root;
}

function claim(over = {}) {
  return {
    id: "x-aaaaaaaaaaaaaaaa",
    kind: "rule",
    scopeKey: SCOPE,
    state: "observed",
    text: "提交前必须跑测试。",
    support: [{ episode: "ep-12345678", seq: 9, quote: "提交前必须跑测试。" }],
    ...over,
  };
}

const userMsg = (text) => ({ role: "user", source: { kind: "user" }, content: [{ type: "text", text }] });
const payloadOf = (session, messages) => ({ agent: { id: SID, session }, messages });
const sessionOf = (cwd) => ({ id: SID, header: { cwd } });
const enter = (messages) => ({ kind: "enter", messages: messages.slice() });

test("recall-policy：默认开 / 300 tokens / 5 条 / 每会话每 claim 一次；partial 合并；坏类型回默认", () => {
  const home = tmpHome();
  assert.deepEqual(readRecallPolicy(home), DEFAULT_RECALL_POLICY);
  assert.equal(DEFAULT_RECALL_POLICY.enabled, true);
  writeCfg(home, { recall: { limit: 2, enabled: false } });
  assert.deepEqual(readRecallPolicy(home), { enabled: false, budgetTokens: 300, limit: 2, perClaimOnce: true, pinnedEnabled: true, pinnedBudgetTokens: 200, pinnedLimit: 5 });
  writeCfg(home, { recall: { budgetTokens: -5, limit: "x", perClaimOnce: "yes" } });
  assert.deepEqual(readRecallPolicy(home), DEFAULT_RECALL_POLICY);
  fs.rmSync(home, { recursive: true, force: true });
});

test("lastUserQuery：取最后一条真人 user 文本（content 数组或字符串）；跳过 digest/recall/runtime-context/assistant", () => {
  assert.equal(lastUserQuery([userMsg("提交前必须跑测试吗？")]), "提交前必须跑测试吗？");
  assert.equal(lastUserQuery([{ role: "user", content: "第一句" }, userMsg("第二句")]), "第二句");
  assert.equal(
    lastUserQuery([
      userMsg("真人问题"),
      { role: "user", source: { kind: "runtime-context" }, content: [{ type: "text", text: "runtime" }] },
      { role: "user", source: { kind: "dsh-context-forge", form: "digest" }, content: [{ type: "text", text: "digest" }] },
      { role: "user", source: { kind: "dsh-context-forge", form: "recall" }, content: [{ type: "text", text: "recall" }] },
      { role: "assistant", content: [{ type: "text", text: "assistant" }] },
    ]),
    "真人问题",
  );
  assert.equal(lastUserQuery([{ role: "user", content: [{ type: "text", text: "   " }] }]), "");
  assert.equal(lastUserQuery(null), "");
});

test("recall-inject：pre-step 注入带出处的 user 消息（选 LCR，scope 可见性生效，预算内）；第二次同 claim 不再注入", async () => {
  const home = tmpHome();
  writeCfg(home, {});
  seedClaims(home, [
    claim({ _store: { recordedBy: { algorithm: "user-constraint-extractive", version: "1.0.0", at: 123 } } }),
    claim({ id: "x-bbbbbbbbbbbbbbbb", text: "别的项目规则：提交前必须跑测试。", scopeKey: "w:d:/work/other" }),
    claim({ id: "x-cccccccccccccccc", text: "提交前必须跑测试（已失效）。", state: "invalidated" }),
    claim({ id: "x-dddddddddddddddd", text: "全局：提交前必须跑测试。", scopeKey: "u:owner" }),
  ]);
  const inject = createRecallInjector({ home, registry: REGISTRY });
  const session = sessionOf("D:/work/demo");
  const payload = payloadOf(session, [userMsg("提交前必须跑测试吗？")]);
  const decision = enter(payload.messages);
  const out = await inject(payload, async () => decision);
  assert.notEqual(out, decision);
  assert.equal(out.messages.length, 2);
  const injected = out.messages[1];
  assert.equal(injected.role, "user");
  assert.equal(injected.source.kind, "dsh-context-forge");
  assert.equal(injected.source.form, "recall");
  assert.equal(injected.source.algorithm, "lexical-claim-recall");
  assert.equal(injected.source.scopeKey, SCOPE);
  const text = injected.content[0].text;
  assert.match(text, /context-forge · 长期记忆召回 · lexical-claim-recall/);
  assert.match(text, /- \[rule\] 提交前必须跑测试。 — \(ep-12345678 seq 9\)/);
  assert.match(text, /记录算法：user-constraint-extractive/, "召回行标注记录这条记忆的提取算法");
  assert.doesNotMatch(text, /别的项目规则/, "跨工作区不可见");
  assert.doesNotMatch(text, /已失效/, "invalidated 不召回");
  assert.match(text, /全局：提交前必须跑测试。/, "u: 全局对 w: 可见");
  assert.deepEqual([...injected.source.claimIds].sort(), ["x-aaaaaaaaaaaaaaaa", "x-dddddddddddddddd"].sort());
  assert.equal(decision.messages.length, 1, "原 decision 数组没被改（不可变）");

  const st = JSON.parse(fs.readFileSync(recallStatePath(home, SID), "utf8"));
  assert.deepEqual([...st.injected].sort(), ["x-aaaaaaaaaaaaaaaa", "x-dddddddddddddddd"].sort());
  assert.equal(st.last.hits, 2, "A3：每会话也记最近一次召回结果");
  assert.equal(st.last.skipped, null);
  assert.equal(st.last.sessionId, SID);
  const last = readLastRecall(home);
  assert.equal(last.ok, true);
  assert.equal(last.hits, 2);
  assert.equal(last.scopeKey, SCOPE);
  assert.equal(last.query, "提交前必须跑测试吗？");
  assert.equal(last.algorithm, "lexical-claim-recall");
  assert.equal(typeof last.elapsedMs, "number");

  // 第二次同一问题：这两条已注入过 → 不再追加（状态里其余 claim 不同 scope/不可召回 → 0 命中）
  const out2 = await inject(payload, async () => decision);
  assert.equal(out2.messages.length, 1, "已注入的 claim 不重复注入");
  const last2 = readLastRecall(home);
  assert.equal(last2.hits, 0);

  // perClaimOnce:false → 再注入一次
  writeCfg(home, { recall: { perClaimOnce: false } });
  const out3 = await inject(payload, async () => decision);
  assert.equal(out3.messages.length, 2, "perClaimOnce:false 时允许重复");
  fs.rmSync(home, { recursive: true, force: true });
});

test("recall-inject：缺失/关闭/无 cwd/空库/无命中 都原样返回 decision；默认选择 RPR 也能召回（validateRecall 通过）", async () => {
  const home = tmpHome();
  const inject = createRecallInjector({ home, registry: REGISTRY });
  const session = sessionOf("D:/work/demo");
  const payload = payloadOf(session, [userMsg("提交前必须跑测试吗？")]);
  const decision = enter(payload.messages);

  // 没库：跳过
  const a = await inject(payload, async () => decision);
  assert.deepEqual(a, decision);
  assert.equal(readLastRecall(home).skipped, "no-store");

  // 建库但没有命中词
  seedClaims(home, [claim({ text: "部署脚本在 windows 上要用 powershell。", support: [{ episode: "ep-12345678", seq: 9, quote: "部署脚本在 windows 上要用 powershell。" }] })]);
  const b = await inject(payload, async () => decision);
  assert.deepEqual(b, decision);
  assert.equal(readLastRecall(home).hits, 0);

  // 关闭
  writeCfg(home, { recall: { enabled: false } });
  const c = await inject(payload, async () => decision);
  assert.deepEqual(c, decision);

  // 无 cwd → 不召回（绝不无 scope 过滤）
  writeCfg(home, {});
  const noScopePayload = payloadOf({ id: SID, header: {} }, [userMsg("提交前必须跑测试吗？")]);
  const d = await inject(noScopePayload, async () => decision);
  assert.deepEqual(d, decision);
  assert.equal(readLastRecall(home).skipped, "no-scope");

  // 选 RPR：rule 也能命中，validateRecall 通过
  writeCfg(home, { memory: "rule-recency-recall" });
  seedClaims(home, [claim({ id: "x-eeeeeeeeeeeeeeee" })]);
  const e = await inject(payload, async () => enter(payload.messages));
  assert.equal(e.messages.length, 2, "RPR 也能召回并注入");
  assert.match(e.messages[1].content[0].text, /rule-recency-recall/);
  assert.equal(readLastRecall(home).algorithm, "rule-recency-recall");

  // 非 enter → 透传
  const rejected = { kind: "reject" };
  const f = await inject(payload, async () => rejected);
  assert.deepEqual(f, rejected);

  // next() 抛错 → 原样抛给宿主（不吞）
  await assert.rejects(() => inject(payload, async () => { throw new Error("host boom"); }), /host boom/);
  fs.rmSync(home, { recursive: true, force: true });
});

test("recallOnce：无库/空库/被全部注入过 的 skipped 原因；buildRecallMessage 形状与 digest 同构", async () => {
  const home = tmpHome();
  writeCfg(home, {});
  const r0 = await recallOnce({ home, registry: REGISTRY, query: "测试", scopeKey: SCOPE, now: 1 });
  assert.equal(r0.ok, false);
  assert.equal(r0.skipped, "no-store");

  seedClaims(home, [claim()]);
  const r1 = await recallOnce({ home, registry: REGISTRY, query: "提交前必须跑测试", scopeKey: SCOPE, now: 2 });
  assert.equal(r1.ok, true);
  assert.equal(r1.hits.length, 1);
  const r2 = await recallOnce({ home, registry: REGISTRY, query: "提交前必须跑测试", scopeKey: SCOPE, now: 3, injectedIds: ["x-aaaaaaaaaaaaaaaa"] });
  assert.equal(r2.skipped, "all-injected");
  assert.equal((await recallOnce({ home, registry: REGISTRY, query: "", scopeKey: SCOPE, now: 4 })).skipped, "no-query");
  assert.equal((await recallOnce({ home, registry: REGISTRY, query: "测试", scopeKey: null, now: 5 })).skipped, "no-scope");

  const msg = buildRecallMessage(r1.result, { scopeKey: SCOPE, id: "fixed-id" });
  assert.equal(msg.id, "fixed-id");
  assert.equal(msg.role, "user");
  assert.equal(msg.source.form, "recall");
  assert.equal(msg.source.kind, "dsh-context-forge");
  assert.equal(msg.source.claimIds[0], "x-aaaaaaaaaaaaaaaa");
  assert.deepEqual(readClaimsFromStore(memoryStoreRoot(home)).claims.length, 1);
  fs.rmSync(home, { recursive: true, force: true });
});
