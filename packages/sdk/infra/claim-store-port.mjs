/**
 * infra/claim-store-port.mjs —— 把内置 claim store 包成一个可注入的端口：
 *   { root, read() → {ok, claims, total, broken?}, write(claims, {at}) → {ok, written, unchanged, ...}, verify() }
 *
 * 第三方流程（flows.extract）只调用 read/write；想换存储就传自己的同形对象。
 * 默认实现：readClaimsFromStore + writeClaimsToStore（与宿主的自动提取/手动提取同一条写路径）。
 */
import { readClaimsFromStore } from "./claim-store.mjs";
import { writeClaimsToStore, writeClaimsToStoreWithReconcile } from "./memory-store.mjs";

/**
 * @param {{root:string, createStore?:Function|null, env?:Record<string,string|undefined>, lockTimeoutMs?:number, lockStaleMs?:number}} opts
 */
export function createClaimStorePort({ root, createStore = null, env = process.env, lockTimeoutMs = 3000, lockStaleMs = 30000 } = {}) {
  if (typeof root !== "string" || root.trim() === "") throw new Error("createClaimStorePort: 需要 root");
  const abs = String(root);
  return Object.freeze({
    root: abs,
    read() {
      return readClaimsFromStore(abs);
    },
    async write(claims, { at = Date.now(), reconcile = true } = {}) {
      const args = {
        storeRoot: abs,
        claims: Array.isArray(claims) ? claims : [],
        at,
        createStore,
        env,
        lockTimeoutMs,
        lockStaleMs,
      };
      const res = reconcile
        ? await writeClaimsToStoreWithReconcile(args)
        : await writeClaimsToStore(args);
      return res;
    },
    verify() {
      try {
        const store = (typeof createStore === "function" ? createStore : null);
        if (!store) return { ok: true, skipped: "no-store-instance" };
        const res = store({ root: abs, user: "owner" }).verify?.();
        return res && typeof res === "object" ? res : { ok: true };
      } catch (error) {
        return { ok: false, error: String(error?.message ?? error) };
      }
    },
  });
}

export default { createClaimStorePort };
