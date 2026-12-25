import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { scanGraphRoot } from "@morning-start/dsh-context-forge-sdk/contract/scan-graphs.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");
const fixtures = path.join(repoRoot, "packages", "sdk", "contract", "fixtures");

/** @returns {{dir: string}} */
function tempRoot() {
  return { dir: fs.mkdtempSync(path.join(os.tmpdir(), "wiring-test-")) };
}

test("扫描夹具目录：3 局、residue 3、candidate 1", () => {
  const scan = scanGraphRoot(fixtures, { now: Date.parse("2026-12-20T14:20:00Z") });
  assert.equal(scan.rootMissing, false);
  assert.equal(scan.sessions, 3);
  assert.equal(scan.kinds.residue, 3);
  assert.equal(scan.kinds.candidate, 1);
});

test("坏图不中断整轮：计入 unknownVersions 并留下 violation", () => {
  const { dir } = tempRoot();
  const sid = path.join(dir, "sessions", "bad");
  fs.mkdirSync(sid, { recursive: true });
  fs.copyFileSync(path.join(fixtures, "bad", "invalid-graph.json"), path.join(sid, "graph.json"));
  const scan = scanGraphRoot(dir, { violationsPerGraph: 10 });
  assert.equal(scan.sessions, 1);
  assert.equal(scan.unknownVersions, 1);
  assert.ok(scan.violations.length >= 3, JSON.stringify(scan.violations));
  assert.ok(scan.violations.some((v) => v.code === "edge/result" && v.path === "bad/edges.e1.result"));
});

test("根不存在时给出 rootMissing + wiring/root-missing，而不是 0 局通过", () => {
  const scan = scanGraphRoot(path.join(os.tmpdir(), "definitely-not-here-wiring"));
  assert.equal(scan.rootMissing, true);
  assert.equal(scan.sessions, 0);
  assert.equal(scan.violations[0].code, "wiring/root-missing");
});

/** 跑一次真实 CLI，返回 {code, stdout}。 */
function runGate(args) {
  try {
    const stdout = execFileSync(process.execPath, ["scripts/wiring.mjs", "--check", ...args], {
      cwd: repoRoot,
      encoding: "utf8",
    });
    return { code: 0, stdout };
  } catch (error) {
    return { code: error.status ?? 1, stdout: `${error.stdout ?? ""}${error.stderr ?? ""}` };
  }
}

test("CLI 在夹具 root 上 PASS（exit 0）", () => {
  const res = runGate(["--root", "packages/sdk/contract/fixtures"]);
  assert.equal(res.code, 0, res.stdout);
  assert.match(res.stdout, /result: PASS/);
  assert.match(res.stdout, /unsettled=/);
});

test("CLI 在坏图 root 上 FAIL（exit 1）", () => {
  const { dir } = tempRoot();
  fs.mkdirSync(path.join(dir, "sessions", "bad"), { recursive: true });
  fs.copyFileSync(path.join(fixtures, "bad", "invalid-graph.json"), path.join(dir, "sessions", "bad", "graph.json"));
  const res = runGate(["--root", dir]);
  assert.equal(res.code, 1, res.stdout);
  assert.match(res.stdout, /result: FAIL/);
});

test("CLI --json 输出可机读的四数", () => {
  const stdout = execFileSync(process.execPath, ["scripts/wiring.mjs", "--check", "--root", "packages/sdk/contract/fixtures", "--json"], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  const report = JSON.parse(stdout);
  assert.equal(report.ok, true);
  assert.equal(report.counts.sessions, 3);
  assert.equal(report.counts.residue, 3);
  assert.equal(typeof report.ratchet.maxUnsettled, "number");
});
test("E 段 · 写侧能力：extraction providers/callers 可机读，与 wiring.json 的 capability 声明一致", () => {
  const stdout = execFileSync(process.execPath, ["scripts/wiring.mjs", "--check", "--root", "packages/sdk/contract/fixtures", "--json"], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  const report = JSON.parse(stdout);
  assert.equal(report.ok, true);
  const sec = report.sections.find((s) => s.title.startsWith("E."));
  assert.ok(sec, "E 段在");
  const ext = sec.items.find((i) => i.name.includes("写侧能力 extraction"));
  assert.ok(ext, "extraction 的能力行在");
  // v1.9.12/13：生产调用者 = 宿主适配层（plugin/extract-core）+ SDK 流程门面（create-engine / memory-auto）
  assert.match(ext.name, /providers=2 · callers=3/);
  assert.equal(ext.ok, true);
  assert.ok(sec.items.some((i) => i.name.includes("extraction-unwired") && i.ok));
});

test("E 段 · 把 capability 声明写错（谎称 providers=0，实际 1）→ gate 红（exit 1）", () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(repoRoot, "packages", "sdk", "contract", "wiring.json"), "utf8"));
  cfg.capability.extraction.providers = 0;
  const tmp = path.join(tempRoot().dir, "wiring-bad.json");
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2));
  const res = runGate(["--root", "packages/sdk/contract/fixtures", "--wiring", tmp]);
  assert.equal(res.code, 1, res.stdout);
  assert.match(res.stdout, /result: FAIL/);
  assert.match(res.stdout, /写侧能力 extraction/);
});
