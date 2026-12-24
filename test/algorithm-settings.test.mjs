import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { REGISTRY, BUILTIN } from "@morning-start/dsh-context-forge-sdk/index.mjs";
import {
  validateSettingsSchema,
  defaultAlgorithmSettings,
  normalizeAlgorithmSettings,
  validateAlgorithmSettings,
  sameAlgorithmSettings,
} from "@morning-start/dsh-context-forge-sdk/contract/algorithm-settings.mjs";
import { validateAlgorithmDescriptor, defineCompressionAlgorithm } from "@morning-start/dsh-context-forge-sdk/contract/provider.mjs";
import { buildCatalog } from "@morning-start/dsh-context-forge-sdk/contract/catalog.mjs";
import { compressSession } from "@morning-start/dsh-context-forge-sdk/algorithms/compression-failure-first.mjs";
import { compressUserConstraintFirst } from "@morning-start/dsh-context-forge-sdk/algorithms/compression-user-constraint-first.mjs";
import { recall } from "@morning-start/dsh-context-forge-sdk/algorithms/memory-lexical.mjs";
import { recallRuleRecency } from "@morning-start/dsh-context-forge-sdk/algorithms/memory-rule-recency.mjs";
import { extractUserConstraints } from "@morning-start/dsh-context-forge-sdk/algorithms/extraction-constraint.mjs";

import { handleApi } from "../plugin/api.mjs";
import { effectiveSettingsFor, allEffectiveAlgorithmSettings, readAlgorithmSettings } from "../plugin/algorithm-settings.mjs";
import { attemptCompression } from "../plugin/compress-core.mjs";
import { recallOnce } from "../plugin/recall-inject.mjs";
import { runExtractionCore } from "../plugin/extract-core.mjs";
import { createClaimStore } from "../plugin/claim-store.mjs";
import { memoryStoreRoot } from "../plugin/memory-store.mjs";

const tmpHome = () => fs.mkdtempSync(path.join(os.tmpdir(), "forge-algo-settings-"));

const ev = (seq, type, text, extra = {}) => ({
  type,
  seq,
  time: seq,
  data: extra.data ?? (type === "user/message" ? { content: [{ type: "text", text }], ...(extra.kind ? { source: { kind: extra.kind } } : {}) } : { message: { content: [{ type: "text", text }] } }),
});

function graphWith(edges) {
  const nodes = { n1: { id: "n1", kind: "user", seq: 1 } };
  const map = {};
  edges.forEach((e, i) => {
    map[`e${i + 1}`] = { id: `e${i + 1}`, from: "n1", to: null, result: e.result ?? "failure", ts: 1, evidence: { start: e.start ?? 1, end: e.end ?? e.seq } };
  });
  return { version: 1, nodes, edges: map };
}

const FFE = REGISTRY.get("compression", "failure-first-extractive");
const LCR = REGISTRY.get("memory", "lexical-claim-recall");
const RPR = REGISTRY.get("memory", "rule-recency-recall");
const UCE = REGISTRY.get("extraction", "user-constraint-extractive");

test("settings schema：5 个内置算法都声明了合法 schema；目录带 settings；坏 schema 被描述符校验拒绝", () => {
  for (const kind of ["compression", "memory", "extraction"]) {
    for (const d of BUILTIN[kind]) {
      assert.equal(validateSettingsSchema(d.settings).ok, true, `${kind}/${d.id} settings schema invalid: ${JSON.stringify(validateSettingsSchema(d.settings).errors)}`);
      assert.ok(Array.isArray(d.settings) && d.settings.length > 0, `${kind}/${d.id} should declare at least one setting`);
      assert.equal(validateAlgorithmDescriptor(kind, d).ok, true);
    }
  }
  const cat = buildCatalog(REGISTRY);
  const ffe = cat.sections[0].algorithms.find((a) => a.id === "failure-first-extractive");
  assert.deepEqual(ffe.settings.map((f) => f.key), ["maxQuoteChars", "recentUserMessages"]);
  assert.equal(ffe.settings[0].default, 200);
  assert.equal(ffe.settings[1].default, 2);
  const rpr = cat.sections[1].algorithms.find((a) => a.id === "rule-recency-recall");
  assert.deepEqual(rpr.settings.map((f) => f.key), ["maxTextChars", "halfLifeDays"]);
  assert.equal(rpr.settings[1].default, 14);
  const uce = cat.sections[2].algorithms.find((a) => a.id === "user-constraint-extractive");
  assert.deepEqual(uce.settings.map((f) => f.key), ["maxQuoteChars"]);

  // 坏 schema：默认值超范围 / 未知 key / 重复 key / select 默认不在选项里 / 坏 type → 不合法
  assert.equal(validateSettingsSchema([{ key: "maxQuoteChars", label: "x", type: "number", default: 5, min: 20 }]).ok, false, "default < min");
  assert.equal(validateSettingsSchema([{ key: "bad-key", label: "x", type: "boolean", default: true }]).ok, false, "non-camelCase key");
  assert.equal(validateSettingsSchema([{ key: "a", label: "x", type: "boolean", default: true }, { key: "a", label: "y", type: "boolean", default: false }]).ok, false, "duplicate key");
  assert.equal(validateSettingsSchema([{ key: "mode", label: "x", type: "select", default: "z", options: [{ value: "a", label: "A" }] }]).ok, false, "default not in options");
  assert.equal(validateSettingsSchema([{ key: "x", label: "x", type: "string", default: "a" }]).ok, false, "unknown type");
  assert.equal(validateSettingsSchema([{ key: "x", label: "x", type: "number", default: 1.5, integer: true }]).ok, false, "integer default must be integer");
  assert.equal(validateSettingsSchema("nope").ok, false);

  // 注册入口（define*）也走同一份校验 → 坏 settings 直接抛 provider/invalid
  assert.throws(
    () => defineCompressionAlgorithm({ id: "bad-settings-algo", version: 1, title: "bad", deterministic: true, usesModel: false, settings: [{ key: "x", label: "x", type: "number", default: 1, min: 5 }], run: () => ({}) }),
    (error) => error && error.code === "provider/invalid",
  );
});

test("normalize / validate：坏值/未知键回落默认；保存级校验报 settings/invalid 并指到字段", () => {
  const schema = FFE.settings;
  assert.deepEqual(normalizeAlgorithmSettings(schema, undefined), { maxQuoteChars: 200, recentUserMessages: 2 });
  assert.deepEqual(normalizeAlgorithmSettings(schema, { maxQuoteChars: 500, recentUserMessages: "x", bogus: 1 }), { maxQuoteChars: 500, recentUserMessages: 2 }, "合法值生效，坏类型/未知键回落默认");
  assert.deepEqual(normalizeAlgorithmSettings(schema, { maxQuoteChars: 5, recentUserMessages: 99 }), { maxQuoteChars: 200, recentUserMessages: 2 }, "超范围回落默认");

  assert.equal(validateAlgorithmSettings(schema, { maxQuoteChars: 500 }).ok, true);
  const low = validateAlgorithmSettings(schema, { maxQuoteChars: 5 });
  assert.equal(low.ok, false);
  assert.equal(low.errors[0].code, "settings/invalid");
  assert.equal(low.errors[0].path, "settings.maxQuoteChars");
  assert.match(low.errors[0].message, /不能小于 20/);
  assert.equal(validateAlgorithmSettings(schema, { maxQuoteChars: 1.5 }).ok, false, "integer 字段要整数");
  assert.equal(validateAlgorithmSettings(schema, { recentUserMessages: true }).ok, false, "number 字段拒绝布尔");
  const unknown = validateAlgorithmSettings(schema, { nope: 1 });
  assert.equal(unknown.ok, false);
  assert.equal(unknown.errors[0].code, "settings/invalid");
  assert.match(unknown.errors[0].message, /unknown setting: nope/);
  assert.equal(validateAlgorithmSettings(schema, null).ok, false);

  assert.deepEqual(defaultAlgorithmSettings(schema), { maxQuoteChars: 200, recentUserMessages: 2 });
  assert.equal(sameAlgorithmSettings(schema, { maxQuoteChars: 200, recentUserMessages: 2 }, defaultAlgorithmSettings(schema)), true);
  assert.equal(sameAlgorithmSettings(schema, { maxQuoteChars: 201, recentUserMessages: 2 }, defaultAlgorithmSettings(schema)), false);
});

test("FFE 读 settings：maxQuoteChars 限制引文；recentUserMessages 控制保留几条真人消息（0 = 不保留）", () => {
  const events = [
    ev(1, "user/message", "第一条非常长的用户要求：请务必在提交前运行全部测试并写入说明文档，不能遗漏。"),
    ev(2, "user/message", "第二条用户要求：同样很长的一段话，需要保留下来放进摘要里供以后参考。"),
    ev(3, "user/message", "第三条用户要求：记得更新 README，这一条也写得很长很长很长。"),
  ];
  const d0 = compressSession({ events, graph: null, episode: "ep-x", budgetTokens: 500 });
  assert.equal(d0.items.filter((i) => i.role === "user").length, 2, "默认最近 2 条");
  assert.deepEqual(d0.items.map((i) => i.seq), [2, 3]);

  const d3 = compressSession({ events, graph: null, episode: "ep-x", budgetTokens: 500, settings: { recentUserMessages: 3 } });
  assert.deepEqual(d3.items.map((i) => i.seq), [1, 2, 3]);

  const dnone = compressSession({ events, graph: null, episode: "ep-x", budgetTokens: 500, settings: { recentUserMessages: 0 } });
  assert.equal(dnone.items.length, 0, "0 = 不要用户消息");
  assert.equal(dnone.dropped.count, 0, "候选为空不等于被丢弃");

  const short = compressSession({ events, graph: null, episode: "ep-x", budgetTokens: 500, settings: { maxQuoteChars: 20 } });
  assert.ok(short.items.length > 0 && short.items.every((i) => [...i.text].length <= 20), "每条引文 ≤ 20 字");
  for (const item of short.items) {
    const raw = events.find((e) => e.seq === item.seq).data.content[0].text;
    assert.ok(raw.includes(item.text), "截断后的引文仍是原文逐字子串");
  }

  // 失败项也受 maxQuoteChars 约束（图里有一条 failure 边）
  const withFailure = compressSession({
    events: [...events, ev(4, "tool/result", "error: something failed in a very long line that should be clipped " + "x".repeat(100))],
    graph: graphWith([{ seq: 4 }]),
    episode: "ep-x",
    budgetTokens: 500,
    settings: { maxQuoteChars: 20, recentUserMessages: 0 },
  });
  assert.equal(withFailure.items.length, 1);
  assert.equal(withFailure.items[0].role, "failure");
  assert.ok([...withFailure.items[0].text].length <= 20);
});

test("UCF / LCR / RPR / UCE 都读各自的 settings", () => {
  // UCF：只限制引文长度
  const userEvents = [ev(1, "user/message", "请务必在提交前运行全部测试并在说明里写清楚所有变更内容，不能遗漏失败用例。")];
  const ucfDefault = compressUserConstraintFirst({ events: userEvents, episode: "ep-x", budgetTokens: 500 });
  const ucfShort = compressUserConstraintFirst({ events: userEvents, episode: "ep-x", budgetTokens: 500, settings: { maxQuoteChars: 20 } });
  assert.ok([...ucfDefault.items[0].text].length > 20);
  assert.equal([...ucfShort.items[0].text].length <= 20, true);
  assert.ok(ucfShort.items[0].text.length > 0);

  // LCR：maxTextChars 只截命中卡片里的正文，cite.quote 仍是原文
  const longText = "提交前必须跑测试并写说明。" + "测试与说明".repeat(12);
  const claim = {
    id: "x-aaaaaaaaaaaaaaaa", kind: "rule", scopeKey: "w:d:/work/demo", state: "observed", text: longText,
    support: [{ episode: "ep-12345678", seq: 9, quote: "提交前必须跑测试并写说明。" }],
  };
  const lcrDefault = recall({ claims: [claim], query: "测试", budgetTokens: 300, limit: 5 });
  assert.equal(lcrDefault.hits.length, 1);
  assert.equal(lcrDefault.hits[0].text, [...longText].slice(0, 200).join(""));
  const lcrShort = recall({ claims: [claim], query: "测试", budgetTokens: 300, limit: 5, settings: { maxTextChars: 20 } });
  assert.equal(lcrShort.hits.length, 1);
  assert.equal([...lcrShort.hits[0].text].length, 20);
  assert.equal(lcrShort.hits[0].cite.quote, "提交前必须跑测试并写说明。", "cite.quote 不受 maxTextChars 影响");

  // RPR：halfLifeDays 越大衰减越慢（旧 claim 的相对分数越高）
  const now = 1_800_000_000_000;
  const DAY = 86400000;
  const mk = (id, ageDays) => ({
    id, kind: "rule", scopeKey: "w:d:/work/demo", state: "observed", text: "提交前必须跑测试",
    support: [{ episode: "ep-12345678", seq: 9, quote: "提交前必须跑测试", occurredAt: now - ageDays * DAY }],
  });
  const claims = [mk("x-new", 0), mk("x-old", 30)];
  const fast = recallRuleRecency({ claims, query: "测试", now, settings: { halfLifeDays: 1 } });
  const slow = recallRuleRecency({ claims, query: "测试", now, settings: { halfLifeDays: 365 } });
  const ratio = (res) => res.hits.find((h) => h.claimId === "x-old").score / res.hits.find((h) => h.claimId === "x-new").score;
  assert.ok(ratio(fast) < ratio(slow), `halfLife 1d 旧项应更吃亏: ${ratio(fast)} vs ${ratio(slow)}`);
  const rprShortClaim = { ...mk("x-new", 0), text: "提交前必须跑测试" + "并且写说明".repeat(10) };
  const rprShort = recallRuleRecency({ claims: [rprShortClaim], query: "测试", now, settings: { maxTextChars: 20 } });
  assert.equal([...rprShort.hits[0].text].length, 20);

  // UCE：maxQuoteChars 限制 quote（逐字前缀）
  const sentence = "提交前必须运行全部测试并且把结果写进说明文档，不能遗漏任何失败用例。";
  const uceEvents = [ev(1, "user/message", sentence)];
  const uceDefault = extractUserConstraints({ events: uceEvents, episode: "ep-x", scopeKey: "w:d:/work/demo" });
  const uceShort = extractUserConstraints({ events: uceEvents, episode: "ep-x", scopeKey: "w:d:/work/demo", settings: { maxQuoteChars: 20 } });
  assert.equal(uceDefault.length, 1);
  assert.equal(uceShort.length, 1);
  assert.equal(uceShort[0].text.length, 20);
  assert.equal(uceShort[0].text, [...sentence].slice(0, 20).join(""));
  assert.equal(uceShort[0].support[0].quote, uceShort[0].text);
});

test("API：state 带 algorithmSettings（有效值=默认）；目录带 settings schema", () => {
  const home = tmpHome();
  const out = handleApi({ action: "state" }, { home, registry: REGISTRY });
  assert.equal(out.status, 200);
  const s = out.body.algorithmSettings;
  assert.deepEqual(s.compression["failure-first-extractive"], { maxQuoteChars: 200, recentUserMessages: 2 });
  assert.deepEqual(s.compression["user-constraint-first"], { maxQuoteChars: 200 });
  assert.deepEqual(s.memory["lexical-claim-recall"], { maxTextChars: 200 });
  assert.deepEqual(s.memory["rule-recency-recall"], { maxTextChars: 200, halfLifeDays: 14 });
  assert.deepEqual(s.extraction["user-constraint-extractive"], { maxQuoteChars: 200 });
  const ffe = out.body.catalog.sections[0].algorithms.find((a) => a.id === "failure-first-extractive");
  assert.equal(ffe.settings.length, 2);
  assert.deepEqual(readAlgorithmSettings(home), {});
  fs.rmSync(home, { recursive: true, force: true });
});

test("API：saveAlgorithmSettings 只改参数（保留 selection/策略/其它算法）；partial 合并；非法值 400 不落盘", () => {
  const home = tmpHome();
  handleApi({ action: "save", selection: { compression: "failure-first-extractive", memory: "lexical-claim-recall", extraction: "user-constraint-extractive" } }, { home, registry: REGISTRY });
  handleApi({ action: "savePolicy", policy: { autoPolicy: { timeoutMs: 1234 } } }, { home, registry: REGISTRY });
  const saved = handleApi({ action: "saveAlgorithmSettings", kind: "compression", id: "failure-first-extractive", settings: { maxQuoteChars: 500 } }, { home, registry: REGISTRY });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.body.algorithmSettings.compression["failure-first-extractive"], { maxQuoteChars: 500, recentUserMessages: 2 });
  assert.equal(saved.body.algorithmSettings.memory["lexical-claim-recall"].maxTextChars, 200, "没动的算法保持默认");
  assert.equal(saved.body.selection.compression, "failure-first-extractive");
  assert.equal(saved.body.autoPolicy.timeoutMs, 1234, "运行策略原样保留");

  const disk = JSON.parse(fs.readFileSync(path.join(home, "context-forge.json"), "utf8"));
  assert.deepEqual(disk.algorithmSettings.compression["failure-first-extractive"], { maxQuoteChars: 500, recentUserMessages: 2 });
  assert.deepEqual(disk.selection, { compression: "failure-first-extractive", memory: "lexical-claim-recall", extraction: "user-constraint-extractive" });
  assert.equal(disk.autoPolicy.timeoutMs, 1234);
  assert.equal(disk.version, 1);

  // partial：只给 recentUserMessages → 与当前有效值（500）合并
  const partial = handleApi({ action: "saveAlgorithmSettings", kind: "compression", id: "failure-first-extractive", settings: { recentUserMessages: 4 } }, { home, registry: REGISTRY });
  assert.equal(partial.status, 200);
  assert.deepEqual(partial.body.algorithmSettings.compression["failure-first-extractive"], { maxQuoteChars: 500, recentUserMessages: 4 });

  // 非法值 / 未知键 / 未知 id / 未知 kind / 未声明 schema 的算法 → 400 且不改盘
  const before = fs.readFileSync(path.join(home, "context-forge.json"), "utf8");
  const low = handleApi({ action: "saveAlgorithmSettings", kind: "compression", id: "failure-first-extractive", settings: { maxQuoteChars: 3 } }, { home, registry: REGISTRY });
  assert.equal(low.status, 400);
  assert.equal(low.body.error.code, "settings/invalid");
  assert.equal(low.body.error.path, "settings.maxQuoteChars");
  const bogus = handleApi({ action: "saveAlgorithmSettings", kind: "compression", id: "failure-first-extractive", settings: { nope: 1 } }, { home, registry: REGISTRY });
  assert.equal(bogus.status, 400);
  assert.equal(bogus.body.error.code, "settings/invalid");
  const ghost = handleApi({ action: "saveAlgorithmSettings", kind: "compression", id: "ghost", settings: { maxQuoteChars: 500 } }, { home, registry: REGISTRY });
  assert.equal(ghost.status, 400);
  assert.equal(ghost.body.error.code, "selection/unknown");
  const badKind = handleApi({ action: "saveAlgorithmSettings", kind: "nope", id: "x", settings: {} }, { home, registry: REGISTRY });
  assert.equal(badKind.status, 400);
  assert.equal(badKind.body.error.code, "settings/invalid");
  assert.equal(fs.readFileSync(path.join(home, "context-forge.json"), "utf8"), before, "坏请求不写盘");

  // 存回默认值 → 条目被移除（配置里只留动过的算法）
  const back = handleApi({ action: "saveAlgorithmSettings", kind: "compression", id: "failure-first-extractive", settings: { maxQuoteChars: 200, recentUserMessages: 2 } }, { home, registry: REGISTRY });
  assert.equal(back.status, 200);
  assert.deepEqual(back.body.algorithmSettings.compression["failure-first-extractive"], { maxQuoteChars: 200, recentUserMessages: 2 });
  const disk2 = JSON.parse(fs.readFileSync(path.join(home, "context-forge.json"), "utf8"));
  assert.equal(disk2.algorithmSettings, undefined, "全部回到默认 → 不留条目");
  assert.deepEqual(disk2.selection, { compression: "failure-first-extractive", memory: "lexical-claim-recall", extraction: "user-constraint-extractive" }, "其它字段仍然保留");

  // 两个算法各自保存；reset 只清指定那个
  handleApi({ action: "saveAlgorithmSettings", kind: "compression", id: "failure-first-extractive", settings: { maxQuoteChars: 300 } }, { home, registry: REGISTRY });
  handleApi({ action: "saveAlgorithmSettings", kind: "memory", id: "rule-recency-recall", settings: { halfLifeDays: 30 } }, { home, registry: REGISTRY });
  const resetOne = handleApi({ action: "resetAlgorithmSettings", kind: "compression", id: "failure-first-extractive" }, { home, registry: REGISTRY });
  assert.equal(resetOne.status, 200);
  assert.deepEqual(resetOne.body.algorithmSettings.compression["failure-first-extractive"], { maxQuoteChars: 200, recentUserMessages: 2 });
  assert.equal(resetOne.body.algorithmSettings.memory["rule-recency-recall"].halfLifeDays, 30, "其它算法的参数不受影响");
  const resetAll = handleApi({ action: "resetAlgorithmSettings" }, { home, registry: REGISTRY });
  assert.equal(resetAll.status, 200);
  assert.equal(resetAll.body.algorithmSettings.memory["rule-recency-recall"].halfLifeDays, 14);
  assert.equal(JSON.parse(fs.readFileSync(path.join(home, "context-forge.json"), "utf8")).algorithmSettings, undefined);
  fs.rmSync(home, { recursive: true, force: true });
});

test("宿主读取：effectiveSettingsFor / allEffectiveAlgorithmSettings 读配置里的值并回落默认", () => {
  const home = tmpHome();
  fs.writeFileSync(path.join(home, "context-forge.json"), JSON.stringify({
    version: 1,
    algorithmSettings: {
      compression: { "failure-first-extractive": { maxQuoteChars: 321, recentUserMessages: "坏值", extra: 1 } },
      memory: { "rule-recency-recall": { halfLifeDays: 30 } },
    },
  }));
  assert.deepEqual(effectiveSettingsFor(home, "compression", FFE), { maxQuoteChars: 321, recentUserMessages: 2 }, "坏值/未知键被忽略");
  assert.deepEqual(effectiveSettingsFor(home, "memory", RPR), { maxTextChars: 200, halfLifeDays: 30 });
  assert.deepEqual(effectiveSettingsFor(home, "memory", LCR), { maxTextChars: 200 }, "没存过 → 默认");
  assert.deepEqual(effectiveSettingsFor(home, "extraction", UCE), { maxQuoteChars: 200 });
  const all = allEffectiveAlgorithmSettings(home, REGISTRY);
  assert.equal(all.compression["failure-first-extractive"].maxQuoteChars, 321);
  assert.equal(all.memory["rule-recency-recall"].halfLifeDays, 30);

  // 配置文件坏掉 → 回落默认，不抛
  fs.writeFileSync(path.join(home, "context-forge.json"), "{broken");
  assert.deepEqual(effectiveSettingsFor(home, "compression", FFE), { maxQuoteChars: 200, recentUserMessages: 2 });
  assert.deepEqual(readAlgorithmSettings(home), {});
  fs.rmSync(home, { recursive: true, force: true });
});

test("压缩通道：attemptCompression 把有效参数放进 algorithm.run 的 input.settings，摘要按参数字数截断", async () => {
  const home = tmpHome();
  fs.writeFileSync(path.join(home, "context-forge.json"), JSON.stringify({ version: 1, algorithmSettings: { compression: { "failure-first-extractive": { maxQuoteChars: 20 } } } }));
  const longUser = "请务必在提交前运行全部测试并把结果写进说明文档，不能遗漏任何失败用例。" + "补充说明".repeat(1500);
  const events = [
    { type: "system/message", seq: 0, time: 0, data: { message: { role: "system", content: "sys" } } },
    { type: "user/message", seq: 1, time: 1, data: { role: "user", content: [{ type: "text", text: longUser }] } },
    { type: "assistant/message", seq: 2, time: 2, data: { message: { role: "assistant", content: [{ type: "text", text: "ok" }] } } },
    { type: "user/message", seq: 3, time: 3, data: { role: "user", content: [{ type: "text", text: "第二轮" }] } },
    { type: "assistant/message", seq: 4, time: 4, data: { message: { role: "assistant", content: [{ type: "text", text: "ok2" }] } } },
    { type: "user/message", seq: 5, time: 5, data: { role: "user", content: [{ type: "text", text: "第三轮" }] } },
    { type: "assistant/message", seq: 6, time: 6, data: { message: { role: "assistant", content: [{ type: "text", text: "ok3" }] } } },
  ];
  const nodes = events.map((e) => e.seq);
  const appendCalls = [];
  const session = {
    surface: { get nodes() { return nodes.slice(); } },
    eventAt: (seq) => events[seq],
    deriveEventMessage: (e) => (e.type === "user/message" ? e.data : e.data.message),
    snapshotEvents: () => events.slice(),
    append: (type, data, opts) => { appendCalls.push({ type, data, opts }); return { seq: 99, type, data }; },
  };
  const algo = REGISTRY.get("compression", "failure-first-extractive");
  const out = await attemptCompression({ home, session, sessionId: "session-test-1234", algorithm: algo, events, windowTokens: 20000, keepRecentTurns: 2, now: () => 1000 });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.digest.items.length, 1);
  assert.equal(out.digest.items[0].role, "user");
  assert.ok([...out.digest.items[0].text].length <= 20, `text should be clipped to 20: ${out.digest.items[0].text}`);
  assert.ok(longUser.startsWith(out.digest.items[0].text));
  assert.equal(appendCalls.length, 1);
  assert.equal(appendCalls[0].opts.surfaceOp.op, "replace");
  fs.rmSync(home, { recursive: true, force: true });
});

test("记忆通道：recallOnce 把 algorithmSettings.memory[id] 传给所选算法（LCR maxTextChars 生效）", async () => {
  const home = tmpHome();
  const SCOPE = "w:d:/work/demo";
  const longText = "提交前必须跑测试并写说明。" + "测试与说明".repeat(12);
  fs.writeFileSync(path.join(home, "context-forge.json"), JSON.stringify({
    version: 1,
    selection: { compression: "failure-first-extractive", memory: "lexical-claim-recall", extraction: "user-constraint-extractive" },
    algorithmSettings: { memory: { "lexical-claim-recall": { maxTextChars: 20 } } },
  }));
  const root = memoryStoreRoot(home);
  const store = createClaimStore({ root });
  store.ensureDirs();
  store.putMany("claims", [{
    id: "x-aaaaaaaaaaaaaaaa", kind: "rule", scopeKey: SCOPE, state: "observed", text: longText,
    support: [{ episode: "ep-12345678", seq: 9, quote: "提交前必须跑测试并写说明。" }],
  }], { at: 1 });
  store.writeManifest(2);

  const out = await recallOnce({ home, registry: REGISTRY, query: "测试", scopeKey: SCOPE, now: 1000 });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.hits.length, 1);
  assert.equal([...out.hits[0].text].length, 20, "配置的 maxTextChars=20 生效");
  fs.rmSync(home, { recursive: true, force: true });
});

test("提取通道：runExtractionCore 把 algorithmSettings.extraction[id] 传给 UCE（maxQuoteChars 生效且过一致性闸）", async () => {
  const home = tmpHome();
  const SCOPE = "w:d:/work/demo";
  fs.writeFileSync(path.join(home, "context-forge.json"), JSON.stringify({ version: 1, algorithmSettings: { extraction: { "user-constraint-extractive": { maxQuoteChars: 20 } } } }));
  const sentence = "提交前必须运行全部测试并且把结果写进说明文档，不能遗漏任何失败用例。";
  const events = [ev(1, "user/message", sentence)];
  const core = await runExtractionCore({ home, events, episode: "ep-12345678", scopeKey: SCOPE, limit: 12, providerId: "user-constraint-extractive", registry: REGISTRY, now: 1000 });
  assert.equal(core.ok, true, JSON.stringify(core));
  assert.equal(core.claims.length, 1);
  assert.equal([...core.claims[0].support[0].quote].length, 20, "配置的 maxQuoteChars=20 生效");
  assert.equal(core.claims[0].text, [...sentence].slice(0, 20).join(""));
  fs.rmSync(home, { recursive: true, force: true });
});
