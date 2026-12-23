import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { DIGEST_SOURCE_KIND, LEGACY_DIGEST_SOURCE_KINDS, isDigestMessage, hasDigestMessage, renderDigestMessage } from "../contract/digest-message.mjs";
import { API_PATH } from "../plugin/route.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (...p) => fs.readFileSync(path.join(root, ...p), "utf8");

test("rename：包名 / 行 id / API 路径 / schema $id 都是新名 dsh-context-forge", () => {
  const pkg = JSON.parse(read("package.json"));
  assert.equal(pkg.name, "@morning-start/dsh-context-forge");
  assert.equal(API_PATH, "/context-forge/api");
  const patch = read("cordis.patch.yml");
  assert.match(patch, /^\s*- id: dsh-context-forge\s*$/m);
  assert.match(patch, /^\s*name: '@morning-start\/dsh-context-forge'\s*$/m);
  assert.ok(JSON.parse(read("contract", "schema.json")).$id.endsWith("/dsh-context-forge/contract/schema.json"));
  const client = read("client.js");
  assert.ok(client.includes('id: "@morning-start/dsh-context-forge"'));
  assert.ok(client.includes('const API = "/context-forge/api";'));
  assert.ok(client.includes('id: "context-forge"'));
});

test("rename：digest 新写 source.kind = dsh-context-forge；旧值 compress-memory-container 仍按 digest 认", () => {
  assert.equal(DIGEST_SOURCE_KIND, "dsh-context-forge");
  assert.deepEqual([...LEGACY_DIGEST_SOURCE_KINDS], ["compress-memory-container"]);

  const digest = { algorithm: "failure-first-extractive", version: 1, episode: "ep-12345678", items: [{ seq: 1, role: "user", text: "约束" }], dropped: { count: 0 } };
  const m = renderDigestMessage(digest, { id: "d1" });
  assert.equal(m.source.kind, "dsh-context-forge");
  assert.equal(m.source.form, "digest");
  assert.equal(isDigestMessage(m), true);
  assert.equal(hasDigestMessage([m], m.source.digestHash), true);

  const legacy = { role: "user", id: "old", content: [], source: { kind: "compress-memory-container", form: "digest", digestHash: "abc123" } };
  assert.equal(isDigestMessage(legacy), true, "已落盘的旧 digest 不能被当成普通消息");
  assert.equal(hasDigestMessage([legacy], "abc123"), true, "旧 digest 仍能触发幂等");
  assert.equal(hasDigestMessage([legacy], "zzz999"), false);
  assert.equal(isDigestMessage({ source: { kind: "compress-memory-container", form: "other" } }), false);
  assert.equal(isDigestMessage({ source: { kind: "someone-else", form: "digest" } }), false);
});
