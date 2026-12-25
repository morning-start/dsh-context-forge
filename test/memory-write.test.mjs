import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { reconcileClaims, textSimilarity } from "@morning-start/dsh-context-forge-sdk/infra/claim-reconcile.mjs";
import { checkClaimValidity, temporalValidity } from "@morning-start/dsh-context-forge-sdk/infra/claim-validity.mjs";
import { validateClaim } from "@morning-start/dsh-context-forge-sdk/contract/validate.mjs";
import { invalidateClaim, supersedeClaim, transitionClaimState } from "@morning-start/dsh-context-forge-sdk/contract/claim-lifecycle.mjs";
import { workspaceScopeKey } from "@morning-start/dsh-context-forge-sdk/contract/scope.mjs";
import { readSessionLog, eventTextsBySeq } from "@morning-start/dsh-context-forge-sdk/contract/session-log.mjs";
import { writeClaimsToStore, writeClaimsToStoreWithReconcile, memoryStoreRoot } from "../plugin/memory-store.mjs";
import { readClaimsFromStore } from "../plugin/claim-store.mjs";
import { consolidateClaims, clusterClaims } from "../plugin/memory-consolidate.mjs";
import { restoreEvent, createRestoreTool } from "../plugin/context-restore.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");
const NOW = 1_800_000_000_000;

function tmpDir(prefix = "forge-next-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function mkClaim(id, text, over = {}) {
  return {
    id,
    kind: "rule",
    scopeKey: "w:e:/a",
    state: "observed",
    text,
    support: [{ episode: "ep-aaaaaaaa", seq: 1, quote: text }],
    ...over,
  };
}

test("reconcile：完全一致 → NOOP；新 support 证据并入旧 claim，recordedBy 不被覆盖", () => {
  const old = mkClaim("c-old", "提交前必须跑测试", { _store: { recordedBy: { algorithm: "user-constraint-extractive", at: 1 } } });
  const incoming = mkClaim("c-new", "提交前必须跑测试", {
    support: [{ episode: "ep-bbbbbbbb", seq: 5, quote: "提交前必须跑测试" }],
    _store: { recordedBy: { algorithm: "user-model-evidence-extraction", at: 2 } },
  });
  const plan = reconcileClaims({ incoming: [incoming], existing: [old], now: NOW });
  assert.equal(plan.operations[0].op, "noop");
  assert.equal(plan.operations[0].targetId, "c-old");
  assert.equal(plan.summary.noop, 1);
  const written = plan.toWrite.find((c) => c.id === "c-old");
  assert.ok(written, "合并了新证据的旧 claim 要落盘");
  assert.equal(written.support.length, 2, "新旧两条 support 都在");
  assert.equal(written._store.recordedBy.algorithm, "user-constraint-extractive", "第一个记录者保留");
  assert.equal(plan.toWrite.some((c) => c.id === "c-new"), false, "不新建重复 claim");
});

test("reconcile：同 kind 词面相似且正文有差异 → UPDATE（旧 claim 失效 + validTo + supersedes 链接）", () => {
  const old = mkClaim("c-old", "提交前必须跑测试");
  const incoming = mkClaim("c-new", "提交前必须跑测试！", {
    support: [{ episode: "ep-bbbbbbbb", seq: 7, quote: "提交前必须跑测试！" }],
  });
  assert.ok(textSimilarity("提交前必须跑测试", "提交前必须跑测试！") >= 0.6);
  const plan = reconcileClaims({ incoming: [incoming], existing: [old], now: NOW });
  assert.equal(plan.operations[0].op, "update");
  assert.equal(plan.operations[0].targetId, "c-old");
  const oldAfter = plan.toWrite.find((c) => c.id === "c-old");
  const newAfter = plan.toWrite.find((c) => c.id === "c-new");
  assert.ok(oldAfter && newAfter);
  assert.equal(oldAfter.state, "invalidated");
  assert.equal(oldAfter._store.supersededBy, "c-new");
  assert.equal(oldAfter.validTo, NOW);
  assert.equal(plan.toWrite.some((c) => c.id === "c-old" && c.validTo === NOW), true);
  assert.deepEqual(newAfter._store.links.map((l) => l.type), ["supersedes"]);
  assert.equal(newAfter.support.length, 2, "新 claim 继承旧证据并保留自己的新证据");
  assert.equal(newAfter._store.reconcile.op, "update");
});

test("reconcile：相似但未到更新阈值 → ADD 并记 related 链接；新 id 直接写入", () => {
  const old = mkClaim("c-old", "提交前必须跑测试");
  const incoming = mkClaim("c-new", "提交前必须跑测试并检查覆盖率");
  const plan = reconcileClaims({ incoming: [incoming], existing: [old], now: NOW });
  assert.equal(plan.operations[0].op, "add");
  const added = plan.toWrite.find((c) => c.id === "c-new");
  assert.ok(added._store.links.some((l) => l.type === "related" && l.claimId === "c-old"));
  assert.equal(plan.toWrite.some((c) => c.id === "c-old" && c.state === "invalidated"), false, "低相似度不失效旧记忆");
});

test("reconcile：显式 DELETE 目标 → 目标失效且不写候选本身；无目标 → NOOP 跳过", () => {
  const old = mkClaim("c-old", "以后不要使用 npm");
  const del = mkClaim("c-del", "已取消：以后不要使用 npm", { op: "delete", targetClaimId: "c-old" });
  const plan = reconcileClaims({ incoming: [del], existing: [old], now: NOW });
  assert.equal(plan.operations[0].op, "delete");
  assert.equal(plan.operations[0].targetId, "c-old");
  const oldAfter = plan.toWrite.find((c) => c.id === "c-old");
  assert.equal(oldAfter.state, "invalidated");
  assert.equal(oldAfter.validTo, NOW);
  assert.equal(plan.toWrite.some((c) => c.id === "c-del"), false);
  const miss = reconcileClaims({ incoming: [mkClaim("c-x", "完全无关", { op: "delete", targetClaimId: "c-ghost" })], existing: [old], now: NOW });
  assert.equal(miss.operations[0].op, "noop");
  assert.equal(miss.skippedNoop, 1);
  assert.equal(miss.operations[0].reason, "delete-target-missing");
});

test("writeClaimsToStoreWithReconcile：重复写幂等；更新版本替代旧版并全部落盘", async () => {
  const root = tmpDir();
  const storeRoot = memoryStoreRoot(root);
  const a = mkClaim("c-1", "提交前必须跑测试", { _store: { recordedBy: { algorithm: "user-constraint-extractive", at: 1 } } });
  const first = await writeClaimsToStoreWithReconcile({ storeRoot, claims: [a], at: 100 });
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(first.written, 1);
  assert.equal(first.summary.add, 1);
  const again = await writeClaimsToStoreWithReconcile({ storeRoot, claims: [a], at: 200 });
  assert.equal(again.ok, true);
  assert.equal(again.written, 0, "完全重复不写盘");
  assert.equal(again.unchanged, 1);
  const updated = mkClaim("c-2", "提交前必须跑测试！", { support: [{ episode: "ep-bbbbbbbb", seq: 2, quote: "提交前必须跑测试！" }] });
  const third = await writeClaimsToStoreWithReconcile({ storeRoot, claims: [updated], at: 300 });
  assert.equal(third.ok, true, JSON.stringify(third));
  assert.equal(third.summary.update, 1);
  assert.equal(third.operations[0].op, "update");
  const loaded = readClaimsFromStore(storeRoot);
  const byId = new Map(loaded.claims.map((c) => [c.id, c]));
  assert.equal(byId.get("c-1").state, "invalidated");
  assert.equal(byId.get("c-1").validTo, 300);
  assert.equal(byId.get("c-2").state, "observed");
  assert.equal(byId.get("c-2")._store.links[0].claimId, "c-1");
  fs.rmSync(root, { recursive: true, force: true });
});

test("双时态 validFrom/validTo：校验形状、召回前按 now 过滤、失效自动收尾、重开自动撤销", () => {
  assert.equal(validateClaim(mkClaim("c-1", "x", { validFrom: "abc" })).ok, false);
  assert.equal(validateClaim(mkClaim("c-1", "x", { validFrom: NOW + 10, validTo: NOW })).ok, false, "validFrom > validTo");
  assert.equal(validateClaim(mkClaim("c-1", "x", { validFrom: 10, validTo: NOW })).ok, true);
  assert.equal(temporalValidity({ validFrom: NOW + 1 }, NOW).ok, false);
  assert.equal(temporalValidity({ validTo: NOW - 1 }, NOW).ok, false);
  assert.equal(temporalValidity({ validFrom: NOW - 1, validTo: NOW + 1 }, NOW).ok, true);
  assert.equal(temporalValidity({}, NOW).ok, true);
  assert.equal(checkClaimValidity(mkClaim("c-1", "x", { validTo: NOW - 1 }), { now: NOW }), false);
  assert.equal(checkClaimValidity(mkClaim("c-1", "x", { validFrom: NOW + 1 }), { now: NOW }), false);
  assert.equal(checkClaimValidity(mkClaim("c-1", "x", { validFrom: NOW - 1, validTo: NOW + 1 }), { now: NOW }), true);

  const invalidated = invalidateClaim(mkClaim("c-2", "y"), { at: NOW, reason: "test" });
  assert.equal(invalidated.ok, true);
  assert.equal(invalidated.claim.state, "invalidated");
  assert.equal(invalidated.claim.validTo, NOW);
  assert.equal(invalidated.claim._store.validToAuto, true);
  const reopened = transitionClaimState(invalidated.claim, "observed", { at: NOW + 1 });
  assert.equal(reopened.ok, true);
  assert.equal("validTo" in reopened.claim, false, "重开时撤掉自动收尾的 validTo");
  const superseded = supersedeClaim(mkClaim("c-3", "z"), { by: "c-4", at: NOW });
  assert.equal(superseded.ok, true);
  assert.equal(superseded.claim.validTo, NOW);
  assert.equal(superseded.claim._store.supersededBy, "c-4");
});

test("整合反思：相近 claim 交给模型合并成候选结论（带 support 并集 + derived_from 链接），重复调用幂等", async () => {
  const home = tmpDir("forge-consolidate-");
  const cwd = tmpDir("forge-cwd-");
  const scopeKey = workspaceScopeKey(cwd);
  const storeRoot = memoryStoreRoot(home);
  const claims = [
    mkClaim("c-a", "提交前必须跑测试", { scopeKey, support: [{ episode: "ep-aaaaaaaa", seq: 1, quote: "提交前必须跑测试" }] }),
    mkClaim("c-b", "提交前必须跑测试并检查覆盖率", { scopeKey, support: [{ episode: "ep-aaaaaaaa", seq: 2, quote: "提交前必须跑测试并检查覆盖率" }] }),
    mkClaim("c-c", "偏好用中文回复", { scopeKey, kind: "preference", support: [{ episode: "ep-aaaaaaaa", seq: 3, quote: "偏好用中文回复" }] }),
  ];
  assert.equal(clusterClaims(claims).length, 1, "同 kind 且相似的两条聚成一组");
  const seeded = await writeClaimsToStore({ storeRoot, claims, at: 100 });
  assert.equal(seeded.ok, true, JSON.stringify(seeded));
  const model = {
    async invoke() {
      return { text: JSON.stringify({ text: "提交前必须跑测试并保证覆盖率" }) };
    },
  };
  const out = await consolidateClaims({ home, scopeKey, model, now: NOW, limit: 5 });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.consolidated, 1);
  assert.equal(out.created[0].fromClaimIds.length, 2);
  assert.equal(out.created[0].supportCount, 2);
  const loaded = readClaimsFromStore(storeRoot);
  const merged = loaded.claims.find((c) => c.id === out.created[0].id);
  assert.ok(merged);
  assert.equal(merged.state, "candidate");
  assert.equal(merged._store.recordedBy.algorithm, "consolidation-reflection");
  assert.equal(merged._store.links.every((l) => l.type === "derived_from"), true);
  assert.equal(merged.support.length, 2);
  assert.equal(loaded.claims.some((c) => c.id === "c-a" && c.state === "observed"), true, "不修改来源状态");

  const second = await consolidateClaims({ home, scopeKey, model, now: NOW + 1, limit: 5 });
  assert.equal(second.ok, true);
  assert.equal(second.consolidated, 0);
  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(cwd, { recursive: true, force: true });
});

test("context_restore：按 episode/seq 从会话日志取回原文；错误给出明确码；工具输出不含 rawEvent", async () => {
  const fixtureLog = path.join(repoRoot, "packages", "sdk", "contract", "fixtures", "sessions", "session-cfaf2ba1-034c-44e0-9e14-5e723c6c13cd", "session.v4.jsonl.zstd");
  const log = readSessionLog(fixtureLog);
  assert.ok(log && log.events.length > 0, "夹具日志可读");
  const bySeq = eventTextsBySeq(log.events);
  const target = log.events.find((e) => (bySeq.get(e.seq) ?? "").trim() !== "");
  assert.ok(target);
  const home = tmpDir("forge-restore-");
  const destDir = path.join(home, "sessions", "test-scope", "session-cfaf2ba1-034c-44e0-9e14-5e723c6c13cd");
  fs.mkdirSync(destDir, { recursive: true });
  fs.copyFileSync(fixtureLog, path.join(destDir, "session.v4.jsonl.zstd"));

  const out = restoreEvent({ home, episode: "ep-cfaf2ba1", seq: target.seq, maxChars: 50 });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.seq, target.seq);
  assert.equal(out.sessionId, "session-cfaf2ba1-034c-44e0-9e14-5e723c6c13cd");
  assert.ok(out.text.length > 0 && out.text.length <= 50);
  assert.equal(bySeq.get(target.seq).startsWith(out.text), true, "返回的是归一化原文的前缀");

  assert.equal(restoreEvent({ home, episode: "bad", seq: 1 }).error.code, "restore/episode");
  assert.equal(restoreEvent({ home, episode: "ep-cfaf2ba1", seq: -1 }).error.code, "restore/seq");
  assert.equal(restoreEvent({ home, episode: "ep-cfaf2ba1", seq: 999999 }).error.code, "restore/not-found");

  const tool = createRestoreTool({ home });
  const result = await tool.execute({ episode: "ep-cfaf2ba1", seq: target.seq, maxChars: 30 });
  assert.equal(result.ok, true);
  assert.equal("rawEvent" in result, false);
  assert.equal(result.text.length <= 30, true);

  fs.rmSync(home, { recursive: true, force: true });
});
