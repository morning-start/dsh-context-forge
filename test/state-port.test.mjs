import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { createHostStatePort } from "../plugin/state-port.mjs";

test("host state-port：auto/recall/memory 分发 + cap 命名空间状态（读写/枚举/删除）", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "cmc-state-port-"));
  const port = createHostStatePort({ home });

  const capKey = "cap:compression:acme-compress:session-1:hot-state";
  assert.equal(port.save(capKey, { seen: 3 }), true);
  assert.deepEqual(port.load(capKey), { seen: 3 });
  assert.deepEqual(port.keys(), [capKey]);

  assert.equal(port.save("auto:session-1", { version: 1, sessionId: "session-1", autoRuns: 1 }), true);
  assert.equal(port.load("auto:session-1").autoRuns, 1);
  assert.equal(port.remove("auto:session-1"), true);
  assert.equal(port.load("auto:session-1").autoRuns, 0, "auto 状态读不到时按 SDK 语义回 initialState");

  assert.equal(port.remove(capKey), true);
  assert.deepEqual(port.keys(), []);
  assert.equal(port.load(capKey), null);
  assert.equal(port.load("unknown:key"), null);
});
