/**
 * plugin/memory-store.mjs —— 把 claims 写进 claim store（v1.8，设计 10 §5，一个写路径；v1.9 自包含）。
 *
 * v1.9（设计 12）：默认写入口改成**本包自带的** `createClaimStore()`（`plugin/claim-store.mjs`）：
 * `ensureDirs() → putMany("claims", claims, {at}) → writeManifest(at) → verify()`。目录布局/manifest/checksums
 * 与 longmemory 的 `src/rooms/persist.mjs` 同字节兼容（longmemory 的 verify/list 能直接读同一个库，已在测试里交叉验证）。
 * 为什么不再默认动态导入 dsh-gokifu-longmemory/store：@morning-start/dsh-context-forge@0.1.0 在真实 desktop
 * profile 上自动提取触发了、但写库报 `Cannot find package 'dsh-gokifu-longmemory'`（它不是 npm 包，engines.dsh 也只到
 * `<0.3.0-0`，当前 DSH 0.3.0-rc.4）⇒ 写不进去。自包含后只需要 DSH + 本包。
 * env `LONGMEMORY_STORE_MODULE` 仍可覆盖为路径/URL（显式指定外部 store 实现时用）；覆盖解析不到 → `available:false`。
 *
 * store 位置：`<DSH_HOME>/memory-context`（工作区/全局都在这一库，scope 是 claim.scopeKey 字段 —— 不在工作区里建 .memory/）。
 */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createClaimStore, readClaimsFromStore } from "./claim-store.mjs";
import { reconcileClaims } from "./claim-reconcile.mjs";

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

/** 写锁文件名（放在 store 根；不是 kind 目录，不影响 manifest/verify 的逐 kind 扫描）。 */
export const STORE_LOCK_FILE = ".write.lock";
const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * B2 · 跨进程写锁：`<storeRoot>/.write.lock`（`wx` 原子创建，带 pid/at）。
 * 拿不到就等（默认 15ms 一次，最多 timeoutMs）；超过 staleMs 的锁视为陈旧、删除后重试。
 * 退出（成功/抛错）一定删锁并关 fd。用于 `writeClaimsToStore` 与 `memory_mark` 的写入。
 *
 * @template T
 * @param {string} storeRoot
 * @param {() => T|Promise<T>} fn
 * @param {{timeoutMs?:number, staleMs?:number, sleep?:(ms:number)=>Promise<void>}} [opts]
 * @returns {Promise<T>}
 */
export async function withStoreLock(storeRoot, fn, { timeoutMs = 3000, staleMs = 30000, sleep = defaultSleep } = {}) {
  const root = path.resolve(String(storeRoot ?? ""));
  fs.mkdirSync(root, { recursive: true });
  const lockPath = path.join(root, STORE_LOCK_FILE);
  const startedAt = Date.now();
  let fd = null;
  for (;;) {
    try {
      fd = fs.openSync(lockPath, "wx");
      try { fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() })); } catch { /* 内容只是诊断 */ }
      break;
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
      try {
        const st = fs.statSync(lockPath);
        if (Date.now() - st.mtimeMs > staleMs) {
          fs.rmSync(lockPath, { force: true });
          continue;
        }
      } catch {
        continue; // 锁刚被释放：立刻重试
      }
      if (Date.now() - startedAt >= timeoutMs) {
        const busy = new Error(`claim store 正被另一个写入者占用（等待 ${timeoutMs}ms 超时）：${lockPath}`);
        busy.code = "store/busy";
        throw busy;
      }
      await sleep(15);
    }
  }
  try {
    return await fn();
  } finally {
    try { fs.closeSync(fd); } catch { /* ignore */ }
    try { fs.rmSync(lockPath, { force: true }); } catch { /* ignore */ }
  }
}

/**
 * 写一批 claims 到 longmemory claim store。
 * @param {{storeRoot:string, claims:any[], at?:number, createStore?:Function|null, env?:Record<string,string|undefined>, lockTimeoutMs?:number, lockStaleMs?:number}} input
 * @returns {Promise<{ok:boolean, available:boolean, total:number, written:number, unchanged:number, verifyOk:boolean|null, storeRoot:string, error?:string}>}
 */
export async function writeClaimsToStore({ storeRoot, claims, at = Date.now(), createStore = null, env = process.env, lockTimeoutMs = 3000, lockStaleMs = 30000 } = {}) {
  const list = (Array.isArray(claims) ? claims : []).filter(Boolean);
  const base = { ok: false, available: true, total: list.length, written: 0, unchanged: 0, verifyOk: null, storeRoot };
  if (list.length === 0) return { ...base, ok: true };
  const work = async () => {
    let make = createStore;
    if (typeof make !== "function") {
      const r = await resolveMemoryStore({ env });
      if (!r.ok) return { ...base, available: false, error: r.error ?? "longmemory store 不可解析" };
      make = r.createStore;
    }
    try {
      const store = make({ root: storeRoot, user: "owner" });
      try {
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
      } finally {
        try { store.close?.(); } catch { /* ignore */ }
      }
    } catch (error) {
      return { ...base, ok: false, error: String(error?.message ?? error) };
    }
  };
  try {
    // B2：跨进程串行化 putMany → writeManifest → verify（多会话/与 longmemory 共用一份库时避免 manifest 竞态）。
    return await withStoreLock(storeRoot, work, { timeoutMs: lockTimeoutMs, staleMs: lockStaleMs });
  } catch (error) {
    return { ...base, ok: false, error: String(error?.message ?? error) };
  }
}

/**
 * 带写侧对账的 claim 写入：先读现有 claims，与新抽取的 claims 做 ADD/UPDATE/DELETE/NOOP 对账，
 * 再把对账产出的最终 claims（新增 / 被替代的旧 claim / 合并证据的旧 claim）写回 store。
 * 返回在 writeClaimsToStore 的基础上多带 operations / summary / reconcile。
 *
 * @param {{storeRoot:string, claims:any[], at?:number, createStore?:Function|null, env?:Record<string,string|undefined>,
 *          lockTimeoutMs?:number, lockStaleMs?:number, reconcile?:boolean, reconcileSettings?:any}} input
 */
export async function writeClaimsToStoreWithReconcile({ storeRoot, claims, at = Date.now(), createStore = null, env = process.env, lockTimeoutMs = 3000, lockStaleMs = 30000, reconcile = true, reconcileSettings = null } = {}) {
  const incoming = Array.isArray(claims) ? claims.filter(Boolean) : [];
  if (incoming.length === 0) return writeClaimsToStore({ storeRoot, claims: [], at, createStore, env, lockTimeoutMs, lockStaleMs });
  let plan = null;
  if (reconcile) {
    let existing = [];
    try {
      const loaded = readClaimsFromStore(storeRoot);
      if (loaded && loaded.ok === true && Array.isArray(loaded.claims)) existing = loaded.claims;
    } catch {
      existing = [];
    }
    plan = reconcileClaims({ incoming, existing, now: at, settings: reconcileSettings });
  }
  const toWrite = plan ? plan.toWrite : incoming;
  const res = await writeClaimsToStore({ storeRoot, claims: toWrite, at, createStore, env, lockTimeoutMs, lockStaleMs });
  if (!plan) return { ...res, reconcile: false };
  return {
    ...res,
    total: incoming.length,
    unchanged: Number(res.unchanged ?? 0) + plan.skippedNoop,
    ...(res.ok ? { operations: plan.operations, summary: plan.summary } : {}),
    reconcile: true,
  };
}

export default { memoryStoreRoot, resolveMemoryStore, writeClaimsToStore, writeClaimsToStoreWithReconcile, withStoreLock, STORE_LOCK_FILE };
