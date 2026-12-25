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

test("apply：左侧注册 main + sidebar.panellist（算法选择），设置注册 settings.section，会话注册 conversation.view", () => {
  const captured = loadClient();
  const { react } = fakeReact();
  const mod = captured.factory(() => react);
  const calls = [];
  const components = {};
  const ctx = {
    slots: {
      inject(name, fn) {
        calls.push(["inject", name]);
        return fn();
      },
      register(opts, Component) {
        calls.push(["register", opts, typeof Component]);
        components[opts.name] = Component;
        return () => {};
      },
    },
  };
  mod.apply(ctx);
  assert.deepEqual(calls[0], ["inject", "main"]);
  const [, mainOpts, mainCompType] = calls[1];
  assert.equal(mainOpts.name, "main");
  assert.equal(mainOpts.key, "context-forge");
  assert.equal(mainCompType, "function");
  assert.deepEqual(calls[2], ["inject", "sidebar.panellist"]);
  const [, sideOpts, sideCompType] = calls[3];
  assert.equal(sideOpts.name, "sidebar.panellist");
  assert.equal(sideOpts.id, "context-forge");
  assert.equal(typeof sideOpts.order, "number");
  assert.equal(typeof sideOpts.label, "function");
  assert.equal(sideOpts.label(), "压缩与记忆");
  assert.equal(sideCompType, "function");
  // 侧栏图标：按 props.size 渲染 inline svg（不依赖任何第三方图标库）
  const iconTree = components["sidebar.panellist"]({ size: 20, active: false });
  assert.equal(iconTree.type, "svg");
  assert.equal(iconTree.props.width, 20);
  assert.equal(iconTree.props["aria-hidden"], "true");
  assert.deepEqual(calls[4].slice(0, 2), ["inject", "settings.section"]);
  const [, settingsOpts, settingsCompType] = calls[5];
  assert.equal(settingsOpts.name, "settings.section");
  assert.equal(settingsOpts.id, "context-forge");
  assert.equal(typeof settingsOpts.order, "number");
  assert.equal(typeof settingsOpts.label, "function");
  assert.equal(settingsOpts.label(), "压缩与记忆");
  assert.equal(settingsCompType, "function");
  assert.deepEqual(calls[6].slice(0, 2), ["inject", "conversation.view"]);
  const [, viewOpts, viewCompType] = calls[7];
  assert.equal(viewOpts.name, "conversation.view");
  assert.equal(viewOpts.id, "context-forge");
  assert.equal(typeof viewOpts.order, "number");
  assert.equal(viewOpts.label(), "压缩与记忆");
  assert.equal(viewCompType, "function");
  assert.equal(calls.length, 8, "注册 main + sidebar.panellist + settings.section + conversation.view 四处");
  assert.equal(JSON.stringify(calls).includes("settings.section"), true, "设置 section 已注册");
});

test("主面板组件在加载态能渲染（不抛、包含「加载中」文案）；会话视图组件也注册且能渲染", () => {
  const captured = loadClient();
  const { react, log } = fakeReact();
  const mod = captured.factory(() => react);
  let Panel = null;
  let View = null;
  let Icon = null;
  mod.apply({
    slots: {
      inject(_name, fn) { fn(); },
      register(opts, Component) {
        if (opts.name === "main") Panel = Component;
        if (opts.name === "conversation.view") View = Component;
        if (opts.name === "sidebar.panellist") Icon = Component;
        return () => {};
      },
    },
  });
  assert.equal(typeof Icon, "function");
  const iconTree = Icon({ size: 20, active: false });
  assert.equal(iconTree.type, "svg");
  assert.equal(iconTree.props.width, 20);
  assert.equal(iconTree.props["aria-hidden"], "true");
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

test("client.js 文案含「压缩算法」「记忆算法」「推荐搭配」「擅长」布局提示 + 运行策略/模型配置区（只设置）", () => {
  const code = fs.readFileSync(path.join(repoRoot, "client.js"), "utf8");
  for (const needle of ["压缩算法", "记忆算法", "记忆提取", "推荐搭配", "擅长", "不适合", "自动触发阀位", "forge-empty", "main", "sidebar.panellist", "save", "reset", "运行策略", "保存策略", "savePolicy", "data-forge-policy", "modelAlgorithmsAllowed", "模型配置", "压缩模型", "记忆模型", "data-forge-model-role", "保存模型配置", "saveModel", "data-forge-model", "modelInfo", "模型配置", "conversation.view", "data-forge-view", "sessionStatus", "memorySearch", "memoryMark", "saveAlgorithmSettings", "resetAlgorithmSettings", "forge-detail", "data-forge-open", "data-forge-select", "forge-card-select", "forge-card-detail", "data-forge-recorded-by", "data-forge-setting", "algorithmSettings", "点开调整参数", "forge-cards", "data-forge-tags", "forge-tag", "data-forge-lifecycle", "data-forge-lifecycle-steps", "data-forge-domain-tags", "data-forge-migration-banner", "forge-no-extraction", "弃用（兼容）", "已退役", "推荐"]) {
    assert.ok(code.includes(needle), `client.js missing ${needle}`);
  }
});
