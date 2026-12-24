/**
 * plugin/archive-signal.mjs —— 宿主「归档」信号 → SessionContext.archive()。
 *
 * DSH 的归档不是销毁：`workspaceRegistry.archiveSession()` 把会话 id 追加到 workspace 域的
 * durable 全局状态 `archivedSessionIds`，会话仍留在 live store，`session/disposed` 不会发。
 * 真正的归档信号是 `domain/changed`（workspace 域全局状态 put）：
 *   { domain: "workspace", table: "", key: "", operation: "put", value: { archivedSessionIds: [...] } }
 *
 * 只对「已存在 SessionContext 的会话」调 archive()（没有上下文就没有对象 provider 需要收尾）；
 * 同一批 archivedSessionIds 重复广播不会重复调；取消归档后再次归档会再次触发。
 */

/**
 * @param {{sessionCache?: {peek?: (args:{sessionId?:string, session?:any})=>any}, now?:()=>number}} deps
 */
export function createArchiveSignalHandler({ sessionCache = null, now = () => Date.now() } = {}) {
  let seen = new Set();

  /**
   * @param {{domain?:string, table?:string, key?:string, operation?:string, value?:any}} change
   * @returns {string[]} 本次新归档且已有会话上下文的 session id（便于测试/诊断）
   */
  return function onDomainChanged(change) {
    if (!change || change.domain !== "workspace" || change.operation !== "put") return [];
    const state = change.value;
    if (!state || !Array.isArray(state.archivedSessionIds)) return [];
    const next = new Set(state.archivedSessionIds.map((id) => String(id)));
    const newlyArchived = [...next].filter((id) => !seen.has(id));
    seen = next;
    const triggered = [];
    for (const sid of newlyArchived) {
      let ctxSession = null;
      try {
        ctxSession = typeof sessionCache?.peek === "function" ? sessionCache.peek({ sessionId: sid }) : null;
      } catch {
        ctxSession = null;
      }
      if (!ctxSession || typeof ctxSession.archive !== "function") continue;
      triggered.push(sid);
      try {
        void Promise.resolve(ctxSession.archive({ sessionId: sid, now: now() })).catch(() => {});
      } catch {
        /* 单个 provider 归档钩子失败不影响其它会话/宿主 */
      }
    }
    return triggered;
  };
}

export default { createArchiveSignalHandler };
