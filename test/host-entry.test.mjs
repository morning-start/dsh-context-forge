import test from "node:test";
import assert from "node:assert/strict";

import { name, inject, apply } from "../index.js";
import { API_PATH } from "../plugin/route.mjs";

test("host 入口：声明 webServer + tools 依赖，apply 把 API 路由注册到 ctx.webServer", () => {
  assert.equal(name, "dsh-context-forge");
  assert.deepEqual(inject, ["webServer", "tools"]);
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

test("host 入口：注册 10 个工具 —— memory_extract_now / memory_search / memory_mark / memory_pin / memory_supersede / memory_invalidate / memory_adjudicate / memory_consolidate / context_compress_now / context_restore", () => {
  const names = [];
  const ctx = {
    webServer: { register: () => () => {} },
    tools: { register(tool) { names.push(tool.name); } },
  };
  apply(ctx);
  assert.deepEqual([...names].sort(), [
    "context_compress_now",
    "context_restore",
    "memory_adjudicate",
    "memory_consolidate",
    "memory_extract_now",
    "memory_invalidate",
    "memory_mark",
    "memory_pin",
    "memory_search",
    "memory_supersede",
  ]);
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
  assert.equal(typeof provided.value.register, "function");
  assert.ok(provided.value.list("compression").some((d) => d.id === "failure-first-extractive"));
  assert.ok(provided.value.list("memory").some((d) => d.id === "lexical-claim-recall"));
  assert.equal(typeof cleanup, "function");
  cleanup();
  assert.equal(disposed, 1, "effect 清理要调用 provide 的 disposer");
});

test("v1.9.8：tools.register 返回的 disposer 收进 effect 清理（禁用/重载后工具都释放）", () => {
  const disposed = [];
  let cleanup = null;
  const ctx = {
    webServer: { register: () => () => {} },
    effect(fn) { const off = fn(); if (typeof off === "function") cleanup = off; return off; },
    tools: { register(tool) { return () => { disposed.push(tool.name); }; } },
  };
  apply(ctx);
  assert.equal(typeof cleanup, "function");
  cleanup();
  assert.deepEqual([...disposed].sort(), [
    "context_compress_now",
    "context_restore",
    "memory_adjudicate",
    "memory_consolidate",
    "memory_extract_now",
    "memory_invalidate",
    "memory_mark",
    "memory_pin",
    "memory_search",
    "memory_supersede",
  ]);
});

test("v1.9.8：ctx.tools 抛 without inject 也不拖垮后面的 ctx.provide（v1.9.8 之前外层 try 把 provide 一起吞了）", () => {
  let provided = null;
  let preStep = null;
  const ctx = {
    webServer: { register: () => () => {} },
    effect(fn) { return fn(); },
    on(name, fn) { if (name === "agent/pre-step") preStep = fn; return () => {}; },
    get tools() { throw new Error('cannot get property "tools" without inject'); },
    provide(name) { provided = name; return () => {}; },
  };
  apply(ctx);
  assert.equal(typeof preStep, "function", "钩子仍挂上");
  assert.equal(provided, "contextForge", "provide 不再被 tools 的异常吞掉");
});

test("v1.9.9：index.js 也挂了 agent/created 监听（clear → 复位状态；其它 source 不动，见 lifecycle 单测）", () => {
  const handlers = {};
  const ctx = {
    webServer: { register: () => () => {} },
    on(name, fn) { handlers[name] = fn; return () => {}; },
  };
  apply(ctx);
  assert.equal(typeof handlers["agent/created"], "function");
  for (const ev of ["agent/pre-step", "agent/turn-stopping", "agent/disposed", "session/event", "agent/status", "domain/changed"]) assert.equal(typeof handlers[ev], "function", ev);
});
