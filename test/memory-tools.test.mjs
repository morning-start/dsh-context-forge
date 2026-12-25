import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { createMemoryTools, searchClaims, markClaimState } from "../plugin/memory-tools.mjs";
import { createClaimStore } from "../plugin/claim-store.mjs";
import { memoryStoreRoot } from "../plugin/memory-store.mjs";
import { recallOnce } from "../plugin/recall-inject.mjs";
import { runMemoryCli, renderMemoryCli } from "../scripts/memory.mjs";
import { workspaceScopeKey } from "@morning-start/dsh-context-forge-sdk/contract/scope.mjs";
import { REGISTRY } from "../algorithms/index.mjs";

const SID = "session-aaaa0000-bbbb-cccc-dddd-eeeeeeeeeeee";
const tmpDir = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

function claim(over = {}) {
  const id = over.id ?? "x-aaaaaaaaaaaaaaaa";
  const text = over.text ?? "提交前必须跑测试。";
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

function seed(home, claims) {
  const store = createClaimStore({ root: memoryStoreRoot(home) });
  store.ensureDirs();
  store.putMany("claims", claims, { at: 1 });
  store.writeManifest(2);
}

test("memory_search：只返回当前 scope 可见的 claims（含已失效）；query/state/limit 生效；无 scope 报错", () => {
  const home = tmpDir("forge-mt-");
  const cwd = tmpDir("forge-cwd-");
  const scope = workspaceScopeKey(cwd);
  seed(home, [
    claim({ id: "x-aaa0000000000001", scopeKey: scope, text: "alpha 规则一", _store: { recordedBy: { algorithm: "user-constraint-extractive", version: "1.0.0", at: 123 } } }),
    claim({ id: "x-aaa0000000000002", scopeKey: scope, text: "alpha 已失效", state: "invalidated" }),
    claim({ id: "x-aaa0000000000003", scopeKey: "w:e:/work/other", text: "alpha 别的项目" }),
    claim({ id: "x-aaa0000000000004", scopeKey: "u:owner", text: "alpha 全局" }),
  ]);

  const all = searchClaims({ home, scopeKey: scope });
  assert.equal(all.ok, true);
  assert.deepEqual(all.claims.map((c) => c.id).sort(), ["x-aaa0000000000001", "x-aaa0000000000002", "x-aaa0000000000004"], "跨 scope 不可见；失效的也能看到");
  assert.deepEqual(all.claims.find((c) => c.id === "x-aaa0000000000001").recordedBy, { algorithm: "user-constraint-extractive", version: "1.0.0", at: 123 });
  assert.equal(all.claims.find((c) => c.id === "x-aaa0000000000002").recordedBy, null, "旧 claim 没有溯源时为 null");
  assert.ok(all.claims.find((c) => c.id === "x-aaa0000000000002").state === "invalidated");

  const onlyInvalid = searchClaims({ home, scopeKey: scope, state: "invalidated" });
  assert.deepEqual(onlyInvalid.claims.map((c) => c.id), ["x-aaa0000000000002"]);
  const limited = searchClaims({ home, scopeKey: scope, query: "ALPHA", limit: 1 });
  assert.equal(limited.matched, 3);
  assert.equal(limited.returned, 1);
  assert.equal(limited.claims.length, 1);
  const none = searchClaims({ home, scopeKey: scope, query: "zzz没有" });
  assert.equal(none.ok, true);
  assert.equal(none.claims.length, 0);
  const noScope = searchClaims({ home, scopeKey: "" });
  assert.equal(noScope.ok, false);
  assert.equal(noScope.error.code, "memory/no-scope");
  fs.rmSync(home, { recursive: true, force: true });
});

test("memory_mark：改 state 落盘并 verify；不可见/不存在/非法 state 拒绝且文件不变；幂等；失效后不再被召回", async () => {
  const home = tmpDir("forge-mt-");
  const cwd = tmpDir("forge-cwd-");
  const scope = workspaceScopeKey(cwd);
  const target = claim({ id: "x-bbb0000000000001", scopeKey: scope, text: "alpha 必须用 pnpm。" });
  const other = claim({ id: "x-bbb0000000000002", scopeKey: "w:e:/work/other", text: "alpha 别的项目" });
  seed(home, [target, other]);
  const claimFile = path.join(memoryStoreRoot(home), "claims", `${target.id}.json`);
  const before = fs.readFileSync(claimFile, "utf8");

  const res = await markClaimState({ home, scopeKey: scope, id: target.id, state: "invalidated", reason: "已过时", now: 10 });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.previousState, "observed");
  assert.equal(res.newState, "invalidated");
  assert.equal(res.verifyOk, true);
  const store = createClaimStore({ root: memoryStoreRoot(home) });
  assert.equal(store.verify().ok, true, "改 state 后 manifest 校验仍通过");
  const saved = JSON.parse(fs.readFileSync(claimFile, "utf8"));
  assert.equal(saved.state, "invalidated");
  assert.equal(saved._store.stateReason, "已过时");

  const without = await recallOnce({ home, registry: REGISTRY, query: "alpha", scopeKey: scope, now: 11 });
  assert.equal(without.ok, true);
  assert.ok((without.hits ?? []).every((h) => h.claimId !== target.id), "invalidated 不再被召回");

  const again = await markClaimState({ home, scopeKey: scope, id: target.id, state: "invalidated" });
  assert.equal(again.ok, true);
  assert.equal(again.changed, false, "同 state 幂等不写盘");

  const beforeOther = fs.readFileSync(path.join(memoryStoreRoot(home), "claims", `${other.id}.json`), "utf8");
  const notVisible = await markClaimState({ home, scopeKey: scope, id: other.id, state: "stale" });
  assert.equal(notVisible.ok, false);
  assert.equal(notVisible.error.code, "memory/not-visible");
  assert.equal(fs.readFileSync(path.join(memoryStoreRoot(home), "claims", `${other.id}.json`), "utf8"), beforeOther, "不可见 claim 文件不被改");
  const notFound = await markClaimState({ home, scopeKey: scope, id: "x-nope", state: "stale" });
  assert.equal(notFound.error.code, "memory/not-found");
  const badState = await markClaimState({ home, scopeKey: scope, id: target.id, state: "gone" });
  assert.equal(badState.error.code, "memory/invalid-state");
  const noScope = await markClaimState({ home, scopeKey: "", id: target.id, state: "stale" });
  assert.equal(noScope.error.code, "memory/no-scope");
  assert.notEqual(fs.readFileSync(claimFile, "utf8"), before, "target 文件已变（state 改了）");

  const revived = await markClaimState({ home, scopeKey: scope, id: target.id, state: "observed", now: 12 });
  assert.equal(revived.ok, true);
  const withBack = await recallOnce({ home, registry: REGISTRY, query: "alpha", scopeKey: scope, now: 13 });
  assert.ok((withBack.hits ?? []).some((h) => h.claimId === target.id), "改回 observed 后可再被召回");
  fs.rmSync(home, { recursive: true, force: true });
});

test("memory 工具：memory_search / memory_mark / lifecycle 工具用 exec.agent.session.header.cwd 取 scope；无 cwd 报 memory/no-scope", async () => {
  const home = tmpDir("forge-mt-");
  const cwd = tmpDir("forge-cwd-");
  const scope = workspaceScopeKey(cwd);
  seed(home, [claim({ id: "x-ccc0000000000001", scopeKey: scope, text: "工具可见规则" })]);
  const tools = createMemoryTools({ home });
  assert.deepEqual(tools.map((t) => t.name), ["memory_search", "memory_mark", "memory_pin", "memory_supersede", "memory_invalidate", "memory_adjudicate", "memory_consolidate"]);
  const exec = { agent: { id: SID, session: { header: { cwd } } } };
  const found = await tools[0].execute({ query: "工具可见" }, exec);
  assert.equal(found.ok, true);
  assert.equal(found.claims.length, 1);
  const marked = await tools[1].execute({ id: found.claims[0].id, state: "stale" }, exec);
  assert.equal(marked.ok, true);
  assert.equal(marked.newState, "stale");
  const noCwd = await tools[0].execute({}, { agent: { session: { header: {} } } });
  assert.equal(noCwd.ok, false);
  assert.equal(noCwd.error.code, "memory/no-scope");
  fs.rmSync(home, { recursive: true, force: true });
});

test("记忆 CLI：search / mark 用 --cwd（或 --scope）显式限定；json 可机读", async () => {
  const home = tmpDir("forge-mt-");
  const cwd = tmpDir("forge-cwd-");
  const scope = workspaceScopeKey(cwd);
  seed(home, [claim({ id: "x-ddd0000000000001", scopeKey: scope, text: "cli 规则" })]);
  const s = await runMemoryCli({ argv: ["search", "--cwd", cwd, "--query", "cli", "--json"], home });
  assert.equal(s.code, 0);
  assert.equal(s.out.claims.length, 1);
  const m = await runMemoryCli({ argv: ["mark", "--cwd", cwd, "--id", "x-ddd0000000000001", "--state", "disputed", "--reason", "待确认", "--json"], home });
  assert.equal(m.code, 0);
  assert.equal(m.out.newState, "disputed");
  const p = await runMemoryCli({ argv: ["pin", "--cwd", cwd, "--id", "x-ddd0000000000001", "--pinned", "true", "--json"], home });
  assert.equal(p.code, 0);
  assert.equal(p.out.pinned, true);
  const s2 = await runMemoryCli({ argv: ["search", "--cwd", cwd, "--query", "cli", "--json"], home });
  assert.equal(s2.out.claims[0].pinned, true);
  const noScope = await runMemoryCli({ argv: ["search"], home });
  assert.equal(noScope.code, 1);
  assert.equal(noScope.out.error.code, "memory/no-scope");
  const rendered = renderMemoryCli(m.out, false);
  assert.match(rendered, /disputed/);
  const bad = await runMemoryCli({ argv: ["wat"], home });
  assert.equal(bad.code, 1);
  fs.rmSync(home, { recursive: true, force: true });
});
