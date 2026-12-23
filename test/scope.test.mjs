import test from "node:test";
import assert from "node:assert/strict";

import {
  SCOPE_KINDS,
  normalizeScopeKey,
  parseScopeKey,
  isScopeVisible,
  sameScope,
  workspaceScopeKey,
  userScopeKey,
  isUnknownScope,
} from "@morning-start/dsh-context-forge-core/contract/scope.mjs";
import { validateClaim } from "@morning-start/dsh-context-forge-core/contract/validate.mjs";
import { closedSet, CONTRACT_VERSION, ERROR_CODES } from "@morning-start/dsh-context-forge-core/contract/names.mjs";

test("scope 规范化：w: 路径体（盘符小写、\\→/、去尾斜杠、保路径大小写）；u: 全小写", () => {
  assert.equal(normalizeScopeKey("D:\\Work\\Demo\\"), "w:d:/Work/Demo");
  assert.equal(normalizeScopeKey("W:E:/a/"), "w:e:/a");
  assert.equal(normalizeScopeKey("U:Owner"), "u:owner");
  assert.equal(normalizeScopeKey("E:\\x"), "w:e:/x", "裸路径按 w: 规范（仅便利用，校验仍要求前缀）");
  assert.equal(normalizeScopeKey(""), "");
  assert.equal(workspaceScopeKey("D:\\Work\\Demo\\"), "w:d:/Work/Demo");
  assert.equal(workspaceScopeKey(""), "");
  assert.equal(workspaceScopeKey("unknown"), "");
  assert.equal(userScopeKey("Owner"), "u:owner");
  assert.equal(userScopeKey(""), "u:owner");
  assert.equal(isUnknownScope("w:unknown"), true);
  assert.equal(isUnknownScope("w:e:/a"), false);
});

test("parseScopeKey：只认 w:/u: 前缀；空体与未知哨兵不算合法 scope", () => {
  assert.deepEqual(parseScopeKey("w:E:/a"), { ok: true, kind: "workspace", value: "e:/a", scopeKey: "w:e:/a" });
  assert.deepEqual(parseScopeKey("u:Owner"), { ok: true, kind: "user", value: "owner", scopeKey: "u:owner" });
  for (const bad of ["", "folder:x", "w:", "u:", "w:unknown", "w:<unknown>", "e:/a"]) {
    assert.equal(parseScopeKey(bad).ok, false, `should reject ${JSON.stringify(bad)}`);
  }
  assert.deepEqual([...SCOPE_KINDS], ["workspace", "user"]);
});

test("isScopeVisible：同 scope / u: 对任意 w: / w: 祖先对子路径 可见；反向、跨域、未知哨兵 不可见", () => {
  const cases = [
    ["w:d:/a", "w:d:/a", true],
    ["w:d:/a", "w:d:/a/sub", true],
    ["w:d:/a/sub", "w:d:/a", false],
    ["w:d:/a", "w:d:/b", false],
    ["u:owner", "w:d:/a", true],
    ["u:owner", "u:owner", true],
    ["u:owner", "u:other", false],
    ["w:d:/a", "u:owner", false],
    ["w:unknown", "w:d:/a", false],
    ["", "w:d:/a", false],
    ["w:d:/a", "", false],
  ];
  for (const [entry, viewer, want] of cases) {
    assert.equal(isScopeVisible(entry, viewer), want, `${entry} -> ${viewer}`);
  }
  assert.equal(sameScope("w:E:/a", "w:e:/a"), true);
  assert.equal(sameScope("w:e:/a", "u:owner"), false);
});

test("validateClaim：坏 scopeKey → scope/format；w:/u: 合法；闭集 12 枚举 / 75 码 / 1.8", () => {
  const base = { id: "c1", kind: "rule", scopeKey: "w:e:/a", support: [{ episode: "ep-abcdefgh", seq: 1, quote: "x" }] };
  assert.equal(validateClaim(base).ok, true, JSON.stringify(validateClaim(base).errors));
  assert.equal(validateClaim({ ...base, scopeKey: "u:owner" }).ok, true);
  for (const bad of ["folder:x", "w:", "", "w:unknown"]) {
    const r = validateClaim({ ...base, scopeKey: bad });
    assert.equal(r.ok, false, `should reject scopeKey ${JSON.stringify(bad)}`);
    assert.ok(r.errors.some((e) => e.code === "scope/format" || e.code === "claim/scopeKey"), JSON.stringify(r.errors.map((e) => e.code)));
    if (bad !== "") assert.ok(r.errors.some((e) => e.code === "scope/format"), `${bad} → scope/format`);
  }
  const cs = closedSet();
  assert.equal(CONTRACT_VERSION, 1.8);
  assert.deepEqual(cs.enums.scopeKinds, ["workspace", "user"]);
  assert.equal(Object.keys(cs.enums).length, 12);
  assert.equal(cs.errorCodes.length, 75);
  assert.ok(ERROR_CODES.includes("scope/format"));
});
