/**
 * plugin/memory-lifecycle.mjs —— 把 claim 生命周期状态机落到本包的 claim store。
 *
 * 纯规则在 `@morning-start/dsh-context-forge-sdk/contract/claim-lifecycle.mjs`；
 * 这里只做：读库 → 作用域可见性校验 → 调纯函数 → putMany(+ adjudication) → manifest → verify。
 * 写入仍走 `withStoreLock`，不物理删除任何 claim。
 */
import { randomUUID } from "node:crypto";
import { isScopeVisible } from "@morning-start/dsh-context-forge-sdk/contract/scope.mjs";
import { supersedeClaim as supersedeClaimCore, invalidateClaim as invalidateClaimCore, adjudicateClaims as adjudicateClaimsCore } from "@morning-start/dsh-context-forge-sdk/contract/claim-lifecycle.mjs";
import { createClaimStore, readClaimsFromStore } from "./claim-store.mjs";
import { memoryStoreRoot, withStoreLock } from "./memory-store.mjs";

const fail = (code, message) => ({ ok: false, error: { code, message } });

function checkScope(scopeKey) {
  if (typeof scopeKey !== "string" || scopeKey.trim() === "") return fail("memory/no-scope", "没有工作区 scope（需要当前会话的 cwd）");
  return null;
}

function loadClaims(home) {
  const root = memoryStoreRoot(home);
  const loaded = readClaimsFromStore(root);
  if (!loaded.ok) return fail("memory/store-unavailable", String(loaded.error ?? "记忆库不可读"));
  return { root, claims: loaded.claims ?? [], total: loaded.total ?? 0 };
}

function visibleClaim(claims, id, scopeKey) {
  if (typeof id !== "string" || id.trim() === "") return fail("memory/not-found", "需要 claim id");
  const claim = claims.find((c) => c && c.id === id);
  if (!claim) return fail("memory/not-found", `没有这条 claim：${id}`);
  if (!isScopeVisible(claim.scopeKey, scopeKey)) return fail("memory/not-visible", `claim ${id} 不在当前可见作用域（${scopeKey}）`);
  return { claim };
}

async function writeLifecycle({ root, claims = [], adjudications = [], now }) {
  try {
    const written = await withStoreLock(root, async () => {
      const store = createClaimStore({ root, user: "owner" });
      if (typeof store.ensureDirs === "function") store.ensureDirs();
      const claimPut = claims.length > 0 ? store.putMany("claims", claims, { at: now }) : { total: 0, written: 0, unchanged: 0 };
      const adjudicationPut = adjudications.length > 0
        ? store.putMany("adjudications", adjudications, { at: now })
        : { total: 0, written: 0, unchanged: 0 };
      store.writeManifest(now);
      let verifyOk = null;
      try { verifyOk = store.verify()?.ok !== false; } catch { verifyOk = false; }
      try { store.close?.(); } catch { /* ignore */ }
      return { claimPut, adjudicationPut, verifyOk };
    }, { timeoutMs: 3000 });
    if (written.verifyOk === false) return fail("memory/write-failed", "写入后 manifest 校验失败");
    return {
      ok: true,
      changed: Number(written.claimPut?.written ?? 0) > 0 || Number(written.adjudicationPut?.written ?? 0) > 0,
      written: Number(written.claimPut?.written ?? 0),
      unchanged: Number(written.claimPut?.unchanged ?? 0),
      verifyOk: written.verifyOk,
    };
  } catch (error) {
    return fail(error?.code === "store/busy" ? "store/busy" : "memory/write-failed", String(error?.message ?? error));
  }
}

/**
 * 旧 claim（id）被另一个已存在的 claim（by）替代。
 * @param {{home:string, scopeKey:string, id:string, by:string, reason?:string|null, now?:number}} input
 */
export async function supersedeClaim({ home, scopeKey, id, by, reason = null, now = Date.now() } = {}) {
  const scopeError = checkScope(scopeKey);
  if (scopeError) return scopeError;
  const loaded = loadClaims(home);
  if (loaded.ok === false) return loaded;
  if (typeof by !== "string" || by.trim() === "") return fail("memory/not-found", "supersede 需要替代 claim 的 id（by）");
  if (by === id) return fail("memory/invalid-transition", "一条 claim 不能替代自己");
  const oldFound = visibleClaim(loaded.claims, id, scopeKey);
  if (oldFound.ok === false) return oldFound;
  const newFound = visibleClaim(loaded.claims, by, scopeKey);
  if (newFound.ok === false) return newFound;
  const next = supersedeClaimCore(oldFound.claim, { by, at: now, reason });
  if (!next.ok) return { ok: false, error: next.error };
  if (next.changed === false) {
    return { ok: true, id, by, previousState: next.previousState, newState: next.newState, changed: false, written: 0, verifyOk: null };
  }
  const written = await writeLifecycle({ root: loaded.root, claims: [next.claim], now });
  if (!written.ok) return written;
  return {
    ok: true,
    id,
    by,
    previousState: next.previousState,
    newState: next.newState,
    changed: written.changed,
    written: written.written,
    verifyOk: written.verifyOk,
  };
}

/**
 * 无替代者，直接置 invalidated。
 * @param {{home:string, scopeKey:string, id:string, reason?:string|null, now?:number}} input
 */
export async function invalidateClaim({ home, scopeKey, id, reason = null, now = Date.now() } = {}) {
  const scopeError = checkScope(scopeKey);
  if (scopeError) return scopeError;
  const loaded = loadClaims(home);
  if (loaded.ok === false) return loaded;
  const found = visibleClaim(loaded.claims, id, scopeKey);
  if (found.ok === false) return found;
  const next = invalidateClaimCore(found.claim, { at: now, reason });
  if (!next.ok) return { ok: false, error: next.error };
  if (next.changed === false) {
    return { ok: true, id, previousState: "invalidated", newState: "invalidated", changed: false, written: 0, verifyOk: null };
  }
  const written = await writeLifecycle({ root: loaded.root, claims: [next.claim], now });
  if (!written.ok) return written;
  return {
    ok: true,
    id,
    previousState: next.previousState,
    newState: next.newState,
    changed: written.changed,
    written: written.written,
    verifyOk: written.verifyOk,
  };
}

/**
 * 对一组冲突 claim 裁决，并落一条 adjudication 记录。
 * @param {{home:string, scopeKey:string, claimIds:string[], winnerId:string, loserIds?:string[]|null,
 *          winnerState?:string, loserState?:string, adjudicationId?:string, reason?:string|null, now?:number}} input
 */
export async function adjudicateClaims({
  home,
  scopeKey,
  claimIds,
  winnerId,
  loserIds = null,
  winnerState = null,
  loserState = "invalidated",
  adjudicationId = null,
  reason = null,
  now = Date.now(),
} = {}) {
  const scopeError = checkScope(scopeKey);
  if (scopeError) return scopeError;
  if (typeof winnerId !== "string" || winnerId.trim() === "") return fail("memory/adjudicate", "adjudicate 需要 winnerId");
  const ids = Array.isArray(claimIds) ? [...new Set(claimIds.filter((x) => typeof x === "string" && x !== ""))] : [];
  const loserInput = Array.isArray(loserIds) ? [...new Set(loserIds.filter((x) => typeof x === "string" && x !== ""))] : null;
  if (ids.length === 0 && loserInput === null) return fail("memory/adjudicate", "adjudicate 需要 claimIds 或 loserIds（至少两条）");
  const loaded = loadClaims(home);
  if (loaded.ok === false) return loaded;
  const inputIds = ids.length > 0
    ? [...new Set([...ids, ...(loserInput ?? []), winnerId])]
    : [...new Set([winnerId, ...(loserInput ?? [])])];
  if (!inputIds.includes(winnerId)) return fail("memory/adjudicate", "winnerId 必须在 claimIds 里");
  const resolved = [];
  for (const id of inputIds) {
    const found = visibleClaim(loaded.claims, id, scopeKey);
    if (found.ok === false) return found;
    resolved.push(found.claim);
  }
  const losers = loserInput ?? inputIds.filter((id) => id !== winnerId);
  const aId = typeof adjudicationId === "string" && adjudicationId.trim() !== "" ? adjudicationId.trim() : `adj-${now}-${randomUUID().slice(0, 8)}`;
  const next = adjudicateClaimsCore({
    claims: resolved,
    winnerId,
    loserIds: losers,
    winnerState,
    loserState,
    adjudicationId: aId,
    scopeKey,
    at: now,
    reason,
  });
  if (!next.ok) return { ok: false, error: next.error };
  const written = await writeLifecycle({ root: loaded.root, claims: next.claims, adjudications: [next.adjudication], now });
  if (!written.ok) return written;
  return {
    ok: true,
    adjudicationId: aId,
    winnerId,
    loserIds: losers,
    winnerState: next.adjudication.winnerState,
    loserState,
    claims: next.claims.map((c) => ({ id: c.id, state: c.state })),
    changed: written.changed,
    written: written.written,
    verifyOk: written.verifyOk,
  };
}

export default { supersedeClaim, invalidateClaim, adjudicateClaims };
