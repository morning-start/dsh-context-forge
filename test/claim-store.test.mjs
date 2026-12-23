import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  createClaimStore,
  readClaimsFromStore,
  encodeId,
  decodeId,
  STORE_DIRS,
  STORE_SCHEMA,
} from "../plugin/claim-store.mjs";
import { writeClaimsToStore, resolveMemoryStore } from "../plugin/memory-store.mjs";

const tmpRoot = () => fs.mkdtempSync(path.join(os.tmpdir(), "forge-claim-store-"));

const CLAIM = Object.freeze({
  id: "x-abc123def4567890",
  kind: "rule",
  scopeKey: "w:e:/work/demo",
  state: "observed",
  text: "提交前必须跑测试。",
  support: [{ episode: "ep-12345678", seq: 9, quote: "提交前必须跑测试。" }],
});

test("claim-store：内置 store 写 claim → 目录/字节/manifest/verify；重放 unchanged 不清时钟；readClaims 可读", () => {
  const root = tmpRoot();
  const s = createClaimStore({ root, user: "owner" });
  assert.deepEqual(s.ensureDirs(), [...STORE_DIRS]);
  for (const d of STORE_DIRS) assert.equal(fs.existsSync(path.join(root, d)), true, `目录 ${d}`);

  const r1 = s.putMany("claims", [CLAIM], { at: 111 });
  assert.equal(r1.total, 1);
  assert.equal(r1.written, 1);
  assert.equal(r1.unchanged, 0);
  const file = path.join(root, "claims", `${CLAIM.id}.json`);
  const raw1 = fs.readFileSync(file, "utf8");
  assert.ok(raw1.endsWith("\n"), "结尾换行");
  assert.ok(raw1.includes(`"createdAt": 111`) && raw1.includes(`"updatedAt": 111`));
  assert.equal(raw1.indexOf('"_store"') < raw1.indexOf('"id"'), true, "深排序：_store 在前（与 longmemory stableText 同字节）");

  const r2 = s.putMany("claims", [CLAIM], { at: 222 });
  assert.equal(r2.written, 0);
  assert.equal(r2.unchanged, 1);
  assert.equal(fs.readFileSync(file, "utf8"), raw1, "同内容重放：文件字节不变（updatedAt 不漂）");

  const m1 = s.writeManifest(333);
  assert.equal(m1.changed, true);
  assert.equal(m1.manifest.schema, STORE_SCHEMA);
  assert.equal(m1.manifest.version, 1);
  assert.equal(m1.manifest.counts.claims, 1);
  assert.equal(m1.manifest.files, 1);
  assert.equal(m1.manifest.createdAt, 333);
  assert.equal(m1.manifest.updatedAt, 333);
  assert.equal(typeof m1.manifest.checksums[`claims/${CLAIM.id}.json`], "string");
  const manifestRaw = fs.readFileSync(path.join(root, "manifest.json"), "utf8");
  const m2 = s.writeManifest(444);
  assert.equal(m2.changed, false, "无变更不重写 manifest");
  assert.equal(fs.readFileSync(path.join(root, "manifest.json"), "utf8"), manifestRaw);

  const v = s.verify();
  assert.equal(v.ok, true, JSON.stringify(v.errors));
  assert.equal(v.files, 1);
  assert.equal(v.claims, 1);
  assert.deepEqual(v.checked, { files: 1, claims: 1 });

  // 追加两条新 claim → manifest 变更；createdAt 保留
  const r3 = s.putMany("claims", [{ ...CLAIM, id: "x-second", text: "第二条" }, { ...CLAIM, id: "x-third", text: "第三条" }], { at: 555 });
  assert.equal(r3.written, 2, "新 id 各写 1 条");
  const m3 = s.writeManifest(666);
  assert.equal(m3.changed, true);
  assert.equal(m3.manifest.createdAt, 333);
  assert.equal(m3.manifest.counts.claims, 3);

  const read = readClaimsFromStore(root);
  assert.equal(read.ok, true);
  assert.equal(read.total, 3);
  assert.equal(read.broken, 0);
  assert.equal(read.claims.find((c) => c.id === CLAIM.id).text, CLAIM.text);
  fs.rmSync(root, { recursive: true, force: true });
});

test("claim-store：verify 能红——篡改 claim 字节 → checksum-mismatch；删 manifest → manifest/missing；坏 JSON 旧文件拒绝覆盖", () => {
  const root = tmpRoot();
  const s = createClaimStore({ root });
  s.ensureDirs();
  s.putMany("claims", [CLAIM], { at: 1 });
  s.writeManifest(2);
  assert.equal(s.verify().ok, true);

  const file = path.join(root, "claims", `${CLAIM.id}.json`);
  const raw = fs.readFileSync(file, "utf8");
  fs.writeFileSync(file, raw.replace("提交前必须跑测试。", "被改过了。"), "utf8");
  const tampered = s.verify();
  assert.equal(tampered.ok, false);
  assert.ok(tampered.errors.some((e) => e.code === "manifest/checksum-mismatch"));
  fs.writeFileSync(file, raw, "utf8");
  assert.equal(s.verify().ok, true);

  fs.rmSync(path.join(root, "manifest.json"));
  const missing = s.verify();
  assert.equal(missing.ok, false);
  assert.equal(missing.errors[0].code, "manifest/missing");

  // 旧文件损坏 ⇒ 拒绝覆盖（不静默丢数据）
  fs.writeFileSync(file, "{ not json", "utf8");
  assert.throws(() => s.putMany("claims", [CLAIM], { at: 9 }), /损坏|拒绝覆盖/);
  fs.rmSync(root, { recursive: true, force: true });
});

test("claim-store：id 编码与 longmemory 相同（非法字符 %XX）；readClaimsFromStore 空/缺目录显式报错", () => {
  const id = "x-a/b:c";
  assert.equal(encodeId(id), "x-a%2Fb%3Ac");
  assert.equal(decodeId(encodeId(id)), id);
  const root = tmpRoot();
  const s = createClaimStore({ root });
  s.ensureDirs();
  s.putMany("claims", [{ ...CLAIM, id }], { at: 1 });
  assert.equal(fs.existsSync(path.join(root, "claims", "x-a%2Fb%3Ac.json")), true);
  assert.equal(s.list("claims")[0].id, id);
  assert.equal(s.get("claims", id).id, id);
  assert.equal(s.writeManifest(2).changed, true);
  assert.equal(s.verify().ok, true, "编码 id 的 claim 也过 verify（id 与文件名 decode 后相等）");
  fs.rmSync(root, { recursive: true, force: true });

  const empty = readClaimsFromStore(path.join(tmpRoot(), "nope"));
  assert.equal(empty.ok, false);
  assert.match(String(empty.error), /claims 目录不存在/);
  const emptyRoot = tmpRoot();
  fs.mkdirSync(path.join(emptyRoot, "claims"));
  assert.deepEqual(readClaimsFromStore(emptyRoot), { ok: true, store: path.resolve(emptyRoot), claims: [], total: 0, broken: 0 });
  fs.rmSync(emptyRoot, { recursive: true, force: true });
});

test("claim-store：writeClaimsToStore 默认走内置 store（不解析 longmemory）→ 临时库落盘 verify ok，读回 claims 条数一致", async () => {
  const root = tmpRoot();
  const storeRoot = path.join(root, "memory-context");
  const resolved = await resolveMemoryStore({ env: {} });
  assert.equal(resolved.ok, true);
  assert.equal(resolved.source, "builtin");
  const res = await writeClaimsToStore({ storeRoot, claims: [CLAIM], at: 1000 });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.written, 1);
  assert.equal(res.unchanged, 0);
  assert.equal(res.verifyOk, true);
  assert.equal(res.storeRoot, storeRoot);
  const s = createClaimStore({ root: storeRoot });
  assert.equal(s.verify().ok, true);
  assert.equal(readClaimsFromStore(storeRoot).total, 1);
  const again = await writeClaimsToStore({ storeRoot, claims: [CLAIM], at: 2000 });
  assert.equal(again.ok, true);
  assert.equal(again.written, 0);
  assert.equal(again.unchanged, 1);
  fs.rmSync(root, { recursive: true, force: true });
});
