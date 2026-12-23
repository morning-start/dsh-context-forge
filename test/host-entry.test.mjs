import test from "node:test";
import assert from "node:assert/strict";

import { name, inject, apply } from "../index.js";
import { API_PATH } from "../plugin/route.mjs";

test("host 入口：声明 webServer 依赖，apply 把 API 路由注册到 ctx.webServer", () => {
  assert.equal(name, "dsh-context-forge");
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
  assert.match(effectLabel, /context-forge/);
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

test("host 入口：注册 4 个工具 —— memory_extract_now / memory_search / memory_mark / context_compress_now", () => {
  const names = [];
  const ctx = {
    webServer: { register: () => () => {} },
    tools: { register(tool) { names.push(tool.name); } },
  };
  apply(ctx);
  assert.deepEqual([...names].sort(), ["context_compress_now", "memory_extract_now", "memory_mark", "memory_search"]);
});

test("host 入口：ctx.provide('contextForge', service) 暴露 SDK 注册面（apiVersion 1 / 内置算法可见）；effect 清理调用 disposer", () => {
  let provided = null;
  let disposed = 0;
  let cleanup = null;
  const ctx = {
    webServer: { register: () => () => {} },
    effect(fn) {
      const off = fn();
      if (typeof off === "function") cleanup = off;
      return off;
    },
    provide(name, value) {
      provided = { name, value };
      return () => { disposed += 1; };
    },
  };
  apply(ctx);
  assert.ok(provided, "apply 应调用 ctx.provide");
  assert.equal(provided.name, "contextForge");
  assert.equal(provided.value.apiVersion, 1);
  assert.equal(provided.value.contractVersion, 1.9);
  assert.equal(typeof provided.value.register, "function");
  assert.ok(provided.value.list("compression").some((d) => d.id === "failure-first-extractive"));
  assert.ok(provided.value.list("memory").some((d) => d.id === "lexical-claim-recall"));
  assert.equal(typeof cleanup, "function");
  cleanup();
  assert.equal(disposed, 1, "effect 清理要调用 provide 的 disposer");
});
