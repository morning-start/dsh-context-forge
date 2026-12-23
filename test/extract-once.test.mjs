import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { extractOnce, readLastExtraction, findSessionsByPrefix } from "../plugin/extract-once.mjs";
import { handleApi } from "../plugin/api.mjs";
import { createRegistry } from "@morning-start/dsh-context-forge-core/contract/registry.mjs";
import { REGISTRY } from "@morning-start/dsh-context-forge-core/index.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");
const SID = "session-abcdefgh-1111-2222-3333-444455556666";

function tmpHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "cmc-extract-"));
}

function writeLog(home, events) {
  const dir = path.join(home, "sessions", "--C-Users-Hanes--", SID);
  fs.mkdirSync(dir, { recursive: true });
  const lines = [JSON.stringify({ type: "session", version: 4, id: SID }), ...events.map((e) => JSON.stringify(e))].join("\n") + "\n";
  fs.writeFileSync(path.join(dir, "session.v4.jsonl.zstd"), zlib.zstdCompressSync(Buffer.from(lines, "utf8")));
  return dir;
}

const ev = (seq, text, kind = "user") => ({
  type: "user/message", seq, time: seq, data: { content: [{ type: "text", text }], ...(kind ? { source: { kind } } : {}) },
});
const goodEvents = () => [ev(1, "提交前必须跑测试，真实用户目标：不要动 app/"), ev(2, "记得先备份再改配置"), ev(3, "今天天气不错")];

const configWith = (home, extraction) => {
  // extraction: null = 明确「不提取」（v1.8：缺省字段 = 用默认的 UCE）
  const sel = { compression: "failure-first-extractive", memory: "lexical-claim-recall" };
  if (extraction === null) sel.extraction = null;
  else if (extraction) sel.extraction = extraction;
  fs.writeFileSync(path.join(home, "context-forge.json"), JSON.stringify({ version: 1, selection: sel }));
};

test("extractOnce：好 provider → ok:true · accepted=n · 不写 store；lastExtraction 落盘；state 能读到", async () => {
  const home = tmpHome();
  writeLog(home, goodEvents());
  configWith(home, "user-constraint-extractive");
  const res = await extractOnce({ home, sessionPrefix: "abcdefgh", scope: "w:e:/a", limit: 5, registry: REGISTRY });
  assert.equal(res.ok, true, JSON.stringify(res.errors));
  assert.equal(res.provider, "user-constraint-extractive");
  assert.equal(res.episode, "ep-abcdefgh");
  assert.equal(res.sessionId, SID);
  assert.ok(res.claims >= 1);
  assert.equal(res.accepted, res.claims);
  assert.deepEqual(res.errors, []);
  assert.equal(typeof res.elapsedMs, "number");
  assert.equal(fs.existsSync(path.join(home, "memory-context")), false, "不写 claim store");
  const last = readLastExtraction(home);
  assert.equal(last.ok, true);
  assert.equal(last.accepted, res.accepted);
  const st = handleApi({ action: "state" }, { home, registry: REGISTRY });
  assert.equal(st.body.lastExtraction.ok, true);
  assert.equal(st.body.lastExtraction.provider, "user-constraint-extractive");
});

test("extractOnce：没给 scope / 找不到会话 / 没选 provider → 可读 error，而不是 throw", async () => {
  const home = tmpHome();
  writeLog(home, goodEvents());
  const noScope = await extractOnce({ home, sessionPrefix: "abcdefgh", scope: "", registry: REGISTRY });
  assert.equal(noScope.ok, false);
  assert.match(noScope.error, /scope/i);
  const noSession = await extractOnce({ home, sessionPrefix: "zzzz-nope", scope: "w:e:/a", registry: REGISTRY });
  assert.equal(noSession.ok, false);
  assert.match(noSession.error, /没有匹配/);
  configWith(home, null);
  const noProvider = await extractOnce({ home, sessionPrefix: "abcdefgh", scope: "w:e:/a", registry: REGISTRY });
  assert.equal(noProvider.ok, false);
  assert.match(noProvider.error, /没有选中 extraction provider/);
});

test("extractOnce：改一字引文 → extract/quote、accepted 0；超 limit → extract/limit；0 条 → ok:true accepted 0", async () => {
  const home = tmpHome();
  writeLog(home, goodEvents());
  const goodQuote = "提交前必须跑测试";

  const badQuote = { id: "bad-quote", version: 1, title: "x", deterministic: true, usesModel: false, run: (s) => [{ id: "c1", kind: "rule", scopeKey: s.scopeKey, state: "observed", text: goodQuote, support: [{ episode: s.episode, seq: s.events[0].seq, quote: "改过的引文" }] }] };
  const regBad = createRegistry({ compression: REGISTRY.list("compression"), memory: REGISTRY.list("memory"), extraction: [badQuote] });
  const rBad = await extractOnce({ home, sessionPrefix: "abcdefgh", scope: "w:e:/a", limit: 5, providerId: "bad-quote", registry: regBad });
  assert.equal(rBad.ok, false);
  assert.equal(rBad.accepted, 0);
  assert.ok(rBad.errors.some((e) => e.code === "extract/quote"), JSON.stringify(rBad.errors));

  const over = { id: "over-limit", version: 1, title: "x", deterministic: true, usesModel: false, run: (s) => [1, 2, 3].map((i) => ({ id: "c" + i, kind: "rule", scopeKey: s.scopeKey, state: "observed", text: goodQuote, support: [{ episode: s.episode, seq: 1, quote: goodQuote }] })) };
  const regOver = createRegistry({ compression: REGISTRY.list("compression"), memory: REGISTRY.list("memory"), extraction: [over] });
  const rOver = await extractOnce({ home, sessionPrefix: "abcdefgh", scope: "w:e:/a", limit: 1, providerId: "over-limit", registry: regOver });
  assert.equal(rOver.ok, false);
  assert.ok(rOver.errors.some((e) => e.code === "extract/limit"), JSON.stringify(rOver.errors));

  const empty = { id: "empty-one", version: 1, title: "x", deterministic: true, usesModel: false, run: () => [] };
  const regEmpty = createRegistry({ compression: REGISTRY.list("compression"), memory: REGISTRY.list("memory"), extraction: [empty] });
  const rEmpty = await extractOnce({ home, sessionPrefix: "abcdefgh", scope: "w:e:/a", limit: 5, providerId: "empty-one", registry: regEmpty });
  assert.equal(rEmpty.ok, true);
  assert.equal(rEmpty.accepted, 0);
  assert.equal(rEmpty.claims, 0);
});

test("extract:once CLI：--json 退出 0 并输出同结构；被拒退出 1", () => {
  const home = tmpHome();
  writeLog(home, goodEvents());
  configWith(home, "user-constraint-extractive");
  const stdout = execFileSync(process.execPath, ["scripts/extract-once.mjs", "--session", "abcdefgh", "--scope", "w:e:/a", "--limit", "5", "--home", home, "--json"], { cwd: repoRoot, encoding: "utf8" });
  const out = JSON.parse(stdout);
  assert.equal(out.ok, true);
  assert.equal(out.provider, "user-constraint-extractive");
  assert.ok(out.accepted >= 1);
  let code = 0;
  let text = "";
  try {
    execFileSync(process.execPath, ["scripts/extract-once.mjs", "--session", "nope-not-here", "--scope", "w:e:/a", "--home", home, "--json"], { cwd: repoRoot, encoding: "utf8" });
  } catch (error) {
    code = error.status ?? 1;
    text = `${error.stdout ?? ""}${error.stderr ?? ""}`;
  }
  assert.equal(code, 1);
  assert.equal(JSON.parse(text).ok, false);
});

test("API action:extract（async）→ 同结构；state 的 lastExtraction 随之更新", async () => {
  const home = tmpHome();
  writeLog(home, goodEvents());
  const out = await handleApi({ action: "extract", session: "abcdefgh", scope: "w:e:/a", limit: 5, provider: "user-constraint-extractive" }, { home, registry: REGISTRY });
  assert.equal(out.status, 200);
  assert.equal(out.body.ok, true);
  assert.equal(out.body.extraction.ok, true);
  assert.ok(out.body.extraction.accepted >= 1);
  const st = handleApi({ action: "state" }, { home, registry: REGISTRY });
  assert.equal(st.body.lastExtraction.accepted, out.body.extraction.accepted);
});

test("findSessionsByPrefix：真实 home 的裸 UUID 会话目录也命中（混合命名）；extractOnce 跑通 ep-<前8位>", async () => {
  const home = tmpHome();
  const bareSid = "02cd0466-ee3c-4e3d-9039-10898f230a68";
  const dir = path.join(home, "sessions", "--E-Bireturn-dsh-bireturn-worker--", bareSid);
  fs.mkdirSync(dir, { recursive: true });
  const lines = [JSON.stringify({ type: "session", version: 4, id: bareSid }), ...goodEvents().map((e) => JSON.stringify(e))].join("\n") + "\n";
  fs.writeFileSync(path.join(dir, "session.v4.jsonl.zstd"), zlib.zstdCompressSync(Buffer.from(lines, "utf8")));
  const found = findSessionsByPrefix(home, "02cd0466");
  assert.equal(found.ok, true);
  assert.equal(found.hits.length, 1, JSON.stringify(found.hits));
  assert.equal(found.hits[0].sid, bareSid);
  assert.equal(findSessionsByPrefix(home, "session-02cd0466").hits.length, 1, "带 session- 前缀也能命中裸目录");
  const res = await extractOnce({ home, sessionPrefix: "02cd0466", scope: "w:e:/Bireturn/dsh-bireturn-worker", limit: 5, providerId: "user-constraint-extractive", registry: REGISTRY, saveLast: false });
  assert.equal(res.ok, true, JSON.stringify(res.errors));
  assert.equal(res.sessionId, bareSid);
  assert.equal(res.episode, "ep-02cd0466");
  assert.ok(res.accepted >= 1);
});

test("extractOnce v1.8：不给 --scope 时从 header.cwd 推；--write 经注入 createStore 写库（默认预览不写）", async () => {
  const home = tmpHome();
  const sid = SID;
  const dir = path.join(home, "sessions", "--D-work-demo--", sid);
  fs.mkdirSync(dir, { recursive: true });
  const header = { type: "session", version: 4, id: sid, cwd: "D:\\work\\demo" };
  const lines = [JSON.stringify(header), ...goodEvents().map((e) => JSON.stringify(e))].join("\n") + "\n";
  fs.writeFileSync(path.join(dir, "session.v4.jsonl.zstd"), zlib.zstdCompressSync(Buffer.from(lines, "utf8")));
  configWith(home, "user-constraint-extractive");
  const calls = [];
  const fakeStore = {
    ensureDirs: () => calls.push("ensureDirs"),
    putMany: (kind, claims) => { calls.push(`putMany:${kind}:${claims.length}`); return { total: claims.length, written: claims.length, unchanged: 0 }; },
    writeManifest: () => calls.push("writeManifest"),
    verify: () => { calls.push("verify"); return { ok: true, errors: [] }; },
  };
  const createStore = (o) => { calls.push(`createStore:${o.root}`); return fakeStore; };
  const preview = await extractOnce({ home, sessionPrefix: "abcdefgh", registry: REGISTRY, createStore, saveLast: false });
  assert.equal(preview.ok, true, JSON.stringify(preview.errors));
  assert.equal(preview.scopeKey, "w:d:/work/demo", "scope 从 header.cwd 推");
  assert.ok(preview.accepted >= 1);
  assert.equal(calls.length, 0, "默认只读预览，不写库");
  assert.equal("written" in preview, false);
  const res = await extractOnce({ home, sessionPrefix: "abcdefgh", registry: REGISTRY, createStore, saveLast: false, write: true });
  assert.equal(res.ok, true, JSON.stringify(res.errors));
  assert.equal(res.written, res.accepted);
  assert.equal(calls[0], `createStore:${path.join(home, "memory-context")}`);
  assert.ok(calls.includes("ensureDirs") && calls.includes("writeManifest") && calls.includes("verify"), JSON.stringify(calls));
});
