import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  canTransitionClaimState,
  supersedeClaim,
  invalidateClaim,
  adjudicateClaims,
  transitionClaimState,
} from "@morning-start/dsh-context-forge-sdk/contract/claim-lifecycle.mjs";
import { createClaimStore } from "../plugin/claim-store.mjs";
import { memoryStoreRoot } from "../plugin/memory-store.mjs";
import { supersedeClaim as hostSupersede, invalidateClaim as hostInvalidate, adjudicateClaims as hostAdjudicate } from "../plugin/memory-lifecycle.mjs";

const NOW = 1_800_000_000_000;
const claim = (id, state = "observed", scopeKey = "w:e:/demo") => ({
  id,
  kind: "rule",
  scopeKey,
  text: `claim ${id}`,
  state,
  support: [{ episode: "ep-12345678", seq: 1, quote: `claim ${id}` }],
});

test("claim-lifecycle：迁移表；幂等/非法迁移", () => {
  assert.equal(canTransitionClaimState("observed", "invalidated"), true);
  assert.equal(canTransitionClaimState("observed", "observed"), true);
  assert.equal(canTransitionClaimState("semantic", "observed"), false);
  const input = claim("c-1");
  const result = transitionClaimState(input, "semantic", { at: NOW, reason: "confirmed" });
  assert.equal(result.ok, true);
  assert.equal(result.changed, true);
  assert.equal(result.claim.state, "semantic");
  assert.equal(result.claim._store.lifecycle.action, "transition");
  assert.equal(result.claim._store.stateReason, "confirmed");
  assert.equal(input.state, "observed", "纯函数不改入参");
  const bad = transitionClaimState(input, "invalidated", { extra: {} });
  assert.equal(bad.ok, true);
  assert.equal(transitionClaimState({ ...input, state: "semantic" }, "observed").ok, false);
});

test("claim-lifecycle：supersede 标记旧 claim；同 by 幂等；不同 by 拒绝", () => {
  const old = claim("old");
  const result = supersedeClaim(old, { by: "new", at: NOW, reason: "被新规则替代" });
  assert.equal(result.ok, true);
  assert.equal(result.changed, true);
  assert.equal(result.claim.state, "invalidated");
  assert.equal(result.claim._store.supersededBy, "new");
  assert.equal(result.claim._store.supersededAt, NOW);
  assert.equal(result.claim._store.lifecycle.action, "supersede");
  assert.equal(result.claim._store.lifecycle.supersededBy, "new");
  assert.equal(supersedeClaim(result.claim, { by: "new", at: NOW + 1 }).changed, false);
  assert.equal(supersedeClaim(result.claim, { by: "other", at: NOW + 2 }).ok, false);
  assert.equal(supersedeClaim(old, { by: "old" }).ok, false);
  assert.equal(supersedeClaim(old, { by: "" }).ok, false);
});

test("claim-lifecycle：invalidate 幂等；adjudicate 产出裁决记录并更新胜败状态", () => {
  const a = claim("a");
  const b = claim("b");
  const inv = invalidateClaim(a, { at: NOW, reason: "过期" });
  assert.equal(inv.ok, true);
  assert.equal(inv.claim.state, "invalidated");
  assert.equal(invalidateClaim(inv.claim, { at: NOW + 1 }).changed, false);

  const result = adjudicateClaims({
    claims: [a, b],
    winnerId: "a",
    adjudicationId: "adj-1",
    scopeKey: "w:e:/demo",
    at: NOW,
    reason: "a 的证据更新",
  });
  assert.equal(result.ok, true);
  assert.equal(result.adjudication.id, "adj-1");
  assert.deepEqual(result.adjudication.claimIds, ["a", "b"]);
  assert.deepEqual(result.adjudication.loserIds, ["b"]);
  const byId = new Map(result.claims.map((c) => [c.id, c]));
  assert.equal(byId.get("a").state, "observed");
  assert.equal(byId.get("b").state, "invalidated");
  assert.equal(byId.get("b")._store.lifecycle.adjudicationId, "adj-1");
  assert.equal(byId.get("b")._store.lifecycle.role, "loser");
  assert.equal(byId.get("a")._store.lifecycle.role, "winner");

  assert.equal(adjudicateClaims({ claims: [a], winnerId: "a", adjudicationId: "x" }).ok, false);
  assert.equal(adjudicateClaims({ claims: [a, b], winnerId: "missing", adjudicationId: "x" }).ok, false);
  assert.equal(adjudicateClaims({ claims: [a, b], winnerId: "a", adjudicationId: "x", loserIds: ["a"] }).ok, false);
  // 被 invalidated 的胜者可以被裁决恢复
  const restored = adjudicateClaims({ claims: [inv.claim, b], winnerId: "a", adjudicationId: "adj-2" });
  assert.equal(restored.ok, true);
  assert.equal(restored.claims.find((c) => c.id === "a").state, "observed");
  const semantic = adjudicateClaims({ claims: [claim("s", "semantic"), b], winnerId: "s", adjudicationId: "adj-3" });
  assert.equal(semantic.ok, true);
  assert.equal(semantic.adjudication.winnerState, "semantic", "默认不把 semantic 降级为 observed");
});

function seed(home, claims) {
  const root = memoryStoreRoot(home);
  const store = createClaimStore({ root, user: "owner" });
  store.ensureDirs();
  store.putMany("claims", claims, { at: NOW });
  store.writeManifest(NOW);
  assert.equal(store.verify().ok, true);
  return root;
}

test("memory-lifecycle：host 落库 supersede / invalidate / adjudicate；可见 scope 校验；verify 通过", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "claim-life-"));
  const scopeKey = "w:e:/demo";
  const root = seed(home, [claim("old"), claim("new"), claim("other", "observed", "w:e:/other")]);

  const sup = await hostSupersede({ home, scopeKey, id: "old", by: "new", reason: "替代", now: NOW + 10 });
  assert.equal(sup.ok, true, JSON.stringify(sup));
  assert.equal(sup.changed, true);
  assert.equal(sup.verifyOk, true);

  const hidden = await hostInvalidate({ home, scopeKey, id: "other", now: NOW + 11 });
  assert.equal(hidden.ok, false);
  assert.equal(hidden.error.code, "memory/not-visible");

  const inv = await hostInvalidate({ home, scopeKey, id: "new", reason: "证据撤回", now: NOW + 12 });
  assert.equal(inv.ok, true, JSON.stringify(inv));
  assert.equal(inv.newState, "invalidated");

  const adj = await hostAdjudicate({
    home,
    scopeKey,
    claimIds: ["old", "new"],
    winnerId: "old",
    reason: "旧证据更完整",
    now: NOW + 13,
  });
  assert.equal(adj.ok, true, JSON.stringify(adj));
  assert.equal(adj.verifyOk, true);
  assert.equal(adj.claims.find((c) => c.id === "old").state, "observed");
  assert.equal(adj.claims.find((c) => c.id === "new").state, "invalidated");

  const store = createClaimStore({ root, user: "owner" });
  assert.equal(store.verify().ok, true);
  assert.equal(store.get("claims", "old").state, "observed");
  assert.equal(store.get("claims", "new").state, "invalidated");
  assert.equal(store.get("adjudications", adj.adjudicationId).winnerId, "old");
  assert.equal(fs.existsSync(path.join(root, "adjudications", `${adj.adjudicationId}.json`)), true);
});
