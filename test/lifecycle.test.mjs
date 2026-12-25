import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  lifecycleReport, initLifecycle, probeStore, probeHost, readLifecycleConfig, resetSessionState, sessionStateFiles,
  createAgentCreatedHandler, pruneSessionStates,
} from "../plugin/lifecycle.mjs";
import { createForgeCommand, formatReport, registerForgeCommands, parseForgeCommand, helpText } from "../plugin/commands.mjs";
import { handleApi } from "../plugin/api.mjs";
import { REGISTRY } from "../algorithms/index.mjs";
import { saveAutoState, autoStatePath, initialState } from "../plugin/auto-state.mjs";
import { recallStatePath, loadRecallState, saveRecallState, RECALL_STATE_VERSION } from "../plugin/recall-inject.mjs";
import { memoryAutoStatePath, loadMemoryAutoState, saveMemoryAutoState, MEMORY_AUTO_STATE_VERSION } from "../plugin/memory-auto.mjs";

const SID = "session-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const tmpHome = () => fs.mkdtempSync(path.join(os.tmpdir(), "cmc-lifecycle-"));

test("parseForgeCommand：空→help；status/init/verify/reset-session；reset 是别名；未知/多参报错", () => {
  assert.deepEqual(parseForgeCommand(""), { ok: true, subcommand: "help" });
  assert.deepEqual(parseForgeCommand("  status "), { ok: true, subcommand: "status", prune: false });
  assert.deepEqual(parseForgeCommand("init"), { ok: true, subcommand: "init", prune: false });
  assert.deepEqual(parseForgeCommand("init --prune"), { ok: true, subcommand: "init", prune: true });
  assert.equal(parseForgeCommand("status --prune").ok, false);
  assert.deepEqual(parseForgeCommand("verify"), { ok: true, subcommand: "verify", prune: false });
  assert.deepEqual(parseForgeCommand("reset-session"), { ok: true, subcommand: "reset-session", prune: false });
  assert.deepEqual(parseForgeCommand("reset"), { ok: true, subcommand: "reset-session", prune: false });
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

test("/forge reset-session：有 SessionContext 时即使没有状态文件也走 session.reset()，并报告释放命名空间状态", async () => {
  const home = tmpHome();
  const agent = { id: SID, session: { id: SID } };
  let resetCalls = 0;
  const sessionCache = {
    peek({ sessionId, session }) {
      if (sessionId !== SID || (session && session !== agent.session)) return null;
      return {
        reset() {
          resetCalls += 1;
          return ["cap:compression:acme-compress:session-1:hot-state"];
        },
      };
    },
  };
  const cmd = createForgeCommand({ home, registry: REGISTRY, ctx: null, sessionCache });
  const out = await cmd.handler({ rawInput: "reset-session", agent });
  assert.equal(out.kind, "success", out.text);
  assert.equal(resetCalls, 1);
  assert.match(out.text, /没有运行状态文件需要备份；已重置会话上下文/);
  assert.match(out.text, /清掉 1 个命名空间状态/);
});

test("API lifecycleInit / lifecycleResetSession：写路径与命令同一套语义；reset 需要 sessionId，有缓存则走 session.reset()", async () => {
  const home = tmpHome();
  const init = handleApi({ action: "lifecycleInit" }, { home, registry: REGISTRY });
  assert.equal(init.status, 200);
  assert.equal(init.body.ok, true);
  assert.equal(fs.existsSync(path.join(home, "memory-context", "manifest.json")), true);
  assert.ok(Array.isArray(init.body.changed.stateDirsCreated));

  const missing = handleApi({ action: "lifecycleResetSession" }, { home, registry: REGISTRY });
  assert.equal(missing.status, 400);
  assert.equal(missing.body.error.code, "lifecycle/session-required");

  saveAutoState(home, SID, { ...initialState(SID), autoRuns: 3 });
  let resetCalls = 0;
  const sessionCache = {
    peek({ sessionId }) {
      if (sessionId !== SID) return null;
      return { reset() { resetCalls += 1; return ["cap:compression:acme:session-1:k"]; } };
    },
  };
  const out = handleApi({ action: "lifecycleResetSession", sessionId: SID }, { home, registry: REGISTRY, sessionCache });
  assert.equal(out.status, 200);
  assert.equal(out.body.ok, true);
  assert.equal(out.body.moved.length, 1);
  assert.equal(resetCalls, 1);
  assert.deepEqual(out.body.sessionReset, ["cap:compression:acme:session-1:k"]);
  assert.equal(fs.existsSync(autoStatePath(home, SID)), false);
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

test("v1.9.9 状态版本：recall / memory-auto 写 version:1；旧的无 version 按 1 读；未知版本当空状态", () => {
  const home = tmpHome();
  saveRecallState(home, SID, { injected: ["x-1"], lastAt: 123, last: null });
  const raw = JSON.parse(fs.readFileSync(recallStatePath(home, SID), "utf8"));
  assert.equal(raw.version, RECALL_STATE_VERSION);
  const loaded = loadRecallState(home, SID);
  assert.deepEqual(loaded.injected, ["x-1"]);
  assert.equal(loaded.version, RECALL_STATE_VERSION);
  fs.writeFileSync(recallStatePath(home, SID), JSON.stringify({ injected: ["x-old"], lastAt: 1, last: null }));
  assert.deepEqual(loadRecallState(home, SID).injected, ["x-old"], "旧文件无 version 按 1 读");
  fs.writeFileSync(recallStatePath(home, SID), JSON.stringify({ version: 99, injected: ["x-99"], lastAt: 1 }));
  assert.deepEqual(loadRecallState(home, SID).injected, [], "未知版本 → 空状态");

  saveMemoryAutoState(home, SID, { lastSeq: 5, sinceLast: { turns: 1, steps: 2, compressions: 0 }, lastRunAt: 7 });
  const raw2 = JSON.parse(fs.readFileSync(memoryAutoStatePath(home, SID), "utf8"));
  assert.equal(raw2.version, MEMORY_AUTO_STATE_VERSION);
  assert.equal(loadMemoryAutoState(home, SID).lastSeq, 5);
  fs.writeFileSync(memoryAutoStatePath(home, SID), JSON.stringify({ lastSeq: 42, sinceLast: { turns: 0, steps: 0, compressions: 0 }, lastRunAt: null }));
  assert.equal(loadMemoryAutoState(home, SID).lastSeq, 42, "旧文件无 version 按 1 读");
  fs.writeFileSync(memoryAutoStatePath(home, SID), JSON.stringify({ version: 99, lastSeq: 42 }));
  assert.equal(loadMemoryAutoState(home, SID).lastSeq, null, "未知版本 → 空状态");
});

test("v1.9.9 agent/created：clear → 备份并复位本会话状态；startup/resume/compact 不动；坏 payload 不抛", () => {
  const home = tmpHome();
  const t = 1_800_000_000_000;
  const onCreated = createAgentCreatedHandler({ home, now: () => t });
  saveAutoState(home, SID, { ...initialState(SID), autoRuns: 1 });
  const resume = onCreated({ agent: { id: SID }, source: "resume" });
  assert.equal(resume.handled, true);
  assert.equal(resume.reset, null);
  assert.equal(fs.existsSync(autoStatePath(home, SID)), true, "resume 不动状态");
  const compact = onCreated({ agent: { id: SID, session: { id: SID } }, source: "compact" });
  assert.equal(compact.reset, null);
  assert.equal(fs.existsSync(autoStatePath(home, SID)), true, "compact（日志追加）不动状态");
  const startup = onCreated({ agent: { id: SID }, source: "startup" });
  assert.equal(startup.reset, null);
  const cleared = onCreated({ agent: { id: SID }, source: "clear" });
  assert.equal(cleared.handled, true);
  assert.equal(cleared.reset.ok, true);
  assert.equal(cleared.reset.moved.length, 1);
  assert.equal(fs.existsSync(autoStatePath(home, SID)), false, "clear → 状态已备份移走");
  assert.equal(fs.existsSync(`${autoStatePath(home, SID)}.bak-${t}`), true);
  assert.doesNotThrow(() => onCreated(null));
  assert.equal(onCreated({}).handled, false);
});

test("v1.9.9 /forge init --prune：清 >maxAgeDays 没更新的会话状态（三类），保留新鲜 / .bak / claims；命令文本有 prune 行", async () => {
  const home = tmpHome();
  initLifecycle({ home, registry: REGISTRY, now: 1_800_000_000_000 });
  const old = 1_800_000_000_000 - 30 * 86400000;
  const fresh = 1_800_000_000_000 - 1 * 86400000;
  const pairs = [];
  for (const kind of ["auto", "recall", "memory-auto"]) {
    const dir = path.join(home, "context-forge", kind);
    const fOld = path.join(dir, `${kind}-old.json`);
    const fNew = path.join(dir, `${kind}-new.json`);
    const fBak = path.join(dir, `${kind}-old.json.bak-1`);
    fs.writeFileSync(fOld, "{}"); fs.utimesSync(fOld, new Date(old), new Date(old));
    fs.writeFileSync(fNew, "{}"); fs.utimesSync(fNew, new Date(fresh), new Date(fresh));
    fs.writeFileSync(fBak, "{}"); fs.utimesSync(fBak, new Date(old), new Date(old));
    pairs.push({ fOld, fNew, fBak });
  }
  fs.mkdirSync(path.join(home, "memory-context", "claims"), { recursive: true });
  fs.writeFileSync(path.join(home, "memory-context", "claims", "c.json"), "{}");
  const pruned = pruneSessionStates({ home, now: 1_800_000_000_000, maxAgeDays: 14 });
  assert.equal(pruned.ok, true);
  assert.equal(pruned.count, 3);
  assert.deepEqual(Object.keys(pruned.removed).sort(), ["auto", "memory-auto", "recall"]);
  for (const { fOld, fNew, fBak } of pairs) {
    assert.equal(fs.existsSync(fOld), false);
    assert.equal(fs.existsSync(fNew), true);
    assert.equal(fs.existsSync(fBak), true, ".bak 不碰");
  }
  assert.equal(fs.existsSync(path.join(home, "memory-context", "claims", "c.json")), true);
  assert.equal(pruneSessionStates({ home, now: 1_800_000_000_000, maxAgeDays: 0 }).ok, false);
  fs.rmSync(path.join(home, "memory-context", "claims", "c.json")); // 上面是「claims 不被 prune 碰」的哨兵；verify 会把它当坏 claim，跑命令前拿掉

  const cmd = createForgeCommand({ home, registry: REGISTRY });
  const res = await cmd.handler({ rawInput: "init --prune", agent: { id: SID, session: { id: SID, header: { cwd: "D:\\work\\demo" } } } });
  assert.equal(res.kind, "success", res.text);
  assert.match(res.text, /prune：清理 \d+ 个超过 14 天/);
});
