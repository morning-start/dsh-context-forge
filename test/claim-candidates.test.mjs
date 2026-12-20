import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { candidatesFromGraph, toEpisode } from "../contract/claim-candidates.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");
const fixtures = path.join(repoRoot, "contract", "fixtures");

/** @param {string} sid */
function readFixture(sid) {
  return JSON.parse(fs.readFileSync(path.join(fixtures, "sessions", sid, "graph.json"), "utf8"));
}

const SID_DAILY = "session-95bf65d4-32fe-4d88-8c43-7d39d6b37bf4";
const SID_BASELINE = "session-cfaf2ba1-034c-44e0-9e14-5e723c6c13cd";

test("episode 规则与长记忆仓一致：去 session- 前缀取前 8 位", () => {
  assert.equal(toEpisode("session-95bf65d4-32fe-4d88-8c43-7d39d6b37bf4"), "ep-95bf65d4");
  assert.equal(toEpisode("725d7920-a490-4b21-9339-456c0ca3172d"), "ep-725d7920");
});

test("夹具里的两条 residue 边 → 两条 claim，quote 取 verify.summary 且逐字", () => {
  const graph = readFixture(SID_DAILY);
  const result = candidatesFromGraph(graph, { sessionId: SID_DAILY });
  assert.equal(result.candidates, 2);
  assert.equal(result.claims.length, 2);
  assert.equal(result.skipped.length, 0);
  assert.equal(result.droppedDuplicates, 0);

  const e39 = result.claims.find((c) => c.id === "c-95bf65d4-e39");
  assert.ok(e39, JSON.stringify(result.claims.map((c) => c.id)));
  assert.equal(e39.kind, "antipattern");
  assert.equal(e39.scopeKey, "w:<unknown>");
  assert.deepEqual(e39.support, [{ episode: "ep-95bf65d4", seq: 250, quote: graph.edges.e39.verify.summary }]);
});

test("没有悬空边的局：默认 0 条；--include-settled 才放开", () => {
  const graph = readFixture(SID_BASELINE);
  const strict = candidatesFromGraph(graph, { sessionId: SID_BASELINE });
  assert.equal(strict.candidates, 0);
  assert.equal(strict.claims.length, 0);

  const loose = candidatesFromGraph(graph, { sessionId: SID_BASELINE, includeSettled: true });
  assert.equal(loose.claims.length, 6, "这张图 6 条边全部已闭合");
  assert.equal(loose.claims[0].support[0].episode, "ep-cfaf2ba1");
});

test("根边（from=null）用 to 节点的 seq", () => {
  const graph = {
    version: 1,
    nodes: { n1: { id: "n1", kind: "user", seq: 42 }, n2: { id: "n2", kind: "agent", seq: 43 } },
    edges: { e1: { id: "e1", from: null, to: "n1", result: "unverified", ts: 1, action: "root edge action" } },
  };
  // 根边是已闭合边（to != null），默认不选；要验证 seq 回退必须放开 includeSettled。
  const result = candidatesFromGraph(graph, { sessionId: "session-abcdefgh", includeSettled: true });
  assert.equal(result.claims.length, 1);
  assert.equal(result.claims[0].support[0].seq, 42);
  assert.equal(result.claims[0].support[0].episode, "ep-abcdefgh");
});

test("没有 quote 或没有 seq 的边被跳过，并给出原因（不静默丢）", () => {
  const graph = {
    version: 1,
    nodes: { n1: { id: "n1", kind: "user", seq: 1 } },
    edges: {
      e1: { id: "e1", from: "n1", to: null, result: "unverified", ts: 1 },
      e2: { id: "e2", from: null, to: null, result: "unverified", ts: 1, action: "orphan" },
    },
  };
  const result = candidatesFromGraph(graph, { sessionId: "session-abcdefgh" });
  assert.equal(result.candidates, 2);
  assert.equal(result.claims.length, 0);
  assert.equal(result.skipped.length, 2);
  assert.match(result.skipped.find((x) => x.edgeId === "e1").reason, /no-quote/);
  assert.match(result.skipped.find((x) => x.edgeId === "e2").reason, /no-seq/);
});

test("同一 (episode, seq, quote) 只出一条，并计数", () => {
  const graph = {
    version: 1,
    nodes: { n1: { id: "n1", kind: "user", seq: 7 } },
    edges: {
      e1: { id: "e1", from: "n1", to: null, result: "unverified", ts: 1, action: "same text" },
      e2: { id: "e2", from: "n1", to: null, result: "unverified", ts: 1, action: "same text" },
    },
  };
  const result = candidatesFromGraph(graph, { sessionId: "session-abcdefgh" });
  assert.equal(result.claims.length, 1);
  assert.equal(result.droppedDuplicates, 1);
});

test("端到端：夹具根 → jsonl → 复核 PASS；条数与生成报告一致", () => {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "claims-gen-")), "claims.jsonl");
  const gen = execFileSync(
    process.execPath,
    ["scripts/claims-from-graph.mjs", "--root", fixtures, "--out", out],
    { cwd: repoRoot, encoding: "utf8" },
  );
  assert.match(gen, /claims=4/, gen); // fx1 两条 residue + fx2 一条 residue + 一条 candidate
  const lines = fs.readFileSync(out, "utf8").trim().split("\n").filter(Boolean);
  assert.equal(lines.length, 4);

  const check = execFileSync(
    process.execPath,
    ["scripts/claim-reconcile.mjs", "--claims", out, "--root", fixtures],
    { cwd: repoRoot, encoding: "utf8" },
  );
  assert.match(check, /claims=4 · ok=4/);
  assert.match(check, /result: PASS/);
});

test("根不存在：报失败并 exit 1，不产出空文件冒充成功", () => {
  let code = 0;
  try {
    execFileSync(process.execPath, ["scripts/claims-from-graph.mjs", "--root", path.join(os.tmpdir(), "no-such-root-xyz")], {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: "pipe",
    });
  } catch (error) {
    code = error.status ?? 1;
  }
  assert.equal(code, 1);
});