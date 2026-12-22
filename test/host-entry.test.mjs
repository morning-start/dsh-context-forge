import test from "node:test";
import assert from "node:assert/strict";

import { name, inject, apply } from "../index.js";
import { API_PATH } from "../plugin/route.mjs";

test("host 入口：声明 webServer 依赖，apply 把 API 路由注册到 ctx.webServer", () => {
  assert.equal(name, "dsh-compress-memory-container");
  assert.deepEqual(inject, ["webServer"]);
  let registered = null;
  let effectLabel = null;
  const ctx = {
    webServer: {
      register(route) {
        registered = route;
        return () => {};
      },
    },
    effect(fn, label) {
      effectLabel = label;
      return fn();
    },
  };
  apply(ctx);
  assert.ok(registered, "应调用 ctx.webServer.register(route)");
  assert.equal(registered.path, API_PATH);
  assert.equal(registered.kind, "prefix");
  assert.equal(typeof registered.handler, "function");
  assert.match(effectLabel, /compress-memory-container/);
});

test("host 入口：没有 ctx.effect 时也尝试直接注册（老/简宿主）", () => {
  let registered = null;
  apply({ webServer: { register(route) { registered = route; return () => {}; } } });
  assert.ok(registered && registered.path === API_PATH);
});

test("host 入口：同时在 agent/pre-step 上注册自动压缩钩子（经 ctx.effect → ctx.on）", () => {
  let handler = null;
  const ctx = {
    webServer: { register: () => () => {} },
    on(name, fn) {
      if (name === "agent/pre-step") handler = fn;
      return () => {};
    },
  };
  apply(ctx);
  assert.equal(typeof handler, "function");
});
