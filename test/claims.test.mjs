import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { checkClaims } from "@morning-start/dsh-context-forge-core/contract/claims.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");
const graphRoot = path.join(repoRoot, "packages", "core", "contract", "fixtures");
const claimsDir = path.join(graphRoot, "claims");

/** @param {string} name */
function readClaims(name) {
  return fs.readFileSync(path.join(claimsDir, name), "utf8");
}

test("合法样本：两条都过（episode 唯一 + 事件 seq 命中 + 引文逐字）", () => {
  const report = checkClaims(readClaims("valid.jsonl"), { graphRoot });
  assert.equal(report.claims, 2);
  assert.equal(report.ok, 2);
  assert.deepEqual(report.failures, []);
  assert.deepEqual(report.episodes, ["ep-cfaf2ba1"]);
  assert.equal(report.counts["log-missing"], 0);
});

test("坏样本：六类缺陷各一条，另有一条合法做对照", () => {
  const report = checkClaims(readClaims("bad.jsonl"), { graphRoot });
  assert.equal(report.claims, 11);
  assert.equal(report.ok, 1, "只有第 1 行是干净的");
  for (const code of [
    "claim/episode-unresolved",
    "claim/log-missing",
    "claim/seq-unresolved",
    "claim/quote-unresolved",
    "claim/duplicate",
    "claim/kind",
    "claim/state",
    "claim/validity",
    "claim/edge-unresolved",
    "claim/node-unresolved",
  ]) {
    assert.equal(report.failures.some((f) => f.code === code), true, `missing ${code}: ${JSON.stringify(report.failures.map((f) => f.code))}`);
  }
});

test("重复判据指向第一次出现的行号", () => {
  const report = checkClaims(readClaims("bad.jsonl"), { graphRoot });
  const dup = report.failures.find((f) => f.code === "claim/duplicate");
  assert.equal(dup.line, 5);
  assert.match(dup.message, /第 1 行/);
});

test("引文必须逐字：改一个字就红（日志原文是裁判）", () => {
  const claim = {
    id: "c1",
    kind: "preference",
    scopeKey: "w:e:/fixture",
    support: [{ episode: "ep-cfaf2ba1", seq: 2995, quote: "这是需要的字段，你看一下!" }],
  };
  const report = checkClaims(JSON.stringify(claim), { graphRoot });
  assert.equal(report.ok, 0);
  assert.equal(report.failures[0].code, "claim/quote-unresolved");
  assert.equal(report.failures[0].path, "support.0.quote");
});

test("没有日志的会话报 claim/log-missing，而不是当成 seq/quote 错", () => {
  const claim = {
    id: "c1",
    kind: "preference",
    scopeKey: "w:e:/fixture",
    support: [{ episode: "ep-95bf65d4", seq: 250, quote: "anything" }],
  };
  const report = checkClaims(JSON.stringify(claim), { graphRoot });
  assert.equal(report.failures[0].code, "claim/log-missing");
  assert.equal(report.counts["log-missing"], 1);
});

test("坏 JSON 行单独计数，不影响同一文件里的好行", () => {
  const text = `${readClaims("valid.jsonl")}\n{not json}\n`;
  const report = checkClaims(text, { graphRoot });
  assert.equal(report.counts.json, 1);
  assert.equal(report.ok, 2);
  assert.equal(report.failures[0].code, "claim/json");
});

test("空文件不报错，claims=0", () => {
  const report = checkClaims("\n\n", { graphRoot });
  assert.equal(report.claims, 0);
  assert.deepEqual(report.failures, []);
});

test("棋谱根不存在时不抛异常，全部落 episode-unresolved", () => {
  const report = checkClaims(readClaims("valid.jsonl"), { graphRoot: path.join(os.tmpdir(), "no-such-graph-root") });
  assert.equal(report.claims, 2);
  assert.equal(report.counts["episode-unresolved"], 2);
  assert.ok(report.failures.every((f) => f.code === "claim/episode-unresolved"));
});

test("CLI：valid exit 0，bad exit 1", () => {
  const run = (name) => {
    try {
      const stdout = execFileSync(
        process.execPath,
        ["scripts/claim-reconcile.mjs", "--claims", path.join(claimsDir, name), "--root", graphRoot],
        { cwd: repoRoot, encoding: "utf8" },
      );
      return { code: 0, stdout };
    } catch (error) {
      return { code: error.status ?? 1, stdout: `${error.stdout ?? ""}${error.stderr ?? ""}` };
    }
  };
  const good = run("valid.jsonl");
  assert.equal(good.code, 0, good.stdout);
  assert.match(good.stdout, /result: PASS/);
  assert.match(good.stdout, /log-missing=0/);

  const bad = run("bad.jsonl");
  assert.equal(bad.code, 1, bad.stdout);
  assert.match(bad.stdout, /result: FAIL/);
});
