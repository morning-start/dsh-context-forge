import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { fileExistsPreconditionOk, baseDirFromScope, checkClaimValidity } from "../plugin/claim-validity.mjs";
import { createClaimStore } from "../plugin/claim-store.mjs";
import { memoryStoreRoot, withStoreLock, writeClaimsToStore, STORE_LOCK_FILE } from "../plugin/memory-store.mjs";
import { recallOnce } from "../plugin/recall-inject.mjs";
import { workspaceScopeKey } from "@morning-start/dsh-context-forge-sdk/contract/scope.mjs";
import { REGISTRY } from "../algorithms/index.mjs";

const tmpDir = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function claim(over = {}) {
  const id = over.id ?? "x-valid00000000001";
  const text = over.text ?? "alpha 规则";
  return {
    id,
    kind: "rule",
    scopeKey: over.scopeKey ?? "w:e:/work/demo",
    state: "observed",
    text,
    support: [{ episode: "ep-12345678", seq: 9, quote: text }],
    ...over,
  };
}

test("fileExistsPreconditionOk：方向感知（expect exists/missing）、旧记录推断、无法核验放行、非 file-exists 不动", () => {
  const base = tmpDir("forge-pv-");
  fs.writeFileSync(path.join(base, "here.txt"), "x");
  const pc = (value) => [{ check: "file-exists", value }];
  assert.equal(fileExistsPreconditionOk(claim({ preconditions: pc("here.txt"), validity: { type: "file", value: "here.txt", expect: "exists" } }), { baseDir: base }), true);
  assert.equal(fileExistsPreconditionOk(claim({ preconditions: pc("nope.txt"), validity: { type: "file", value: "nope.txt", expect: "exists" } }), { baseDir: base }), false);
  assert.equal(fileExistsPreconditionOk(claim({ preconditions: pc("nope.txt"), validity: { type: "file", value: "nope.txt", expect: "missing" } }), { baseDir: base }), true);
  assert.equal(fileExistsPreconditionOk(claim({ preconditions: pc("here.txt"), validity: { type: "file", value: "here.txt", expect: "missing" } }), { baseDir: base }), false);
  // 旧记录：没有 expect、validity.value === precondition.value ⇒ 按 missing
  assert.equal(fileExistsPreconditionOk(claim({ preconditions: pc("nope.txt"), validity: { type: "file", value: "nope.txt" } }), { baseDir: base }), true);
  assert.equal(fileExistsPreconditionOk(claim({ preconditions: pc("here.txt"), validity: { type: "file", value: "here.txt" } }), { baseDir: base }), false);
  // 旧记录：validity.value 不等于 precondition.value ⇒ 按 exists
  assert.equal(fileExistsPreconditionOk(claim({ preconditions: pc("here.txt"), validity: { type: "file", value: "other.txt" } }), { baseDir: base }), true);
  assert.equal(fileExistsPreconditionOk(claim({ preconditions: pc("nope.txt"), validity: { type: "file", value: "other.txt" } }), { baseDir: base }), false);
  // 无法核验 ⇒ 放行；非 file-exists ⇒ 不动
  assert.equal(fileExistsPreconditionOk(claim({ preconditions: pc("nope.txt") }), { baseDir: null }), true);
  assert.equal(fileExistsPreconditionOk(claim({ preconditions: [{ check: "step-range", value: "1-2" }] }), { baseDir: base }), true);
  assert.equal(fileExistsPreconditionOk(claim({}), { baseDir: base }), true);
  assert.equal(baseDirFromScope("w:e:/work/demo"), "e:/work/demo");
  assert.equal(baseDirFromScope("u:owner"), null);
  assert.equal(baseDirFromScope(""), null);
  fs.rmSync(base, { recursive: true, force: true });
});

test("checkClaimValidity：validity=file 可在没有 precondition 时生效；commit/version 走注入 checker；无 checker 放行", () => {
  const base = tmpDir("forge-cv-");
  fs.writeFileSync(path.join(base, "here.txt"), "x");
  // type=file，但没有 file-exists precondition
  assert.equal(checkClaimValidity(claim({ validity: { type: "file", value: "here.txt", expect: "exists" } }), { baseDir: base }), true);
  assert.equal(checkClaimValidity(claim({ validity: { type: "file", value: "nope.txt", expect: "exists" } }), { baseDir: base }), false);
  assert.equal(checkClaimValidity(claim({ validity: { type: "file", value: "nope.txt", expect: "missing" } }), { baseDir: base }), true);
  // commit/version 没有 validator：无法核验 → 放行
  assert.equal(checkClaimValidity(claim({ validity: { type: "commit", value: "abc123" } }), { baseDir: base }), true);
  // 注入 checker 后生效（false / {ok:false} / {valid:false} 都算失效）
  const validators = {
    commit: (_claim, ctx) => ctx.validity.value === "abc123",
    version: () => ({ valid: false, reason: "version mismatch" }),
  };
  assert.equal(checkClaimValidity(claim({ validity: { type: "commit", value: "abc123" } }), { baseDir: base, validators }), true);
  assert.equal(checkClaimValidity(claim({ validity: { type: "commit", value: "deadbeef" } }), { baseDir: base, validators }), false);
  assert.equal(checkClaimValidity(claim({ validity: { type: "version", value: "2" } }), { baseDir: base, validators }), false);
  // checker 抛错 → 无法核验放行
  assert.equal(checkClaimValidity(claim({ validity: { type: "commit", value: "abc123" } }), { baseDir: base, validators: { commit: () => { throw new Error("git unavailable"); } } }), true);
  fs.rmSync(base, { recursive: true, force: true });
});

test("B2 召回期生效：expect=exists 的文件消失后不再召回；expect=missing 的文件出现后不再召回；旧记录按同一口径", async () => {
  const home = tmpDir("forge-pv-home-");
  const dir = tmpDir("forge-pv-cwd-");
  const scope = workspaceScopeKey(dir);
  fs.writeFileSync(path.join(dir, "present.txt"), "x");
  fs.writeFileSync(path.join(dir, "will-appear.txt"), "x");
  const claims = [
    claim({ id: "x-1000000000000001", text: "alpha 必须保留 present", preconditions: [{ check: "file-exists", value: "present.txt" }], validity: { type: "file", value: "present.txt", expect: "exists" } }),
    claim({ id: "x-1000000000000002", text: "alpha missing 事实", preconditions: [{ check: "file-exists", value: "later.txt" }], validity: { type: "file", value: "later.txt", expect: "missing" } }),
    claim({ id: "x-1000000000000003", text: "alpha gone 文件已不在", preconditions: [{ check: "file-exists", value: "gone.txt" }], validity: { type: "file", value: "gone.txt", expect: "exists" } }),
    claim({ id: "x-1000000000000004", text: "alpha 旧记录", preconditions: [{ check: "file-exists", value: "will-appear.txt" }], validity: { type: "file", value: "will-appear.txt" } }),
  ].map((c) => ({ ...c, scopeKey: scope }));
  const store = createClaimStore({ root: memoryStoreRoot(home) });
  store.ensureDirs();
  store.putMany("claims", claims, { at: 1 });
  store.writeManifest(2);

  // 第一轮：present 在；later 不存在（missing 成立）；gone 不存在（exists 不成立→不可用）；will-appear 在且旧记录按 missing→不可用
  let r = await recallOnce({ home, registry: REGISTRY, query: "alpha", scopeKey: scope, now: 10 });
  assert.equal(r.ok, true, JSON.stringify(r));
  let ids = (r.hits ?? []).map((h) => h.claimId).sort();
  assert.deepEqual(ids, ["x-1000000000000001", "x-1000000000000002"]);

  fs.rmSync(path.join(dir, "present.txt"));
  fs.writeFileSync(path.join(dir, "later.txt"), "x");
  fs.writeFileSync(path.join(dir, "gone.txt"), "x");
  fs.rmSync(path.join(dir, "will-appear.txt"));
  // 第二轮：present 没了→不可用；later 出现→missing 不成立→不可用；gone 在→可用；will-appear 没了且旧记录按 missing→可用
  r = await recallOnce({ home, registry: REGISTRY, query: "alpha", scopeKey: scope, now: 11 });
  ids = (r.hits ?? []).map((h) => h.claimId).sort();
  assert.deepEqual(ids, ["x-1000000000000003", "x-1000000000000004"]);

  // 全部不可用 → skipped no-usable-claims（不是报错）
  fs.rmSync(path.join(dir, "gone.txt"));
  fs.writeFileSync(path.join(dir, "will-appear.txt"), "x");
  r = await recallOnce({ home, registry: REGISTRY, query: "alpha", scopeKey: scope, now: 12 });
  assert.equal(r.ok, true);
  assert.equal(r.skipped, "no-usable-claims");
  assert.equal(r.hits.length, 0);
  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(dir, { recursive: true, force: true });
});

test("B2 写锁：fresh 锁被占用 → store/busy；陈旧锁被清理后可拿；退出一定删锁", async () => {
  const root = tmpDir("forge-lock-");
  const lockPath = path.join(root, STORE_LOCK_FILE);
  fs.writeFileSync(lockPath, "held");
  await assert.rejects(
    () => withStoreLock(root, async () => "should-not-run", { timeoutMs: 40, staleMs: 60000, sleep: sleep }),
    (e) => e.code === "store/busy",
  );
  assert.equal(fs.existsSync(lockPath), true, "超时不能误删别人的锁");
  fs.rmSync(lockPath, { force: true });

  // 陈旧锁：mtime 回退 > staleMs → 被清掉并拿到
  fs.writeFileSync(lockPath, "stale");
  const old = new Date(Date.now() - 60_000);
  fs.utimesSync(lockPath, old, old);
  const got = await withStoreLock(root, async () => "held", { timeoutMs: 100, staleMs: 1000, sleep: sleep });
  assert.equal(got, "held");
  assert.equal(fs.existsSync(lockPath), false, "退出后锁被删");

  // fn 抛错也要释放锁
  await assert.rejects(() => withStoreLock(root, async () => { throw new Error("boom"); }), /boom/);
  assert.equal(fs.existsSync(lockPath), false);
  fs.rmSync(root, { recursive: true, force: true });
});

test("B2 并发写库：两个 writeClaimsToStore 并发都成功且 verify ok（锁串行化）；锁文件不残留", async () => {
  const home = tmpDir("forge-lock-home-");
  const storeRoot = memoryStoreRoot(home);
  const a = claim({ id: "x-2000000000000001", text: "并发 A" });
  const b = claim({ id: "x-2000000000000002", text: "并发 B" });
  const [r1, r2] = await Promise.all([
    writeClaimsToStore({ storeRoot, claims: [a], at: 100 }),
    writeClaimsToStore({ storeRoot, claims: [b], at: 100 }),
  ]);
  assert.equal(r1.ok, true, JSON.stringify(r1));
  assert.equal(r2.ok, true, JSON.stringify(r2));
  const store = createClaimStore({ root: storeRoot });
  assert.equal(store.verify().ok, true);
  assert.deepEqual(store.list("claims").map((x) => x.id).sort(), [a.id, b.id]);
  assert.equal(fs.existsSync(path.join(storeRoot, STORE_LOCK_FILE)), false, "锁不残留");
  fs.rmSync(home, { recursive: true, force: true });
});
