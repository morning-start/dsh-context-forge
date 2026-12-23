/**
 * plugin/memory-store.mjs —— 把 claims 写进 longmemory 的 claim store（v1.8，设计 10 §5，一个写路径）。
 *
 * 仍然只有 longmemory 的 `createStore()` 一个写入口：`ensureDirs() → putMany("claims", claims, {at}) →
 * writeManifest(at) → verify()`。本模块只做解析（longmemory 新增 `"./store": "./src/rooms/persist.mjs"` 导出；
 * env `LONGMEMORY_STORE_MODULE` 可覆盖为路径/URL）+ 调用 + 结果汇总；解析不到 → 显式 `available:false`。
 *
 * store 位置：`<DSH_HOME>/memory-context`（longmemory 默认 storeRoot；工作区/全局都在这一库，
 * scope 是 claim.scopeKey 字段 —— 不在工作区里建 .memory/）。
 */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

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
  const target = fromEnv || "dsh-gokifu-longmemory/store";
  try {
    const mod = await import(toImportSpecifier(target));
    if (mod && typeof mod.createStore === "function") {
      return { ok: true, createStore: mod.createStore, source: fromEnv ? "env:LONGMEMORY_STORE_MODULE" : "package" };
    }
    return { ok: false, error: `${fromEnv ? "LONGMEMORY_STORE_MODULE" : target} 没有导出 createStore` };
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
