import test from "node:test";
import assert from "node:assert/strict";

import { defineAlgorithmPlugin, createProviderService, CONTEXT_FORGE_SERVICE } from "@morning-start/dsh-context-forge-sdk";
import { BUILTIN } from "../algorithms/index.mjs";
import { createRegistry } from "@morning-start/dsh-context-forge-sdk/contract/registry.mjs";
import { buildCatalog, effectiveSelection } from "@morning-start/dsh-context-forge-sdk/contract/catalog.mjs";
import { resolveSelection } from "@morning-start/dsh-context-forge-sdk/contract/selection.mjs";

const DEFS = {
  compression: { id: "third-party-comp", version: 1, title: "第三方压缩", deterministic: true, usesModel: false, run: () => ({}) },
  memory: { id: "third-party-mem", version: 1, title: "第三方召回", deterministic: true, usesModel: false, run: () => ({}) },
  extraction: { id: "third-party-ext", version: 1, title: "第三方提取", deterministic: true, usesModel: false, run: () => ({}) },
};

/** 最小假 ctx：可带/不带 contextForge 服务；inject 回调可稍后手动触发。 */
function fakeCtx({ service = null, withInject = true } = {}) {
  const cleanups = [];
  const injects = [];
  const ctx = {
    get(name) {
      return name === CONTEXT_FORGE_SERVICE ? service ?? undefined : undefined;
    },
    effect(fn, label) {
      const off = fn();
      if (typeof off === "function") cleanups.push({ off, label });
      return off;
    },
  };
  if (withInject) {
    ctx.inject = (deps, callback) => {
      injects.push({ deps, callback });
      return { waiting: true };
    };
  }
  return { ctx, cleanups, injects, dispose: () => { for (const c of cleanups.splice(0).reverse()) c.off(); } };
}

test("registry.unregister + provider 服务：注册返回带 unregister 的 handle，可幂等移除；重复/未知显式失败", () => {
  const registry = createRegistry({});
  const svc = createProviderService({ registry });
  assert.equal(svc.apiVersion, 1);
  assert.equal(svc.contractVersion, 2.1);
  assert.equal(CONTEXT_FORGE_SERVICE, "contextForge");
  assert.deepEqual(svc.ids("compression"), []);

  const h = svc.register("compression", DEFS.compression);
  assert.equal(h.kind, "compression");
  assert.equal(h.id, "third-party-comp");
  assert.equal(h.version, 1);
  assert.deepEqual(svc.ids("compression"), ["third-party-comp"]);
  assert.equal(svc.get("compression", "third-party-comp").title, "第三方压缩");
  assert.equal(svc.get("compression", "nope"), null);
  assert.throws(() => svc.register("compression", DEFS.compression), /duplicate/i);
  assert.equal(h.unregister(), true);
  assert.equal(h.unregister(), false, "handle.unregister 幂等");
  assert.equal(svc.unregister("compression", "third-party-comp"), false);
  assert.deepEqual(svc.ids("compression"), []);
  assert.throws(() => svc.unregister("bogus", "x"), /unknown kind/i);
  assert.throws(() => createProviderService({ registry: {} }), /register\/unregister/);
});

test("defineAlgorithmPlugin：宿主在 → 三类算法注册进同一 registry → 出现在设置目录 / 可被选中 / resolveSelection 选中它；dispose 逆序移除", () => {
  const registry = createRegistry(BUILTIN);
  const svc = createProviderService({ registry });
  const plugin = defineAlgorithmPlugin({ name: "acme-third-party", compression: [DEFS.compression], memory: [DEFS.memory], extraction: [DEFS.extraction] });
  assert.equal(plugin.name, "acme-third-party");
  assert.equal(typeof plugin.apply, "function");

  const { ctx, cleanups, dispose } = fakeCtx({ service: svc });
  plugin.apply(ctx);
  assert.equal(cleanups.length, 1, "用 ctx.effect 挂上清理");
  assert.ok(registry.ids("compression").includes("third-party-comp"));
  assert.ok(registry.ids("memory").includes("third-party-mem"));
  assert.ok(registry.ids("extraction").includes("third-party-ext"));

  // 设置页目录（catalog）直接出现第三方条目
  const cat = buildCatalog(registry, {});
  assert.ok(cat.sections.find((s) => s.kind === "compression").algorithms.some((a) => a.id === "third-party-comp"));
  assert.ok(cat.sections.find((s) => s.kind === "memory").algorithms.some((a) => a.id === "third-party-mem"));
  assert.ok(cat.sections.find((s) => s.kind === "extraction").algorithms.some((a) => a.id === "third-party-ext"));

  // 选中 → effectiveSelection 认可（saved:true）→ resolveSelection 得到第三方 provider（自动编排会用到的同一解析）
  const chosen = { compression: "third-party-comp", memory: "third-party-mem", extraction: "third-party-ext" };
  const eff = effectiveSelection(registry, chosen);
  assert.equal(eff.saved, true);
  assert.deepEqual(eff.selection, chosen);
  const resolved = resolveSelection(eff.selection, registry);
  assert.equal(resolved.compression.id, "third-party-comp");
  assert.equal(resolved.memory.id, "third-party-mem");
  assert.equal(resolved.extraction.id, "third-party-ext");

  dispose();
  assert.equal(registry.ids("compression").includes("third-party-comp"), false);
  assert.equal(registry.ids("memory").includes("third-party-mem"), false);
  assert.equal(registry.ids("extraction").includes("third-party-ext"), false);
  // 选中已卸载的算法 → effectiveSelection 回退默认（不抛）
  const after = effectiveSelection(registry, chosen);
  assert.equal(after.saved, false);
});

test("defineAlgorithmPlugin：宿主后加载 → ctx.inject 等 contextForge 服务；没装宿主 → apply 静默不抛", () => {
  const registry = createRegistry(BUILTIN);
  const svc = createProviderService({ registry });
  const plugin = defineAlgorithmPlugin({ name: "late-plugin", memory: [DEFS.memory] });

  const a = fakeCtx({ service: null, withInject: true });
  plugin.apply(a.ctx);
  assert.equal(a.injects.length, 1);
  assert.deepEqual(a.injects[0].deps, [CONTEXT_FORGE_SERVICE]);
  assert.equal(registry.ids("memory").includes("third-party-mem"), false, "服务还没来 → 还没注册");
  const child = fakeCtx({ service: svc });
  a.injects[0].callback(child.ctx); // 宿主后加载，服务可用
  assert.ok(registry.ids("memory").includes("third-party-mem"));
  child.dispose();
  assert.equal(registry.ids("memory").includes("third-party-mem"), false);

  const b = fakeCtx({ service: null, withInject: false });
  assert.doesNotThrow(() => plugin.apply(b.ctx));
  assert.equal(registry.ids("memory").includes("third-party-mem"), false);
});

test("defineAlgorithmPlugin：描述符不合法在创建期就抛；注册撞 id → 抛 provider/duplicate 并回滚本插件已注册的条目", () => {
  assert.throws(() => defineAlgorithmPlugin({ name: "bad", compression: [{ id: "BAD_ID", version: 1, title: "x", deterministic: true, usesModel: false, run: () => {} }] }), /provider\/invalid|invalid/i);
  assert.throws(() => defineAlgorithmPlugin({ name: "", memory: [DEFS.memory] }), /需要 name/);
  assert.throws(() => defineAlgorithmPlugin({ name: "empty" }), /至少要给一个/);

  const registry = createRegistry(BUILTIN);
  registry.register("memory", { ...DEFS.memory, id: "taken-mem" });
  const svc = createProviderService({ registry });
  const plugin = defineAlgorithmPlugin({
    name: "conflict",
    compression: [{ ...DEFS.compression, id: "rolled-back-comp" }],
    memory: [{ ...DEFS.memory, id: "taken-mem" }],
  });
  const { ctx, cleanups } = fakeCtx({ service: svc });
  assert.throws(() => plugin.apply(ctx), /duplicate/i);
  assert.equal(registry.ids("compression").includes("rolled-back-comp"), false, "第二个 kind 撞 id → 第一个 kind 的注册被回滚");
  assert.ok(registry.ids("memory").includes("taken-mem"), "已有注册不受影响");
  assert.ok(registry.ids("memory").includes("third-party-mem") === false, "冲突的第三方 id 没有混进来");
  assert.equal(cleanups.length, 0, "失败时不挂清理");
});
