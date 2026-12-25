import test from "node:test";
import assert from "node:assert/strict";

import { recordedByOf, stampClaimProvenance } from "@morning-start/dsh-context-forge-sdk/infra/claim-provenance.mjs";

test("claim provenance：补 _store.recordedBy，不改入参；已有溯源不覆盖；可幂等重跑", () => {
  const original = { id: "x-1", text: "a", _store: { createdAt: 1 } };
  const stamped = stampClaimProvenance([original], { algorithm: " user-constraint-extractive ", version: "1.0.0", at: 123 });
  assert.equal(original._store.recordedBy, undefined, "不改原对象");
  assert.equal(stamped[0].id, "x-1");
  assert.deepEqual(stamped[0]._store, {
    createdAt: 1,
    recordedBy: { algorithm: "user-constraint-extractive", version: "1.0.0", at: 123 },
  });
  assert.deepEqual(recordedByOf(stamped[0]), { algorithm: "user-constraint-extractive", version: "1.0.0", at: 123 });

  const again = stampClaimProvenance(stamped, { algorithm: "another-algorithm", at: 999 });
  assert.equal(again[0]._store.recordedBy.algorithm, "user-constraint-extractive", "首次记录的算法不被后续写入覆盖");

  const legacy = { id: "x-2", text: "b" };
  assert.equal(recordedByOf(legacy), null);
  assert.equal(recordedByOf({ _store: { recordedBy: { algorithm: "  " } } }), null);
  assert.equal(stampClaimProvenance([legacy], { algorithm: " " })[0]._store, undefined, "空算法不写溯源");
});
