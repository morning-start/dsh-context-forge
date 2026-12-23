/**
 * plugin/memory-store.mjs —— 把 claims 写进 claim store（v1.8，设计 10 §5，一个写路径；v1.9 自包含）。
 *
 * v1.9（设计 12）：默认写入口改成**本包自带的** `createClaimStore()`（`plugin/claim-store.mjs`）：
 * `ensureDirs() → putMany("claims", claims, {at}) → writeManifest(at) → verify()`。目录布局/manifest/checksums
 * 与 longmemory 的 `src/rooms/persist.mjs` 同字节兼容（longmemory 的 verify/list 能直接读同一个库，已在测试里交叉验证）。
 * 为什么不再默认 `import('dsh-gokifu-longmemory/store')`：@morning-start/dsh-context-forge@0.1.0 在真实 desktop
 * profile 上自动提取触发了、但写库报 `Cannot find package 'dsh-gokifu-longmemory'`（它不是 npm 包，engines.dsh 也只到
 * `<0.3.0-0`，当前 DSH 0.3.0-rc.4）⇒ 写不进去。自包含后只需要 DSH + 本包。
 * env `LONGMEMORY_STORE_MODULE` 仍可覆盖为路径/URL（显式指定外部 store 实现时用）；覆盖解析不到 → `available:false`。
 *
 * store 位置：`<DSH_HOME>/memory-context`（工作区/全局都在这一库，scope 是 claim.scopeKey 字段 —— 不在工作区里建 .memory/）。
 */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createClaimStore } from "./claim-store.mjs";

/** @param {string} home */
export function memoryStoreRoot(home) {
  return path.join(home, "memory-context");
}

function toImportSpecifier(target) {
  const spec = String(target ?? "").trim();
  if (spec === "") return spec;
  if (/^(file|data|node|https?):/i.test(spec)) return spec;
  const pathLike = /^[a-zA-Z]:[\\/]/.test(spec) || spec.startsWith("/") || spec.startsWith("\\") || spec.startsWith(".");
  let abs = null;
  if (pathLike) abs = path.resolve(spec);
  else if (fs.existsSync(spec)) abs = path.resolve(spec);
  if (!abs) return spec; // bare package specifier
  try {
    if (fs.statSync(abs).isDirectory()) abs = path.join(abs, "src", "rooms", "persist.mjs");
  } catch { /* 交给 import 报错 */ }
  return pathToFileURL(abs).href;
}

/**
 * 解析 longmemory 的 store 模块（createStore）。
 * @param {{env?:Record<string,string|undefined>}} [input]
 * @returns {Promise<{ok:boolean, createStore?:Function, source?:string, error?:string}>}
 */
export async function resolveMemoryStore({ env = process.env } = {}) {
  const fromEnv = typeof env?.LONGMEMORY_STORE_MODULE === "string" ? env.LONGMEMORY_STORE_MODULE.trim() : "";
  if (!fromEnv) return { ok: true, createStore: createClaimStore, source: "builtin" };
  const target = fromEnv;
  try {
    const mod = await import(toImportSpecifier(target));
    if (mod && typeof mod.createStore === "function") {
      return { ok: true, createStore: mod.createStore, source: "env:LONGMEMORY_STORE_MODULE" };
    }
    return { ok: false, error: `${target} 没有导出 createStore` };
  } catch (err) {
    return { ok: false, error: String(err?.message ?? err ?? "not found") };
  }
}

/**
 * 写一批 claims 到 longmemory claim store。
 * @param {{storeRoot:string, claims:any[], at?:number, createStore?:Function|null, env?:Record<string,string|undefined>}} input
 * @returns {Promise<{ok:boolean, available:boolean, total:number, written:number, unchanged:number, verifyOk:boolean|null, storeRoot:string, error?:string}>}
 */
export async function writeClaimsToStore({ storeRoot, claims, at = Date.now(), createStore = null, env = process.env } = {}) {
  const list = (Array.isArray(claims) ? claims : []).filter(Boolean);
  const base = { ok: false, available: true, total: list.length, written: 0, unchanged: 0, verifyOk: null, storeRoot };
  if (list.length === 0) return { ...base, ok: true };
  let make = createStore;
  if (typeof make !== "function") {
    const r = await resolveMemoryStore({ env });
    if (!r.ok) return { ...base, available: false, error: r.error ?? "longmemory store 不可解析" };
    make = r.createStore;
  }
  try {
    const store = make({ root: storeRoot, user: "owner" });
    if (typeof store.ensureDirs === "function") store.ensureDirs();
    const res = store.putMany("claims", list, { at });
    if (typeof store.writeManifest === "function") store.writeManifest(at);
    let verifyOk = null;
    try {
      const v = store.verify();
      verifyOk = v?.ok !== false;
    } catch {
      verifyOk = false;
    }
    return {
      ...base,
      ok: verifyOk !== false,
      written: Number(res?.written ?? 0),
      unchanged: Number(res?.unchanged ?? 0),
      total: Number(res?.total ?? list.length),
      verifyOk,
    };
  } catch (error) {
    return { ...base, ok: false, error: String(error?.message ?? error) };
  }
}

export default { memoryStoreRoot, resolveMemoryStore, writeClaimsToStore };
