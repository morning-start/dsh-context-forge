import test from "node:test";
import assert from "node:assert/strict";

import { createArchiveSignalHandler } from "../plugin/archive-signal.mjs";

test("archive-signal：workspace 全局 archivedSessionIds 新增 → 只对已有上下文的会话调一次 archive；取消归档后再归档会再次触发", () => {
  const calls = [];
  const cache = {
    peek({ sessionId }) {
      if (sessionId !== "s1" && sessionId !== "s2") return null;
      return { archive(input) { calls.push({ kind: "archive", sessionId: input.sessionId, now: input.now }); } };
    },
  };
  const onChanged = createArchiveSignalHandler({ sessionCache: cache, now: () => 123 });
  const change = (ids) => ({ domain: "workspace", table: "", key: "", operation: "put", value: { archivedSessionIds: ids } });

  assert.deepEqual(onChanged(change(["s1", "s3"])), ["s1"], "s3 无上下文不触发；s1 有上下文触发");
  assert.deepEqual(calls, [{ kind: "archive", sessionId: "s1", now: 123 }]);
  assert.deepEqual(onChanged(change(["s1", "s3"])), [], "同一归档集合重复广播不重复触发");
  assert.deepEqual(onChanged(change(["s1", "s2"])), ["s2"]);
  assert.deepEqual(calls.map((c) => c.sessionId), ["s1", "s2"]);
  assert.deepEqual(onChanged(change(["s1"])), [], "取消归档不调 archive");
  assert.deepEqual(onChanged(change(["s1", "s2"])), ["s2"], "取消后再归档会再触发");
  assert.deepEqual(onChanged({ domain: "other", operation: "put", value: { archivedSessionIds: ["s2"] } }), [], "非 workspace 域忽略");
  assert.deepEqual(onChanged({ domain: "workspace", operation: "put", value: {} }), [], "没有 archivedSessionIds 数组忽略");
});
