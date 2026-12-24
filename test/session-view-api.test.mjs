import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";

import { handleApi } from "../plugin/api.mjs";
import { createClaimStore } from "../plugin/claim-store.mjs";
import { memoryStoreRoot } from "../plugin/memory-store.mjs";
import { readSessionHeader, resolveSessionScopeKey } from "../plugin/session-meta.mjs";
import { workspaceScopeKey } from "@morning-start/dsh-context-forge-sdk/contract/scope.mjs";
import { REGISTRY } from "@morning-start/dsh-context-forge-sdk/index.mjs";

const tmpDir = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const SID = "session-view-1111-2222-3333-444455556666";

function writeSessionLog(home, sid, cwd, { folder = "scope-a" } = {}) {
  const dir = path.join(home, "sessions", folder, sid);
  fs.mkdirSync(dir, { recursive: true });
  const header = { type: "session", id: sid, ...(cwd === undefined ? {} : { cwd }), createdAt: 1 };
  const event = { type: "user/message", seq: 1, time: 1, data: { role: "user", content: [{ type: "text", text: "alpha 必须跑测试" }], source: { kind: "user" } } };
  const buf = zlib.zstdCompressSync(Buffer.from(`${JSON.stringify(header)}\n${JSON.stringify(event)}\n`, "utf8"));
  const file = path.join(dir, "session.v4.jsonl.zstd");
  fs.writeFileSync(file, buf);
  return file;
}

function claim(over = {}) {
  const id = over.id ?? "x-view000000000001";
  const text = over.text ?? "alpha 必须跑测试。";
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

function writeState(home, kind, sid, obj) {
  const dir = path.join(home, "context-forge", kind);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${sid}.json`), `${JSON.stringify(obj)}\n`);
}

test("session-meta：只解头部就能从会话日志 header.cwd 推 scope；没有 cwd → null；状态文件里的 scopeKey 优先", () => {
  const home = tmpDir("forge-sv-");
  const cwd = tmpDir("forge-sv-cwd-");
  const file = writeSessionLog(home, SID, cwd);
  const header = readSessionHeader(file);
  assert.equal(header.type, "session");
  assert.equal(header.cwd, cwd);
  assert.equal(resolveSessionScopeKey(home, SID), workspaceScopeKey(cwd));
  const sid2 = "session-nocwd-0000";
  writeSessionLog(home, sid2, undefined, { folder: "scope-b" });
  assert.equal(resolveSessionScopeKey(home, sid2), null);
  // 状态里有 scopeKey（哪怕日志在别处）优先用它
  writeState(home, "recall", sid2, { injected: [], lastAt: 1, last: { skipped: "no-store", scopeKey: "w:e:/from-state" } });
  assert.equal(resolveSessionScopeKey(home, sid2), "w:e:/from-state");
  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(cwd, { recursive: true, force: true });
});

test("sessionStatus：新会话（还没有状态文件）也返回 ok + scopeKey + 配置；有状态时带出 lastDecision / last / lastResult 与计数", () => {
  const home = tmpDir("forge-sv-");
  const cwd = tmpDir("forge-sv-cwd-");
  writeSessionLog(home, SID, cwd);
  const fresh = handleApi({ action: "sessionStatus", sessionId: SID }, { home, registry: REGISTRY });
  assert.equal(fresh.status, 200);
  assert.equal(fresh.body.ok, true);
  assert.equal(fresh.body.sessionId, SID);
  assert.equal(fresh.body.scopeKey, workspaceScopeKey(cwd));
  assert.equal(fresh.body.compression.stateFileFound, false);
  assert.equal(fresh.body.compression.lastDecision, null);
  assert.ok(fresh.body.config.selection.compression);
  assert.equal(fresh.body.config.autoPolicy.timeoutMs, 80);

  writeState(home, "auto", SID, { sessionId: SID, autoRuns: 2, stepsSinceLast: 3, consecutiveNoBenefit: 0, tokensGrownSinceLast: 50, windowTokens: 20000, lastDecision: { at: 5, reason: "below-pressure-threshold" }, lastOutcome: { benefit: true, droppedTokens: 900 } });
  writeState(home, "recall", SID, { injected: ["c1", "c2"], lastAt: 6, last: { ok: true, hits: 2, claimIds: ["c1", "c2"], tokensEstimate: 40, elapsedMs: 3, query: "q", at: 6 } });
  writeState(home, "memory-auto", SID, { lastSeq: 7, sinceLast: { turns: 4, steps: 5, compressions: 1 }, lastDecision: { at: 7, reason: "not-due" }, lastResult: { ok: true, claims: 2, accepted: 2, written: 2 } });
  const full = handleApi({ action: "sessionStatus", sessionId: SID }, { home, registry: REGISTRY });
  assert.equal(full.body.compression.counters.autoRuns, 2);
  assert.equal(full.body.compression.lastDecision.reason, "below-pressure-threshold");
  assert.equal(full.body.compression.lastOutcome.droppedTokens, 900);
  assert.equal(full.body.recall.injected, 2);
  assert.equal(full.body.recall.last.hits, 2);
  assert.equal(full.body.extraction.lastDecision.reason, "not-due");
  assert.equal(full.body.extraction.lastResult.written, 2);
  assert.deepEqual(full.body.extraction.sinceLast, { turns: 4, steps: 5, compressions: 1 });

  const missing = handleApi({ action: "sessionStatus" }, { home, registry: REGISTRY });
  assert.equal(missing.status, 400);
  assert.equal(missing.body.error.code, "session/not-found");
  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(cwd, { recursive: true, force: true });
});

test("memorySearch / memoryMark（会话视图 API）：按 sessionId 解析 scope，只读写可见 claims；无 scope 时空态报错", async () => {
  const home = tmpDir("forge-sv-");
  const cwd = tmpDir("forge-sv-cwd-");
  writeSessionLog(home, SID, cwd);
  const scope = workspaceScopeKey(cwd);
  seed(home, [
    claim({ id: "x-v00000000000001", scopeKey: scope, text: "alpha 工作区规则" }),
    claim({ id: "x-v00000000000002", scopeKey: scope, text: "alpha 已停用", state: "invalidated" }),
    claim({ id: "x-v00000000000003", scopeKey: "w:e:/work/other", text: "alpha 别的项目" }),
    claim({ id: "x-v00000000000004", scopeKey: "u:owner", text: "alpha 全局规则" }),
  ]);

  const s1 = handleApi({ action: "memorySearch", sessionId: SID }, { home, registry: REGISTRY });
  assert.equal(s1.status, 200);
  assert.equal(s1.body.ok, true);
  assert.equal(s1.body.scopeKey, scope);
  assert.deepEqual(s1.body.claims.map((c) => c.id).sort(), ["x-v00000000000001", "x-v00000000000002", "x-v00000000000004"], "跨工作区不可见；失效的也在管理列表里");
  const s2 = handleApi({ action: "memorySearch", sessionId: SID, query: "ALPHA", state: "invalidated" }, { home, registry: REGISTRY });
  assert.deepEqual(s2.body.claims.map((c) => c.id), ["x-v00000000000002"]);

  const marked = await handleApi({ action: "memoryMark", sessionId: SID, id: "x-v00000000000001", state: "invalidated" }, { home, registry: REGISTRY });
  assert.equal(marked.status, 200);
  assert.equal(marked.body.ok, true);
  assert.equal(marked.body.previousState, "observed");
  assert.equal(marked.body.newState, "invalidated");
  const store = createClaimStore({ root: memoryStoreRoot(home) });
  assert.equal(store.verify().ok, true);
  assert.equal(store.get("claims", "x-v00000000000001").state, "invalidated");

  const denied = await handleApi({ action: "memoryMark", sessionId: SID, id: "x-v00000000000003", state: "stale" }, { home, registry: REGISTRY });
  assert.equal(denied.status, 400);
  assert.equal(denied.body.error.code, "memory/not-visible");
  const restored = await handleApi({ action: "memoryMark", sessionId: SID, id: "x-v00000000000001", state: "observed" }, { home, registry: REGISTRY });
  assert.equal(restored.status, 200);
  assert.equal(restored.body.newState, "observed");

  const noSid = handleApi({ action: "memorySearch" }, { home, registry: REGISTRY });
  assert.equal(noSid.status, 400);
  assert.equal(noSid.body.error.code, "session/not-found");

  // 没有 cwd 的会话：scope 推不出来 → memory/no-scope
  const sidNo = "session-nocwd-2222";
  writeSessionLog(home, sidNo, undefined, { folder: "scope-b" });
  const noScope = handleApi({ action: "memorySearch", sessionId: sidNo }, { home, registry: REGISTRY });
  assert.equal(noScope.status, 400);
  assert.equal(noScope.body.error.code, "memory/no-scope");
  const stNo = handleApi({ action: "sessionStatus", sessionId: sidNo }, { home, registry: REGISTRY });
  assert.equal(stNo.status, 200);
  assert.equal(stNo.body.scopeKey, null);

  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(cwd, { recursive: true, force: true });
});
