/**
 * contract/claim-lifecycle.mjs —— 记忆 claim 的生命周期状态机（纯函数，不碰存储/宿主）。
 *
 * 它不是某个存储实现的一部分：任何记忆 provider / 宿主都可以用同一套规则决定
 * 「谁被替代、谁失效、争议由谁裁决」。真正的存储写入（claim store / adjudications）
 * 仍由调用方完成。
 *
 * 状态来自 claim 契约（names.mjs 的 CLAIM_STATES）：
 *   observed / candidate / semantic / disputed / invalidated / stale
 *
 * 三个动作：
 *   supersede —— 旧 claim 被新 claim 替代：旧记录 state=invalidated，
 *                并在 _store.lifecycle / _store.supersededBy 记下替代者与时间。
 *   invalidate —— 无替代者，已知失效：state=invalidated，记原因/时间。
 *   adjudicate —— 对一组冲突 claim 裁决：winner 回到 observed（或指定 winnerState），
 *                 其余 loser 置 invalidated（或指定 loserState）；产出 adjudication 记录。
 *
 * 规则：同状态是幂等的；不允许的非空迁移返回 claim/invalid-transition；
 * 永远只增不删 claim 记录（调用方写回原 id 的更新版，不物理删除）。
 */
import { CLAIM_STATES, CLAIM_LIFECYCLE_ACTIONS } from "./names.mjs";

export { CLAIM_LIFECYCLE_ACTIONS };

/** 允许的状态迁移；同状态迁移由调用方按幂等处理。 */
export const CLAIM_STATE_TRANSITIONS = Object.freeze({
  observed: Object.freeze(["candidate", "semantic", "disputed", "invalidated", "stale"]),
  candidate: Object.freeze(["observed", "semantic", "disputed", "invalidated", "stale"]),
  semantic: Object.freeze(["disputed", "invalidated", "stale"]),
  disputed: Object.freeze(["observed", "semantic", "invalidated", "stale"]),
  invalidated: Object.freeze(["observed"]),
  stale: Object.freeze(["observed", "invalidated"]),
});

const fail = (code, message) => ({ ok: false, error: { code, message } });

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function finiteTime(value, fallback) {
  return Number.isFinite(value) ? value : fallback;
}

/** @param {string} from @param {string} to */
export function canTransitionClaimState(from, to) {
  const current = CLAIM_STATES.includes(from) ? from : "observed";
  if (!CLAIM_STATES.includes(to)) return false;
  if (current === to) return true;
  return (CLAIM_STATE_TRANSITIONS[current] ?? []).includes(to);
}

function annotate(claim, { action, at, reason = null, previousState, extra = null }) {
  const store = isObject(claim._store) ? { ...claim._store } : {};
  if (typeof reason === "string" && reason.trim() !== "") store.stateReason = reason.trim().slice(0, 500);
  store.lifecycle = {
    action,
    at,
    ...(typeof reason === "string" && reason.trim() !== "" ? { reason: reason.trim().slice(0, 500) } : {}),
    previousState: previousState ?? "observed",
    ...(extra ?? {}),
  };
  return { ...claim, _store: store };
}

const CLOSED_STATES = new Set(["invalidated", "stale", "disputed"]);

/** 双时态（v2.3）：失效/争议时给 validTo 收尾（取 at，若已有更早的 validTo 则保留更早的）。 */
function endValidity(claim, at) {
  const previous = claim.validTo;
  if (previous !== undefined && previous !== null && Number.isFinite(Number(previous)) && Number(previous) <= at) return claim;
  const store = isObject(claim._store) ? { ...claim._store } : {};
  store.validToAuto = true;
  return { ...claim, validTo: at, _store: store };
}

/** 重新打开（invalidated/stale/disputed → observed/candidate/semantic）时，撤掉自动收尾的 validTo。 */
function reopenValidity(claim, previousState, toState) {
  if (CLOSED_STATES.has(previousState) && !CLOSED_STATES.has(toState) && claim?._store?.validToAuto === true) {
    const { validTo: _dropped, ...rest } = claim;
    return { ...rest, _store: { ...(isObject(rest._store) ? rest._store : {}), validToAuto: false } };
  }
  return claim;
}

/**
 * 把一条 claim 迁到目标状态；不修改入参。返回新 claim（created 副本）。
 * @param {any} claim
 * @param {string} toState
 * @param {{at?:number, reason?:string|null, action?:string, extra?:object}} [opts]
 */
export function transitionClaimState(claim, toState, { at = Date.now(), reason = null, action = "transition", extra = null } = {}) {
  if (!isObject(claim)) return fail("claim/invalid", "claim must be an object");
  if (typeof claim.id !== "string" || claim.id === "") return fail("claim/id", "claim.id must be a non-empty string");
  if (!CLAIM_STATES.includes(toState)) return fail("claim/invalid-state", `state must be one of ${CLAIM_STATES.join("|")}`);
  const previousState = CLAIM_STATES.includes(claim.state) ? claim.state : "observed";
  if (!canTransitionClaimState(previousState, toState)) {
    return fail("claim/invalid-transition", `${previousState} → ${toState} is not allowed`);
  }
  const changed = previousState !== toState;
  let next = annotate({ ...claim, state: toState }, { action, at: finiteTime(at, Date.now()), reason, previousState, extra });
  if (CLOSED_STATES.has(toState)) next = endValidity(next, finiteTime(at, Date.now()));
  else next = reopenValidity(next, previousState, toState);
  return { ok: true, changed, previousState, newState: toState, claim: next };
}

/**
 * 旧 claim 被 `by` 替代。
 * @param {any} claim
 * @param {{by:string, at?:number, reason?:string|null}} opts
 */
export function supersedeClaim(claim, { by, at = Date.now(), reason = null } = {}) {
  if (!isObject(claim)) return fail("claim/invalid", "claim must be an object");
  if (typeof claim.id !== "string" || claim.id === "") return fail("claim/id", "claim.id must be a non-empty string");
  if (typeof by !== "string" || by.trim() === "") return fail("claim/supersedes", "supersede needs the replacement claim id");
  if (by === claim.id) return fail("claim/supersedes", "a claim cannot supersede itself");
  const existing = claim._store?.lifecycle?.action === "supersede" ? claim._store.lifecycle.supersededBy : undefined;
  if (existing === by) return { ok: true, changed: false, previousState: claim.state ?? "observed", newState: claim.state ?? "observed", claim };
  if (claim._store?.supersededBy && claim._store.supersededBy !== by) {
    return fail("claim/already-superseded", `claim already superseded by ${claim._store.supersededBy}`);
  }
  const previousState = CLAIM_STATES.includes(claim.state) ? claim.state : "observed";
  if (!canTransitionClaimState(previousState, "invalidated")) {
    return fail("claim/invalid-transition", `${previousState} → invalidated is not allowed`);
  }
  const time = finiteTime(at, Date.now());
  const next = annotate({ ...claim, state: "invalidated" }, {
    action: "supersede",
    at: time,
    reason,
    previousState,
    extra: { supersededBy: by.trim() },
  });
  next._store.supersededBy = by.trim();
  next._store.supersededAt = time;
  if (!(Number.isFinite(Number(next.validTo)) && Number(next.validTo) <= time)) {
    next.validTo = time;
    next._store.validToAuto = true;
  }
  return { ok: true, changed: previousState !== "invalidated" || !claim._store?.supersededBy, previousState, newState: "invalidated", claim: next };
}

/**
 * 无替代者的失效。
 * @param {any} claim
 * @param {{at?:number, reason?:string|null}} [opts]
 */
export function invalidateClaim(claim, { at = Date.now(), reason = null } = {}) {
  if (!isObject(claim)) return fail("claim/invalid", "claim must be an object");
  if (!CLAIM_STATES.includes(claim.state ?? "observed")) return fail("claim/invalid-state", "claim.state is not a known state");
  if ((claim.state ?? "observed") === "invalidated") {
    return { ok: true, changed: false, previousState: "invalidated", newState: "invalidated", claim };
  }
  return transitionClaimState(claim, "invalidated", { at, reason, action: "invalidate" });
}

/**
 * 对一组冲突 claim 裁决。
 * @param {{claims:any[], winnerId:string, loserIds?:string[]|null, winnerState?:string|null, loserState?:string,
 *          adjudicationId:string, scopeKey?:string|null, at?:number, reason?:string|null}} input
 */
export function adjudicateClaims({
  claims,
  winnerId,
  loserIds = null,
  winnerState = null,
  loserState = "invalidated",
  adjudicationId,
  scopeKey = null,
  at = Date.now(),
  reason = null,
} = {}) {
  if (!Array.isArray(claims) || claims.length < 2) return fail("claim/adjudicate", "adjudication needs at least two claims");
  if (claims.some((c) => !isObject(c) || typeof c.id !== "string" || c.id === "")) return fail("claim/invalid", "all claims need an id");
  if (typeof winnerId !== "string" || winnerId.trim() === "") return fail("claim/adjudicate", "adjudication needs winnerId");
  if (typeof adjudicationId !== "string" || adjudicationId.trim() === "") return fail("claim/adjudicate", "adjudication needs adjudicationId");
  const byId = new Map(claims.map((c) => [c.id, c]));
  const winner = byId.get(winnerId);
  if (!winner) return fail("claim/not-found", `winner claim not found: ${winnerId}`);
  const resolvedWinnerState = winnerState === null || winnerState === undefined
    ? (winner.state === "semantic" ? "semantic" : "observed")
    : winnerState;
  if (!CLAIM_STATES.includes(resolvedWinnerState) || !CLAIM_STATES.includes(loserState)) {
    return fail("claim/invalid-state", `winnerState/loserState must be one of ${CLAIM_STATES.join("|")}`);
  }
  const loserList = (Array.isArray(loserIds) ? [...new Set(loserIds)] : claims.map((c) => c.id).filter((id) => id !== winnerId));
  if (loserList.length === 0) return fail("claim/adjudicate", "adjudication needs at least one losing claim");
  if (loserList.includes(winnerId)) return fail("claim/adjudicate", "winnerId cannot also be a loser");
  for (const id of loserList) if (!byId.has(id)) return fail("claim/not-found", `loser claim not found: ${id}`);
  const time = finiteTime(at, Date.now());
  const updated = [];
  const transition = (claim, state, role) => {
    const previousState = CLAIM_STATES.includes(claim.state) ? claim.state : "observed";
    if (!canTransitionClaimState(previousState, state)) return fail("claim/invalid-transition", `${claim.id}: ${previousState} → ${state} is not allowed`);
    let next = annotate({ ...claim, state }, {
      action: "adjudicate",
      at: time,
      reason,
      previousState,
      extra: { adjudicationId, role, winnerId },
    });
    if (role === "loser" && CLOSED_STATES.has(state)) next = endValidity(next, time);
    updated.push(next);
    return null;
  };
  const winnerError = transition(winner, resolvedWinnerState, "winner");
  if (winnerError) return winnerError;
  for (const id of loserList) {
    const error = transition(byId.get(id), loserState, "loser");
    if (error) return error;
  }
  const adjudication = {
    id: adjudicationId.trim(),
    action: "adjudicate",
    at: time,
    scopeKey: scopeKey ?? winner.scopeKey ?? null,
    claimIds: [winnerId, ...loserList],
    winnerId,
    winnerState: resolvedWinnerState,
    loserIds: loserList,
    loserState,
    ...(typeof reason === "string" && reason.trim() !== "" ? { reason: reason.trim().slice(0, 500) } : {}),
    createdAt: time,
  };
  return { ok: true, changed: true, claims: updated, adjudication };
}

export default {
  CLAIM_LIFECYCLE_ACTIONS,
  CLAIM_STATE_TRANSITIONS,
  canTransitionClaimState,
  transitionClaimState,
  supersedeClaim,
  invalidateClaim,
  adjudicateClaims,
};
