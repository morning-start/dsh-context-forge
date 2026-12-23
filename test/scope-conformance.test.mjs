import test from "node:test";
import assert from "node:assert/strict";

import { checkExtractionConformance, checkMemoryConformance } from "@morning-start/dsh-context-forge-sdk/contract/conformance.mjs";
import { recall } from "@morning-start/dsh-context-forge-sdk/algorithms/memory-lexical.mjs";
import { recallRuleRecency } from "@morning-start/dsh-context-forge-sdk/algorithms/memory-rule-recency.mjs";

const events = [{ type: "user/message", seq: 1, data: { content: [{ type: "text", text: "提交前必须跑测试" }] } }];
const mkClaim = (id, kind, scopeKey, text) => ({
  id, kind, scopeKey, state: "observed", text,
  support: [{ episode: "ep-abcdefgh", seq: 1, quote: text }],
});
const exClaim = (scopeKey, id = "c1") => mkClaim(id, "rule", scopeKey, "提交前必须跑测试");
const exProvider = (claim) => ({ id: "p-scope", version: 1, title: "t", deterministic: true, usesModel: false, run: () => [claim] });
const exSample = (extra = {}) => ({ events, episode: "ep-abcdefgh", scopeKey: "w:e:/a", limit: 5, ...extra });

test("extraction conformance：claim.scopeKey 必须在 allowedScopes 里；u: 晋升 claim 给 allowedScopes 就过，没给仍 extract/scope-leak", async () => {
  const w = await checkExtractionConformance(exProvider(exClaim("w:e:/a")), exSample());
  assert.equal(w.ok, true, JSON.stringify(w.errors));
  const uLeak = await checkExtractionConformance(exProvider(exClaim("u:owner")), exSample());
  assert.equal(uLeak.ok, false);
  assert.ok(uLeak.errors.some((e) => e.code === "extract/scope-leak"), JSON.stringify(uLeak.errors));
  const uOk = await checkExtractionConformance(exProvider(exClaim("u:owner")), exSample({ allowedScopes: ["w:e:/a", "u:owner"] }));
  assert.equal(uOk.ok, true, JSON.stringify(uOk.errors));
  // u: 名字规范化后比较；w: 另一处仍不允许
  const uUpper = await checkExtractionConformance(exProvider(exClaim("U:Owner")), exSample({ allowedScopes: ["u:owner"] }));
  assert.equal(uUpper.ok, true, JSON.stringify(uUpper.errors));
  const otherW = await checkExtractionConformance(exProvider(exClaim("w:e:/b")), exSample({ allowedScopes: ["w:e:/a", "u:owner"] }));
  assert.equal(otherW.ok, false);
  assert.ok(otherW.errors.some((e) => e.code === "extract/scope-leak"));
  // 只给 allowedScopes（不给 sample.scopeKey）也按它判
  const onlyAllowed = await checkExtractionConformance(exProvider(exClaim("w:e:/b")), { events, episode: "ep-abcdefgh", limit: 5, allowedScopes: ["w:e:/a"] });
  assert.equal(onlyAllowed.ok, false);
  assert.ok(onlyAllowed.errors.some((e) => e.code === "extract/scope-leak"));
});

test("memory conformance：按可见性判 —— u: 对工作区可见、w: 祖先对子路径可见；跨工作区与反向仍 conformance/scope-leak", async () => {
  const claims = [
    mkClaim("cu", "preference", "u:owner", "记住用中文回复"),
    mkClaim("cw", "preference", "w:e:/a", "记住用中文回复"),
    mkClaim("cs", "preference", "w:e:/a/sub", "记住用中文回复"),
    mkClaim("cb", "preference", "w:e:/b", "记住用中文回复"),
  ];
  const providerFor = (ids) => ({
    id: "mem-scope", version: 1, title: "t", deterministic: true, usesModel: false,
    run: (sample) => ({
      query: sample.query,
      hits: ids.map((id) => {
        const c = claims.find((x) => x.id === id);
        return { claimId: c.id, kind: c.kind, score: 1, text: c.text, cite: c.support[0] };
      }),
      budgetTokens: 100, tokensEstimate: 1, dropped: { count: 0 },
    }),
  });
  const sampleAt = (scopeKey) => ({ claims, query: "中文", scopeKey, budgetTokens: 100, limit: 5 });
  assert.equal((await checkMemoryConformance(providerFor(["cu", "cw", "cs"]), sampleAt("w:e:/a/sub"))).ok, true);
  const cross = await checkMemoryConformance(providerFor(["cb"]), sampleAt("w:e:/a/sub"));
  assert.equal(cross.ok, false);
  assert.ok(cross.errors.some((e) => e.code === "conformance/scope-leak"), JSON.stringify(cross.errors));
  const reverse = await checkMemoryConformance(providerFor(["cs"]), sampleAt("w:e:/a"));
  assert.equal(reverse.ok, false);
  assert.ok(reverse.errors.some((e) => e.code === "conformance/scope-leak"));
});

test("LCR / RPR：scope 可见性 —— u: 全局在工作区召回；w: 祖先可见、子不可见、别的工作区不可见", () => {
  const lcr = [
    mkClaim("u1", "antipattern", "u:owner", "Failed to download uv package"),
    mkClaim("wp", "antipattern", "w:e:/a", "Failed to download uv package"),
    mkClaim("ws", "antipattern", "w:e:/a/sub", "Failed to download uv package"),
    mkClaim("wb", "antipattern", "w:e:/b", "Failed to download uv package"),
  ];
  const idsAt = (scopeKey) => recall({ claims: lcr, query: "Failed to download uv", scopeKey }).hits.map((h) => h.claimId).sort();
  assert.deepEqual(idsAt("w:e:/a/sub"), ["u1", "wp", "ws"]);
  assert.deepEqual(idsAt("w:e:/a"), ["u1", "wp"]);
  assert.deepEqual(idsAt("w:e:/c"), ["u1"]);

  const rpr = [
    mkClaim("pu", "preference", "u:owner", "记住用中文回复"),
    mkClaim("pw", "preference", "w:e:/a", "记住用中文回复"),
    mkClaim("ps", "preference", "w:e:/a/sub", "记住用中文回复"),
    mkClaim("pb", "preference", "w:e:/b", "记住用中文回复"),
  ];
  const rIdsAt = (scopeKey) => recallRuleRecency({ claims: rpr, query: "中文回复", scopeKey, now: 1_700_000_000_000 }).hits.map((h) => h.claimId).sort();
  assert.deepEqual(rIdsAt("w:e:/a"), ["pu", "pw"]);
  assert.deepEqual(rIdsAt("w:e:/a/sub"), ["ps", "pu", "pw"]);
  assert.deepEqual(rIdsAt("w:e:/x"), ["pu"]);
});
