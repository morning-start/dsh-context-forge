import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  lifecycleReport, initLifecycle, probeStore, probeHost, readLifecycleConfig, resetSessionState, sessionStateFiles,
} from "../plugin/lifecycle.mjs";
import { createForgeCommand, formatReport, registerForgeCommands, parseForgeCommand, helpText } from "../plugin/commands.mjs";
import { handleApi } from "../plugin/api.mjs";
import { REGISTRY } from "@morning-start/dsh-context-forge-sdk/index.mjs";
import { saveAutoState, autoStatePath, initialState } from "../plugin/auto-state.mjs";
import { recallStatePath } from "../plugin/recall-inject.mjs";
import { memoryAutoStatePath } from "../plugin/memory-auto.mjs";

const SID = "session-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const tmpHome = () => fs.mkdtempSync(path.join(os.tmpdir(), "cmc-lifecycle-"));

test("parseForgeCommand：空→help；status/init/verify/reset-session；reset 是别名；未知/多参报错", () => {
  assert.deepEqual(parseForgeCommand(""), { ok: true, subcommand: "help" });
  assert.deepEqual(parseForgeCommand("  status "), { ok: true, subcommand: "status" });
  assert.deepEqual(parseForgeCommand("init"), { ok: true, subcommand: "init" });
  assert.deepEqual(parseForgeCommand("verify"), { ok: true, subcommand: "verify" });
  assert.deepEqual(parseForgeCommand("reset-session"), { ok: true, subcommand: "reset-session" });
  assert.deepEqual(parseForgeCommand("reset"), { ok: true, subcommand: "reset-session" });
  assert.deepEqual(parseForgeCommand("--help"), { ok: true, subcommand: "help" });
  assert.equal(parseForgeCommand("nope").ok, false);
  assert.equal(parseForgeCommand("status extra").ok, false);
  const h = helpText();
  for (const w of ["/forge status", "/forge init", "/forge verify", "/forge reset-session"]) assert.ok(h.includes(w), w);
});

test("probeHost：ctx 为空 → 三项 null（未知）；有 ctx → tokenMeter/hooks/tools 布尔", () => {
  assert.deepEqual(probeHost(null), { tokenMeter: null, hooks: null, tools: null });
  const ok = { get: (k) => (k === "tokenMeter" ? { contextPressure: () => ({}) } : undefined), on: () => {}, tools: { register: () => {} } };
  assert.deepEqual(probeHost(ok), { tokenMeter: true, hooks: true, tools: true });
  const bad = { get: () => undefined };
  assert.deepEqual(probeHost(bad), { tokenMeter: false, hooks: false, tools: false });
});

test("readLifecycleConfig：空 home → 默认值、无问题、configFile 不存在；坏 JSON → config/unreadable；坏 selection → 回退默认并报问题", () => {
  const home = tmpHome();
  const fresh = readLifecycleConfig({ home, registry: REGISTRY });
  assert.equal(fresh.configFile.exists, false);
  assert.deepEqual(fresh.problems, []);
  assert.equal(fresh.selection.compression, "failure-first-extractive");
  assert.equal(fresh.autoPolicy.enabled, true);

  const home2 = tmpHome();
  fs.writeFileSync(path.join(home2, "context-forge.json"), "{broken");
  const broken = readLifecycleConfig({ home: home2, registry: REGISTRY });
  assert.equal(broken.configFile.exists, true);
  assert.ok(broken.problems.some((p) => p.code === "config/unreadable"));
  assert.equal(broken.selection.compression, "failure-first-extractive", "坏配置仍按默认运行");

  const home3 = tmpHome();
  fs.writeFileSync(path.join(home3, "context-forge.json"), JSON.stringify({ version: 1, selection: { compression: "no-such-algo", memory: "lexical-claim-recall" }, autoPolicy: { maxDropRatio: 5 } }));
  const invalid = readLifecycleConfig({ home: home3, registry: REGISTRY });
  assert.ok(invalid.problems.some((p) => p.code === "config/selection-invalid"));
  assert.ok(invalid.problems.some((p) => p.code === "config/policy-invalid" && p.path.startsWith("autoPolicy")));
  assert.equal(invalid.selection.compression, "failure-first-extractive", "无效选择回退默认");
});

test("probeStore：目录不存在 → exists:false + store/missing；initLifecycle 后 → exists:true、空库 verify ok；重复 init 幂等", () => {
  const home = tmpHome();
  const before = probeStore({ home });
  assert.equal(before.exists, false);
  assert.equal(before.verify.ok, false);
  assert.equal(before.verify.errors[0].code, "store/missing");

  const first = initLifecycle({ home, registry: REGISTRY, now: 1_800_000_000_000 });
  assert.equal(first.ok, true);
  assert.equal(first.changed.storeRootCreated, true);
  assert.equal(first.changed.manifestCreated, true);
  assert.equal(first.changed.stateDirsCreated.length, 3);
  assert.equal(first.report.store.exists, true);
  assert.equal(first.report.store.verify.ok, true);
  assert.equal(first.report.store.total, 0);
  assert.equal(fs.existsSync(path.join(home, "memory-context", "manifest.json")), true);
  for (const kind of ["auto", "recall", "memory-auto"]) assert.equal(fs.existsSync(path.join(home, "context-forge", kind)), true);

  const second = initLifecycle({ home, registry: REGISTRY, now: 1_800_000_001_000 });
  assert.deepEqual(second.changed.stateDirsCreated, []);
  assert.equal(second.changed.storeRootCreated, false);
  assert.equal(second.changed.manifestCreated, false);
  assert.equal(second.report.store.verify.ok, true);
});

test("lifecycleReport：配置开着但 tokenMeter 缺失 → 报告里能看到（不再静默）；带 sessionId 时带本会话快照", () => {
  const home = tmpHome();
  const ctx = { get: () => undefined, on: () => {}, tools: { register: () => {} } };
  const report = lifecycleReport({ home, registry: REGISTRY, ctx, sessionId: SID });
  assert.equal(report.ok, true);
  assert.equal(report.host.tokenMeter, false);
  assert.equal(report.features.compression.enabled, true);
  assert.equal(report.store.exists, false);
  assert.equal(report.sessionId, SID);
  assert.ok(report.session && report.session.ok === true);
  assert.equal(report.session.compression.stateFileFound, false);
  assert.match(formatReport(report, { mode: "status" }), /tokenMeter ✗/);
});

test("resetSessionState：只移走本会话 3 个状态文件（改名 .bak-<now>），不删 claim store；再调一次是 no-op", () => {
  const home = tmpHome();
  fs.mkdirSync(path.join(home, "memory-context", "claims"), { recursive: true });
  fs.writeFileSync(path.join(home, "memory-context", "claims", "keep.json"), "{}");
  saveAutoState(home, SID, { ...initialState(SID), autoRuns: 2 });
  fs.mkdirSync(path.dirname(recallStatePath(home, SID)), { recursive: true });
  fs.writeFileSync(recallStatePath(home, SID), JSON.stringify({ injected: ["x-1"], lastAt: 1, last: null }));
  fs.mkdirSync(path.dirname(memoryAutoStatePath(home, SID)), { recursive: true });
  fs.writeFileSync(memoryAutoStatePath(home, SID), JSON.stringify({ lastSeq: 13710, sinceLast: { turns: 0, steps: 0, compressions: 0 }, lastRunAt: null }));

  const now = 1_800_000_000_000;
  const out = resetSessionState({ home, sessionId: SID, now });
  assert.equal(out.ok, true);
  assert.equal(out.moved.length, 3);
  for (const m of out.moved) {
    assert.equal(fs.existsSync(m.from), false);
    assert.equal(fs.existsSync(m.backup), true);
    assert.ok(m.backup.endsWith(`.bak-${now}`));
  }
  assert.equal(fs.existsSync(autoStatePath(home, SID)), false);
  assert.equal(fs.existsSync(path.join(home, "memory-context", "claims", "keep.json")), true, "claim store 不受影响");
  const again = resetSessionState({ home, sessionId: SID, now });
  assert.equal(again.moved.length, 0);
  assert.equal(again.ok, true);
  assert.equal(resetSessionState({ home, sessionId: "" }).ok, false);
  assert.equal(sessionStateFiles(home, SID).length, 6, "新名 3 个 + 旧名回退 3 个");
});

test("/forge 命令：status / init / verify / reset-session / help 返回文本；reset 后状态文件移走；错误子命令 → kind error", async () => {
  const home = tmpHome();
  const agent = { id: SID, session: { id: SID, header: { cwd: "D:\\work\\demo" } } };
  const cmd = createForgeCommand({ home, registry: REGISTRY, ctx: null });
  assert.equal(cmd.name, "forge");
  const bad = await cmd.handler({ rawInput: "nope" });
  assert.equal(bad.kind, "error");
  const help = await cmd.handler({ rawInput: "help" });
  assert.equal(help.kind, "success");
  assert.match(help.text, /\/forge init/);

  const init = await cmd.handler({ rawInput: "init", agent });
  assert.equal(init.kind, "success", init.text);
  assert.match(init.text, /Context Forge · 初始化/);
  assert.match(init.text, /memory-context/);

  const status = await cmd.handler({ rawInput: "status", agent });
  assert.equal(status.kind, "success");
  assert.match(status.text, /Context Forge · 状态/);
  assert.match(status.text, /本会话/);
  assert.match(status.text, /自动压缩/);

  const verify = await cmd.handler({ rawInput: "verify", agent });
  assert.equal(verify.kind, "success", verify.text);
  assert.match(verify.text, /记忆库校验：通过/);

  saveAutoState(home, SID, { ...initialState(SID), autoRuns: 2 });
  const reset = await cmd.handler({ rawInput: "reset-session", agent });
  assert.equal(reset.kind, "success", reset.text);
  assert.match(reset.text, /已重置本会话状态/);
  assert.equal(fs.existsSync(autoStatePath(home, SID)), false);
  const reset2 = await cmd.handler({ rawInput: "reset-session", agent });
  assert.match(reset2.text, /没有运行状态文件/);
  const noAgent = await cmd.handler({ rawInput: "reset-session", agent: null });
  assert.equal(noAgent.kind, "error");
});

test("registerForgeCommands：走 ctx.inject(['commands']) + effect 注册 /forge；没有 inject 的宿主返回 false 不抛", () => {
  let registered = null;
  const ctx = {
    inject(deps, cb) {
      assert.deepEqual(deps, ["commands"]);
      cb({ commands: { register(cmd) { registered = cmd; return () => {}; } }, effect(fn) { return fn(); } });
    },
  };
  assert.equal(registerForgeCommands(ctx, { home: tmpHome(), registry: REGISTRY }), true);
  assert.ok(registered);
  assert.equal(registered.name, "forge");
  assert.equal(typeof registered.handler, "function");
  assert.equal(registerForgeCommands({}, { home: tmpHome(), registry: REGISTRY }), false);
  assert.equal(registerForgeCommands(null, { home: tmpHome(), registry: REGISTRY }), false);
});

test("API action:\"lifecycle\" 只读返回同一份报告（ok / store / host），不带 sessionId 也不报错；不改文件", () => {
  const home = tmpHome();
  const ctx = { get: (k) => (k === "tokenMeter" ? { contextPressure: () => ({}) } : undefined), on: () => {}, tools: { register: () => {} } };
  const out = handleApi({ action: "lifecycle" }, { home, registry: REGISTRY, ctx });
  assert.equal(out.status, 200);
  assert.equal(out.body.ok, true);
  assert.equal(out.body.host.tokenMeter, true);
  assert.equal(out.body.store.exists, false);
  assert.equal(out.body.session, null);
  assert.equal(fs.existsSync(path.join(home, "memory-context")), false, "只读：不创建 store");
  const withSession = handleApi({ action: "lifecycle", sessionId: SID }, { home, registry: REGISTRY });
  assert.equal(withSession.status, 200);
  assert.equal(withSession.body.sessionId, SID);
  assert.ok(withSession.body.session);
});

test("v1.9.8 回归：commandCtx 只注入 commands（读 tools 会抛）—— 宿主探测用外层 ctx；probeHost 每项各自 try", async () => {
  const proxyish = { get: () => undefined, on: () => {}, get tools() { throw new Error('cannot get property "tools" without inject'); } };
  assert.doesNotThrow(() => probeHost(proxyish));
  assert.deepEqual(probeHost(proxyish), { tokenMeter: false, hooks: true, tools: false });

  const home = tmpHome();
  const outer = { get: (k) => (k === "tokenMeter" ? { contextPressure: () => ({}) } : undefined), on: () => {}, tools: { register: () => {} } };
  let registered = null;
  const commandCtx = {
    commands: { register(cmd) { registered = cmd; return () => {}; } },
    effect(fn) { return fn(); },
    get tools() { throw new Error('cannot get property "tools" without inject'); },
  };
  const ctx = { inject(deps, cb) { cb(commandCtx); } };
  registerForgeCommands(ctx, { home, registry: REGISTRY, ctx: outer });
  assert.ok(registered, "/forge 注册成功");
  const res = await registered.handler({ rawInput: "status", agent: { id: SID, session: { id: SID, header: { cwd: "D:\\work\\demo" } } } });
  assert.equal(res.kind, "success", res.text);
  assert.match(res.text, /tokenMeter ✓/);
  assert.match(res.text, /hooks ✓/);
  assert.match(res.text, /tools ✓/);
});
