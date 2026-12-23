import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { claimsGate } from "@morning-start/dsh-context-forge-core/contract/conformance.mjs";
import { extractUserConstraints } from "@morning-start/dsh-context-forge-core/algorithms/extraction-constraint.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");

const ev = (seq, text) => ({ type: "user/message", seq, time: seq, data: { content: [{ type: "text", text }], source: { kind: "user" } } });
const events = () => [ev(1, "提交前必须跑测试，真实用户目标：不要动 app/"), ev(2, "记得先备份再改配置"), ev(3, "今天天气不错")];
const sample = () => ({ events: events(), episode: "ep-test", scopeKey: "w:e:/a", limit: 5 });
const goodClaims = () => extractUserConstraints(sample());
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "cmc-claims-gate-"));
function runCli(args) {
  try {
    const stdout = execFileSync(process.execPath, ["scripts/claims-gate.mjs", ...args], { cwd: repoRoot, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return { code: 0, stdout, stderr: "" };
  } catch (error) {
    return { code: error.status ?? 1, stdout: String(error.stdout ?? ""), stderr: String(error.stderr ?? "") };
  }
}

test("claimsGate：自引用导出存在；内置提取器产出的好 claims → ok:true · checked=n · errors 空", async () => {
  const mod = await import("@morning-start/dsh-context-forge/contract");
  assert.equal(typeof mod.claimsGate, "function");
  const claims = goodClaims();
  assert.ok(claims.length >= 2, JSON.stringify(claims));
  const result = await claimsGate(claims, sample());
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.deepEqual(result.errors, []);
  assert.equal(result.checked, claims.length);
  const empty = await claimsGate([], sample());
  assert.equal(empty.ok, true);
  assert.equal(empty.checked, 0);
});

test("claimsGate：改一字引文 → ok:false + extract/quote；换 scope → extract/scope-leak；超 limit → extract/limit", async () => {
  const claims = structuredClone(goodClaims());
  claims[0].support[0].quote = "改过的引文";
  const badQuote = await claimsGate(claims, sample());
  assert.equal(badQuote.ok, false);
  assert.ok(badQuote.errors.some((e) => e.code === "extract/quote"), JSON.stringify(badQuote.errors));

  const leaky = structuredClone(goodClaims());
  leaky[0].scopeKey = "w:e:/other";
  const badScope = await claimsGate(leaky, sample());
  assert.equal(badScope.ok, false);
  assert.ok(badScope.errors.some((e) => e.code === "extract/scope-leak"), JSON.stringify(badScope.errors));

  const many = structuredClone(goodClaims());
  const over = await claimsGate(many, { ...sample(), limit: 1 });
  assert.ok(many.length > 1);
  assert.equal(over.ok, false);
  assert.ok(over.errors.some((e) => e.code === "extract/limit"), JSON.stringify(over.errors));

  const wrongEpisode = structuredClone(goodClaims());
  wrongEpisode[0].support[0].episode = "ep-other";
  const badEp = await claimsGate(wrongEpisode, sample());
  assert.equal(badEp.ok, false);
  assert.ok(badEp.errors.some((e) => e.code === "extract/source"), JSON.stringify(badEp.errors));
});

test("claims:gate CLI：好 claims 退出 0（--json ok:true）；改字退出 1（extract/quote）；缺参数退出 1", () => {
  const dir = tmpDir();
  const claimsPath = path.join(dir, "claims.json");
  const eventsPath = path.join(dir, "events.json");
  const claims = goodClaims();
  fs.writeFileSync(claimsPath, JSON.stringify(claims));
  fs.writeFileSync(eventsPath, JSON.stringify(events()));
  const base = ["--claims", claimsPath, "--events", eventsPath, "--episode", "ep-test", "--scope", "w:e:/a", "--limit", String(claims.length), "--json"];

  const good = runCli(base);
  assert.equal(good.code, 0, good.stderr);
  const goodOut = JSON.parse(good.stdout);
  assert.equal(goodOut.ok, true);
  assert.equal(goodOut.checked, claims.length);
  assert.deepEqual(goodOut.errors, []);

  const badClaims = structuredClone(claims);
  badClaims[0].support[0].quote = "改过的引文";
  const badPath = path.join(dir, "bad.json");
  fs.writeFileSync(badPath, JSON.stringify(badClaims));
  const bad = runCli([...base.slice(0, 1), badPath, ...base.slice(2)]);
  assert.equal(bad.code, 1);
  const badOut = JSON.parse(bad.stdout);
  assert.equal(badOut.ok, false);
  assert.ok(badOut.errors.some((e) => e.code === "extract/quote"), JSON.stringify(badOut.errors));

  const missing = runCli(["--claims", claimsPath]);
  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /用法/);
});

test("claimsGate：引用 tool/call arguments 的 claim（fact 版本字面量）逐字命中，不再误拒（v1.7-b 修正）", async () => {
  const callEvents = [
    { type: "user/message", seq: 1, data: { content: [{ type: "text", text: "跑一下测试" }] } },
    { type: "tool/call", seq: 2, data: { name: "bash", arguments: JSON.stringify({ command: "npm view dsh-gokifu-compact@1.16.0" }) } },
    { type: "tool/result", seq: 3, data: { message: { role: "tool", content: [{ type: "text", text: "ok" }] } } },
  ];
  const claim = {
    id: "c-fact", kind: "fact", scopeKey: "w:d:/demo", state: "observed", text: "dsh-gokifu-compact@1.16.0",
    support: [{ episode: "ep-11111111", seq: 2, quote: "dsh-gokifu-compact@1.16.0" }],
    preconditions: [], validity: { type: "version", value: "dsh-gokifu-compact@1.16.0" },
  };
  const ok = await claimsGate([claim], { events: callEvents, episode: "ep-11111111", scopeKey: "w:d:/demo", limit: 5 });
  assert.equal(ok.ok, true, JSON.stringify(ok.errors));

  const tampered = structuredClone(claim);
  tampered.support[0].quote = "dsh-gokifu-compact@1.16.1";
  const bad = await claimsGate([tampered], { events: callEvents, episode: "ep-11111111", scopeKey: "w:d:/demo", limit: 5 });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((e) => e.code === "extract/quote"), JSON.stringify(bad.errors));
});
