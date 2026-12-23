import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { buildSessionStatus, listSessionStates, formatSessionStatus } from "../plugin/status.mjs";
import { statusFromHome, renderStatus } from "../scripts/context-forge-status.mjs";
import { REGISTRY } from "@morning-start/dsh-context-forge-sdk/index.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");
const tmpHome = () => fs.mkdtempSync(path.join(os.tmpdir(), "forge-status-"));

function writeState(home, kind, sid, obj) {
  const dir = path.join(home, "context-forge", kind);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${sid}.json`), `${JSON.stringify(obj, null, 2)}\n`);
}

test("status：按会话读三份状态文件 + 配置（不读全局 last）；文本包含原因与策略", () => {
  const home = tmpHome();
  const sid = "session-11112222-aaaa-bbbb-cccc-ddddeeeeffff";
  fs.writeFileSync(path.join(home, "context-forge.json"), JSON.stringify({
    version: 1,
    selection: { compression: "failure-first-extractive", memory: "lexical-claim-recall", extraction: "user-constraint-extractive" },
    autoPolicy: { enabled: true, timeoutMs: 500 },
    memoryAuto: { afterTurns: 2 },
    recall: { enabled: false },
  }));
  writeState(home, "auto", sid, { sessionId: sid, lastDecision: { at: 1000, reason: "model-algorithm-not-allowed" }, lastOutcome: { benefit: false, reason: "digest-empty" }, stepsSinceLast: 3 });
  writeState(home, "recall", sid, { injected: ["x-1"], lastAt: 1000, last: { ok: false, skipped: "no-store", sessionId: sid, at: 1000 } });
  writeState(home, "memory-auto", sid, { lastSeq: 3, sinceLast: { turns: 1, steps: 0, compressions: 0 }, lastRunAt: 1000, lastDecision: { at: 1000, reason: "not-due" }, lastResult: { ok: true, claims: 0, accepted: 0, written: 0 } });
  // 全局 last 文件干扰项：不能影响该会话的报告
  fs.writeFileSync(path.join(home, "context-forge", "recall-last.json"), JSON.stringify({ hits: 99, skipped: "x-other-session" }));
  fs.writeFileSync(path.join(home, "context-forge", "extract-last.json"), JSON.stringify({ written: 77, sessionId: "other" }));

  const rep = buildSessionStatus({ home, sessionPrefix: sid.slice(0, 20), registry: REGISTRY });
  assert.equal(rep.ok, true);
  assert.equal(rep.sessionId, sid);
  assert.equal(rep.compression.lastDecision.reason, "model-algorithm-not-allowed");
  assert.equal(rep.compression.lastDecision.at, 1000);
  assert.equal(rep.compression.lastOutcome.reason, "digest-empty");
  assert.equal(rep.config.autoPolicy.timeoutMs, 500);
  assert.equal(rep.config.memoryAuto.afterTurns, 2);
  assert.equal(rep.config.recall.enabled, false);
  assert.equal(rep.recall.last.skipped, "no-store", "只读本会话文件，不拿全局 last 顶替");
  assert.equal(rep.recall.injected, 1);
  assert.equal(rep.extraction.lastDecision.reason, "not-due");
  assert.equal(rep.extraction.lastResult.ok, true);

  const text = formatSessionStatus(rep);
  assert.match(text, /model-algorithm-not-allowed/);
  assert.match(text, /自动召回 关/);
  assert.match(text, /not-due/);
  assert.match(text, new RegExp(sid.slice(0, 12)));
});

test("status：前缀不唯一 → ambiguous + candidates；找不到 → not-found；不带前缀 → 列会话", () => {
  const home = tmpHome();
  for (const sid of ["session-aaa111", "session-aaa222"]) writeState(home, "auto", sid, { sessionId: sid, lastDecision: { at: 1, reason: "below-pressure-threshold" } });
  const amb = buildSessionStatus({ home, sessionPrefix: "session-aaa", registry: REGISTRY });
  assert.equal(amb.ok, false);
  assert.equal(amb.reason, "ambiguous");
  assert.deepEqual([...amb.candidates].sort(), ["session-aaa111", "session-aaa222"]);
  const none = buildSessionStatus({ home, sessionPrefix: "zzz", registry: REGISTRY });
  assert.equal(none.ok, false);
  assert.equal(none.reason, "not-found");
  assert.deepEqual([...none.candidates].sort(), ["session-aaa111", "session-aaa222"]);
  assert.equal(listSessionStates(home).length, 2);

  const listing = statusFromHome({ home, sessionPrefix: "", registry: REGISTRY });
  assert.equal(listing.listing, true);
  assert.equal(listing.sessions.length, 2);
  const text = renderStatus(listing, false);
  assert.match(text, /session-aaa111/);
  assert.match(text, /status|会话/);
  const json = JSON.parse(renderStatus(listing, true));
  assert.equal(json.sessions.length, 2);
});

test("status CLI：--json 机读、退出码 0；找不到退出码 1；--session 无值退出码 1", () => {
  const home = tmpHome();
  const sid = "session-99990000-1111-2222-3333-444455556666";
  writeState(home, "auto", sid, { sessionId: sid, lastDecision: { at: 5, reason: "yield-to-native-compaction" } });
  const ok = spawnSync(process.execPath, [path.join(repoRoot, "scripts", "context-forge-status.mjs"), "--home", home, "--session", sid.slice(0, 16), "--json"], { encoding: "utf8" });
  assert.equal(ok.status, 0, ok.stderr);
  const parsed = JSON.parse(ok.stdout);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.compression.lastDecision.reason, "yield-to-native-compaction");
  const missing = spawnSync(process.execPath, [path.join(repoRoot, "scripts", "context-forge-status.mjs"), "--home", home, "--session", "nope"], { encoding: "utf8" });
  assert.equal(missing.status, 1);
  const noValue = spawnSync(process.execPath, [path.join(repoRoot, "scripts", "context-forge-status.mjs"), "--home", home, "--session"], { encoding: "utf8" });
  assert.equal(noValue.status, 1);
});
