import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { DIGEST_SOURCE_KIND, LEGACY_DIGEST_SOURCE_KINDS, isDigestMessage, hasDigestMessage, renderDigestMessage } from "@morning-start/dsh-context-forge-sdk/contract/digest-message.mjs";
import { API_PATH } from "../plugin/route.mjs";
import { REGISTRY } from "@morning-start/dsh-context-forge-sdk/index.mjs";
import { DEFAULT_AUTO_POLICY } from "@morning-start/dsh-context-forge-sdk/contract/auto.mjs";
import { handleApi, selectionPath, readSavedSelection } from "../plugin/api.mjs";
import { readAutoPolicy, readSelection } from "../plugin/auto-hook.mjs";
import { readMemoryPolicy, loadMemoryAutoState, saveMemoryAutoState, memoryAutoStatePath } from "../plugin/memory-auto.mjs";
import { readLastExtraction, lastExtractionPath } from "../plugin/extract-once.mjs";
import { initialState, loadAutoState, saveAutoState, autoStateDir } from "../plugin/auto-state.mjs";
import { configPath, legacyConfigPath, statePath } from "../plugin/paths.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (...p) => fs.readFileSync(path.join(root, ...p), "utf8");
const tmpHome = () => fs.mkdtempSync(path.join(os.tmpdir(), "cmc-rename-"));
const LEGACY = "compress-memory-container";

test("rename：包名 / 行 id / API 路径 / schema $id 都是新名 dsh-context-forge", () => {
  const pkg = JSON.parse(read("package.json"));
  assert.equal(pkg.name, "@morning-start/dsh-context-forge");
  assert.equal(API_PATH, "/context-forge/api");
  const patch = read("cordis.patch.yml");
  assert.match(patch, /^\s*- id: dsh-context-forge\s*$/m);
  assert.match(patch, /^\s*name: '@morning-start\/dsh-context-forge'\s*$/m);
  assert.ok(JSON.parse(read("packages", "sdk", "contract", "schema.json")).$id.endsWith("/dsh-context-forge/contract/schema.json"));
  const client = read("client.js");
  assert.ok(client.includes('id: "@morning-start/dsh-context-forge"'));
  assert.ok(client.includes('const API = "/context-forge/api";'));
  assert.ok(client.includes('id: "context-forge"'));
  assert.equal(client.includes('compress-memory-container'), false, 'client 不残留旧名');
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

test("rename：旧配置文件在新文件不存在时仍被读到（selection / autoPolicy / memoryAuto）；新文件优先", () => {
  const home = tmpHome();
  fs.writeFileSync(path.join(home, `${LEGACY}.json`), JSON.stringify({
    version: 1,
    selection: { compression: "user-constraint-first", memory: "rule-recency-recall", extraction: null },
    autoPolicy: { ...DEFAULT_AUTO_POLICY, enabled: false },
    memoryAuto: { afterTurns: 2, afterSteps: 0, afterCompressions: 0 },
  }));
  assert.equal(readSavedSelection(home).compression, "user-constraint-first");
  assert.equal(readSavedSelection(home).extraction, null);
  assert.equal(readAutoPolicy(home).enabled, false);
  assert.equal(readMemoryPolicy(home).afterTurns, 2);
  const sel = readSelection(home, REGISTRY);
  assert.equal(sel.compression, "user-constraint-first");
  assert.equal("extraction" in sel, false, "旧配置的显式 extraction:null 仍表示关闭写入");

  // 新文件存在 → 新文件优先；新文件没写的字段不再回退旧文件
  fs.writeFileSync(configPath(home), JSON.stringify({ version: 1, selection: { compression: "failure-first-extractive", memory: "lexical-claim-recall" } }));
  assert.equal(readSavedSelection(home).compression, "failure-first-extractive");
  assert.equal(readAutoPolicy(home).enabled, true, "新文件没有 autoPolicy → 默认（不再看旧文件）");

  // 新文件坏 JSON → 当没有配置（不看旧文件）
  fs.writeFileSync(configPath(home), "{broken");
  assert.equal(readSavedSelection(home), null);
  assert.equal(readAutoPolicy(home).enabled, true);
});

test("rename：save 写新配置 context-forge.json、删旧配置文件、保留其它字段；reset 只清 selection（其它字段保留）", () => {
  const home = tmpHome();
  fs.writeFileSync(legacyConfigPath(home), JSON.stringify({
    version: 1,
    selection: { compression: "failure-first-extractive", memory: "lexical-claim-recall" },
    autoPolicy: { ...DEFAULT_AUTO_POLICY, enabled: false },
    memoryAuto: { afterTurns: 3 },
  }));
  assert.equal(selectionPath(home), configPath(home));
  const out = handleApi({ action: "save", selection: { compression: "user-constraint-first", memory: "rule-recency-recall", extraction: "user-constraint-extractive" } }, { home, registry: REGISTRY });
  assert.equal(out.status, 200);
  assert.ok(fs.existsSync(configPath(home)), "写新文件");
  assert.equal(fs.existsSync(legacyConfigPath(home)), false, "旧配置删掉");
  const disk = JSON.parse(fs.readFileSync(configPath(home), "utf8"));
  assert.equal(disk.selection.compression, "user-constraint-first");
  assert.deepEqual(disk.autoPolicy, { ...DEFAULT_AUTO_POLICY, enabled: false }, "迁移保留 autoPolicy");
  assert.deepEqual(disk.memoryAuto, { afterTurns: 3 }, "迁移保留 memoryAuto");

  fs.writeFileSync(legacyConfigPath(home), JSON.stringify({ version: 1, selection: { compression: "failure-first-extractive", memory: "lexical-claim-recall" } }));
  const reset = handleApi({ action: "reset" }, { home, registry: REGISTRY });
  assert.equal(reset.status, 200);
  assert.ok(fs.existsSync(configPath(home)), "A1：reset 只清 selection → 还有其它字段时新配置保留");
  const after = JSON.parse(fs.readFileSync(configPath(home), "utf8"));
  assert.equal("selection" in after, false, "selection 已清");
  assert.deepEqual(after.autoPolicy, { ...DEFAULT_AUTO_POLICY, enabled: false }, "reset 保留 autoPolicy");
  assert.deepEqual(after.memoryAuto, { afterTurns: 3 }, "reset 保留 memoryAuto");
  assert.equal(fs.existsSync(legacyConfigPath(home)), false, "reset 也删旧配置");
});

test("rename：旧状态目录只读回退（auto / memory-auto / extract-last）；新写入落新目录", () => {
  const home = tmpHome();
  const sid = "session-abc12345";

  // 自动压缩状态：旧目录可读，保存落新目录
  fs.mkdirSync(path.join(home, LEGACY, "auto"), { recursive: true });
  const st = { ...initialState(sid), autoRuns: 3 };
  fs.writeFileSync(path.join(home, LEGACY, "auto", `${sid}.json`), JSON.stringify(st));
  assert.equal(loadAutoState(home, sid).autoRuns, 3, "旧 auto 状态可读");
  const savedFile = saveAutoState(home, sid, loadAutoState(home, sid));
  assert.ok(savedFile.startsWith(autoStateDir(home)));
  assert.ok(savedFile.startsWith(path.join(home, "context-forge", "auto")));
  assert.ok(fs.existsSync(path.join(home, "context-forge", "auto", `${sid}.json`)), "新写入落新目录");
  assert.deepEqual(loadAutoState(home, sid), st);

  // 自动记忆状态：旧目录可读，保存落新目录
  fs.mkdirSync(path.join(home, LEGACY, "memory-auto"), { recursive: true });
  fs.writeFileSync(path.join(home, LEGACY, "memory-auto", `${sid}.json`), JSON.stringify({ lastSeq: 42, sinceLast: { turns: 1, steps: 2, compressions: 3 }, lastRunAt: 123 }));
  const ms = loadMemoryAutoState(home, sid);
  assert.equal(ms.lastSeq, 42, "旧 memory-auto 状态可读");
  assert.deepEqual(ms.sinceLast, { turns: 1, steps: 2, compressions: 3 });
  saveMemoryAutoState(home, sid, ms);
  assert.ok(memoryAutoStatePath(home, sid).startsWith(statePath(home, "memory-auto")));
  assert.ok(fs.existsSync(memoryAutoStatePath(home, sid)), "新写入落新目录");
  assert.equal(loadMemoryAutoState(home, sid).lastSeq, 42);

  // 最近一次提取结果：旧目录可读；新路径是新目录
  fs.writeFileSync(path.join(home, LEGACY, "extract-last.json"), JSON.stringify({ ok: true, accepted: 7 }));
  assert.equal(readLastExtraction(home).accepted, 7, "旧 extract-last 可读");
  assert.equal(lastExtractionPath(home), path.join(home, "context-forge", "extract-last.json"));
});
