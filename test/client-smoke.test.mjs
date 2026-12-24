import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");

/** 在 vm 里加载浏览器半边（不碰真实 DOM / fetch）。 */
function loadClient() {
  const code = fs.readFileSync(path.join(repoRoot, "client.js"), "utf8");
  let captured = null;
  const sandbox = { window: { __ModuleLoader__: { load(def) { captured = def; } } }, console };
  vm.runInNewContext(code, sandbox, { filename: "client.js" });
  return captured;
}

function fakeReact() {
  const log = { effects: 0 };
  return {
    log,
    react: {
      createElement(type, props, ...children) {
        return { type, props: props || {}, children };
      },
      useState(initial) {
        return [typeof initial === "function" ? initial() : initial, () => {}];
      },
      useEffect() {
        log.effects += 1;
      },
    },
  };
}

test("client 模块：注册 id = 包名，factory 返回 inject/apply", () => {
  const captured = loadClient();
  assert.equal(captured.id, "@morning-start/dsh-context-forge");
  assert.equal(typeof captured.factory, "function");
  const mod = captured.factory((name) => {
    assert.equal(name, "react");
    return fakeReact().react;
  });
  assert.ok(Array.isArray(mod.inject) && mod.inject.includes("slots"));
  assert.equal(typeof mod.apply, "function");
});

test("apply：往 settings.section 注册一节「压缩与记忆」，组件是个函数", () => {
  const captured = loadClient();
  const { react } = fakeReact();
  const mod = captured.factory(() => react);
  const calls = [];
  const ctx = {
    slots: {
      inject(name, fn) {
        calls.push(["inject", name]);
        return fn();
      },
      register(opts, Component) {
        calls.push(["register", opts, typeof Component]);
        return () => {};
      },
    },
  };
  mod.apply(ctx);
  assert.deepEqual(calls[0], ["inject", "settings.section"]);
  const [, opts, compType] = calls[1];
  assert.equal(opts.name, "settings.section");
  assert.equal(opts.id, "context-forge");
  assert.equal(typeof opts.order, "number");
  assert.equal(typeof opts.label, "function");
  assert.equal(opts.label(), "压缩与记忆");
  assert.equal(compType, "function");
  assert.equal(calls.length, 4, "注册 settings.section + conversation.view 两处");
  assert.deepEqual(calls[2].slice(0, 2), ["inject", "conversation.view"]);
  const [, viewOpts, viewCompType] = calls[3];
  assert.equal(viewOpts.name, "conversation.view");
  assert.equal(viewOpts.id, "context-forge");
  assert.equal(typeof viewOpts.order, "number");
  assert.equal(viewOpts.label(), "压缩与记忆");
  assert.equal(viewCompType, "function");
});

test("设置页组件在加载态能渲染（不抛、包含「加载中」文案）；会话视图组件也注册且能渲染", () => {
  const captured = loadClient();
  const { react, log } = fakeReact();
  const mod = captured.factory(() => react);
  let Panel = null;
  let View = null;
  mod.apply({
    slots: {
      inject(_name, fn) { fn(); },
      register(opts, Component) {
        if (opts.name === "settings.section") Panel = Component;
        if (opts.name === "conversation.view") View = Component;
        return () => {};
      },
    },
  });
  assert.equal(typeof Panel, "function");
  const tree = Panel();
  assert.ok(tree && typeof tree === "object");
  const text = JSON.stringify(tree);
  assert.match(text, /加载中/);
  assert.equal(log.effects, 1, "挂载时会发一次 state 请求（effect）");

  assert.equal(typeof View, "function");
  const viewTree = View({ sessionId: "session-test-1234" });
  assert.match(JSON.stringify(viewTree), /加载本会话状态中|本会话/);
  const bareTree = View({});
  assert.match(JSON.stringify(bareTree), /没有拿到当前会话 id/);
});

test("client.js 文案含「压缩算法」「记忆算法」「推荐搭配」「擅长」布局提示 + 运行策略区（只设置）", () => {
  const code = fs.readFileSync(path.join(repoRoot, "client.js"), "utf8");
  for (const needle of ["压缩算法", "记忆算法", "记忆提取", "推荐搭配", "擅长", "自动触发阀位", "forge-empty", "settings.section", "save", "reset", "运行策略", "保存策略", "savePolicy", "data-forge-policy", "modelAlgorithmsAllowed", "conversation.view", "data-forge-view", "sessionStatus", "memorySearch", "memoryMark"]) {
    assert.ok(code.includes(needle), `client.js missing ${needle}`);
  }
});