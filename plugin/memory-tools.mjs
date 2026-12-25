/**
 * plugin/memory-tools.mjs —— B1：记忆管理面（host 工具 + 可复用纯函数）。
 *
 * 解决的问题：写错/过时的 claim 会一直被召回，用户却没有入口查看/改状态。
 * 入口：
 *   · host 工具 `memory_search`（列/搜当前工作区可见的 claims）与 `memory_mark`（改 state）；
 *   · CLI `scripts/memory.mjs search|mark`。
 * 边界：
 *   · 只允许动**当前可见 scope**（`isScopeVisible`：同 scope / u: 全局 / w: 祖先）的 claim；不可见的 id 一律拒绝，
 *     不暴露存在性以外的信息；
 *   · 不物理删除（longmemory 的权威 kind 只增不改），只改 claim.state（observed / candidate / semantic / disputed /
 *     invalidated / stale）—— 召回算法本来就不召回 invalidated/stale/disputed；
 *   · 写走 `claim-store`（putMany → writeManifest → verify）并用 `withStoreLock` 串行化（B2）；
 *   · 忽略 _store 元数据；可选 reason 记进 `_store.stateReason`（不参与内容比较）。
 */
import { CLAIM_STATES } from "@morning-start/dsh-context-forge-sdk/contract/names.mjs";
import { isScopeVisible, workspaceScopeKey } from "@morning-start/dsh-context-forge-sdk/contract/scope.mjs";
import { recordedByOf } from "@morning-start/dsh-context-forge-sdk/infra/claim-provenance.mjs";
import { createClaimStore, readClaimsFromStore } from "./claim-store.mjs";
import { memoryStoreRoot, withStoreLock } from "./memory-store.mjs";
import { supersedeClaim, invalidateClaim, adjudicateClaims } from "./memory-lifecycle.mjs";
import { consolidateClaims } from "./memory-consolidate.mjs";
import { modelPortFor } from "@morning-start/dsh-context-forge-sdk/ports/index.mjs";

const MAX_LIMIT = 100;
const DEFAULT_LIMIT = 20;

function clampLimit(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return DEFAULT_LIMIT;
  const i = Math.trunc(n);
  if (i < 1) return 1;
  if (i > MAX_LIMIT) return MAX_LIMIT;
  return i;
}

function citeOf(claim) {
  const s = Array.isArray(claim?.support) ? claim.support[0] : null;
  if (!s || typeof s !== "object") return null;
  return { episode: s.episode ?? null, seq: s.seq ?? null, quote: s.quote ?? null };
}

/**
 * 列/搜对 `scopeKey` 可见的 claims（含 invalidated 等——管理面要能看到它们）。
 * @param {{home:string, scopeKey:string, query?:string, limit?:number, state?:string|null, kind?:string|null}} input
 */
export function searchClaims({ home, scopeKey, query = "", limit = DEFAULT_LIMIT, state = null, kind = null } = {}) {
  if (typeof scopeKey !== "string" || scopeKey.trim() === "") {
    return { ok: false, error: { code: "memory/no-scope", message: "没有工作区 scope（需要当前会话的 cwd）" } };
  }
  const loaded = readClaimsFromStore(memoryStoreRoot(home));
  if (!loaded.ok) return { ok: false, error: { code: "memory/store-unavailable", message: String(loaded.error ?? "记忆库不可读") } };
  const q = String(query ?? "").trim().toLowerCase();
  const matched = loaded.claims.filter((c) => {
    if (!c || typeof c !== "object") return false;
    if (!isScopeVisible(c.scopeKey, scopeKey)) return false;
    if (typeof state === "string" && state !== "" && (c.state ?? "observed") !== state) return false;
    if (typeof kind === "string" && kind !== "" && c.kind !== kind) return false;
    if (q === "") return true;
    const hay = [c.text, ...(Array.isArray(c.support) ? c.support.map((s) => s?.quote) : [])].filter((x) => typeof x === "string").join("\n").toLowerCase();
    return hay.includes(q);
  });
  matched.sort((a, b) => {
    const ta = Number(a?._store?.updatedAt ?? 0) || 0;
    const tb = Number(b?._store?.updatedAt ?? 0) || 0;
    if (ta !== tb) return tb - ta;
    return String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0;
  });
  const lim = clampLimit(limit);
  return {
    ok: true,
    scopeKey,
    total: loaded.total,
    broken: loaded.broken ?? 0,
    matched: matched.length,
    returned: Math.min(matched.length, lim),
    claims: matched.slice(0, lim).map((c) => ({
      id: c.id,
      kind: c.kind,
      state: c.state ?? "observed",
      text: c.text ?? "",
      scopeKey: c.scopeKey,
      cite: citeOf(c),
      recordedBy: recordedByOf(c),
      pinned: c.pinned === true,
      ...(c.validFrom !== undefined ? { validFrom: c.validFrom } : {}),
      ...(c.validTo !== undefined ? { validTo: c.validTo } : {}),
      updatedAt: Number.isFinite(Number(c?._store?.updatedAt)) ? Number(c._store.updatedAt) : null,
    })),
  };
}

/**
 * 改一条可见 claim 的 state。不可见/不存在/非法 state 都拒绝；同 state 幂等（不写盘）。
 * @param {{home:string, scopeKey:string, id:string, state:string, reason?:string, now?:number}} input
 */
export async function markClaimState({ home, scopeKey, id, state, reason = null, now = Date.now() } = {}) {
  if (typeof scopeKey !== "string" || scopeKey.trim() === "") {
    return { ok: false, error: { code: "memory/no-scope", message: "没有工作区 scope（需要当前会话的 cwd）" } };
  }
  if (typeof id !== "string" || id.trim() === "") {
    return { ok: false, error: { code: "memory/not-found", message: "需要 claim id" } };
  }
  if (!CLAIM_STATES.includes(state)) {
    return { ok: false, error: { code: "memory/invalid-state", message: `state 必须是 ${CLAIM_STATES.join("|")} 之一` } };
  }
  const loaded = readClaimsFromStore(memoryStoreRoot(home));
  if (!loaded.ok) return { ok: false, error: { code: "memory/store-unavailable", message: String(loaded.error ?? "记忆库不可读") } };
  const claim = loaded.claims.find((c) => c && c.id === id);
  if (!claim) return { ok: false, error: { code: "memory/not-found", message: `没有这条 claim：${id}` } };
  if (!isScopeVisible(claim.scopeKey, scopeKey)) {
    return { ok: false, error: { code: "memory/not-visible", message: `claim ${id} 不在当前可见作用域（${scopeKey}）` } };
  }
  const previousState = claim.state ?? "observed";
  if (previousState === state) {
    return { ok: true, id, previousState, newState: state, changed: false, verifyOk: null };
  }
  const root = memoryStoreRoot(home);
  const updated = { ...claim, state };
  // 双时态：从失效/争议状态改回可召回状态时，撤掉自动收尾的 validTo（只清 validToAuto 标记的，不动手工设置的有效期）。
  if (["observed", "candidate", "semantic"].includes(state) && claim._store?.validToAuto === true) {
    delete updated.validTo;
    updated._store = { ...(claim._store && typeof claim._store === "object" ? claim._store : {}), validToAuto: false };
  }
  if (typeof reason === "string" && reason.trim() !== "") {
    updated._store = { ...(claim._store && typeof claim._store === "object" ? claim._store : {}), stateReason: reason.trim().slice(0, 500) };
  }
  let written;
  try {
    written = await withStoreLock(root, async () => {
      const store = createClaimStore({ root, user: "owner" });
      if (typeof store.ensureDirs === "function") store.ensureDirs();
      const put = store.putMany("claims", [updated], { at: now });
      store.writeManifest(now);
      let verifyOk = null;
      try { verifyOk = store.verify()?.ok !== false; } catch { verifyOk = false; }
      try { store.close?.(); } catch { /* ignore */ }
      return { put, verifyOk };
    }, { timeoutMs: 3000 });
  } catch (error) {
    return {
      ok: false,
      error: { code: error?.code === "store/busy" ? "store/busy" : "memory/write-failed", message: String(error?.message ?? error) },
    };
  }
  if (written.verifyOk === false) {
    return { ok: false, error: { code: "memory/write-failed", message: "写入后 manifest 校验失败" } };
  }
  return { ok: true, id, previousState, newState: state, changed: Number(written.put?.written ?? 0) > 0, verifyOk: written.verifyOk };
}

/**
 * 把一条可见 claim 固定/取消固定为核心记忆（pinned）：pinned=true 的 claim 会在每步 pre-step
 * 通过 `memory:core` 注入槽始终注入（独立预算），不依赖 query 命中。
 * @param {{home:string, scopeKey:string, id:string, pinned:boolean, now?:number}} input
 */
export async function setClaimPinned({ home, scopeKey, id, pinned = true, now = Date.now() } = {}) {
  if (typeof scopeKey !== "string" || scopeKey.trim() === "") {
    return { ok: false, error: { code: "memory/no-scope", message: "没有工作区 scope（需要当前会话的 cwd）" } };
  }
  if (typeof id !== "string" || id.trim() === "") {
    return { ok: false, error: { code: "memory/not-found", message: "需要 claim id" } };
  }
  if (typeof pinned !== "boolean") {
    return { ok: false, error: { code: "memory/invalid-pinned", message: "pinned 必须是 boolean" } };
  }
  const loaded = readClaimsFromStore(memoryStoreRoot(home));
  if (!loaded.ok) return { ok: false, error: { code: "memory/store-unavailable", message: String(loaded.error ?? "记忆库不可读") } };
  const claim = loaded.claims.find((c) => c && c.id === id);
  if (!claim) return { ok: false, error: { code: "memory/not-found", message: `没有这条 claim：${id}` } };
  if (!isScopeVisible(claim.scopeKey, scopeKey)) {
    return { ok: false, error: { code: "memory/not-visible", message: `claim ${id} 不在当前可见作用域（${scopeKey}）` } };
  }
  if ((claim.pinned === true) === pinned) {
    return { ok: true, id, pinned, changed: false, verifyOk: null };
  }
  const root = memoryStoreRoot(home);
  const updated = { ...claim };
  if (pinned) updated.pinned = true;
  else delete updated.pinned;
  updated._store = {
    ...(claim._store && typeof claim._store === "object" ? claim._store : {}),
    ...(pinned ? { pinnedAt: now } : { unpinnedAt: now }),
  };
  let written;
  try {
    written = await withStoreLock(root, async () => {
      const store = createClaimStore({ root, user: "owner" });
      if (typeof store.ensureDirs === "function") store.ensureDirs();
      const put = store.putMany("claims", [updated], { at: now });
      store.writeManifest(now);
      let verifyOk = null;
      try { verifyOk = store.verify()?.ok !== false; } catch { verifyOk = false; }
      try { store.close?.(); } catch { /* ignore */ }
      return { put, verifyOk };
    }, { timeoutMs: 3000 });
  } catch (error) {
    return { ok: false, error: { code: error?.code === "store/busy" ? "store/busy" : "memory/write-failed", message: String(error?.message ?? error) } };
  }
  if (written.verifyOk === false) {
    return { ok: false, error: { code: "memory/write-failed", message: "写入后 manifest 校验失败" } };
  }
  return { ok: true, id, pinned, changed: Number(written.put?.written ?? 0) > 0, verifyOk: written.verifyOk };
}

function scopeOfExec(exec) {
  const session = exec?.agent?.session ?? null;
  return workspaceScopeKey(session?.header?.cwd ?? session?.cwd);
}

const textOutput = {
  render(_args, value) {
    return [{ type: "text", text: JSON.stringify(value) }];
  },
};

/**
 * @param {{home:string}} deps
 * @returns {any[]} host 工具数组（index.js 逐个 ctx.tools.register）
 */
export function createMemoryTools({ home, model = null } = {}) {
  const memorySearch = {
    name: "memory_search",
    description: "查看/搜索当前工作区能看到的长期记忆（claims）：传 query 按文本词面过滤（空=列出最近的）；返回 id / kind / state / text / scopeKey / 出处（cite） / 记录算法（recordedBy，旧记忆可能为 null）。管理用——含已失效的记忆（看 state）。",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "要搜的词（不区分大小写；空=列出最近的）" },
        limit: { type: "integer", description: `最多返回几条（默认 ${DEFAULT_LIMIT}，最大 ${MAX_LIMIT}）` },
        state: { type: "string", description: "只看某个 state（observed / invalidated / stale / disputed / candidate / semantic）" },
        kind: { type: "string", description: "只看某个 kind（fact / rule / antipattern / preference / pattern）" },
      },
      required: [],
      additionalProperties: false,
    },
    output: { schema: { type: "object" }, ...textOutput },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      try {
        const scopeKey = scopeOfExec(exec);
        if (!scopeKey) return { ok: false, error: { code: "memory/no-scope", message: "当前会话没有 cwd，无法确定工作区" } };
        return searchClaims({
          home,
          scopeKey,
          query: typeof args?.query === "string" ? args.query : "",
          limit: args?.limit,
          state: typeof args?.state === "string" ? args.state : null,
          kind: typeof args?.kind === "string" ? args.kind : null,
        });
      } catch (error) {
        return { ok: false, error: { code: "memory/store-unavailable", message: String(error?.message ?? error) } };
      }
    },
  };

  const memoryMark = {
    name: "memory_mark",
    description: "把当前工作区可见的一条长期记忆（claim，按 id）标成 observed / invalidated / stale / disputed / candidate / semantic。标成 invalidated/stale/disputed 后它不再被召回；可改回 observed。返回 previousState/newState。",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "claim id（从 memory_search 得到）" },
        state: { type: "string", description: "新 state：observed | invalidated | stale | disputed | candidate | semantic" },
        reason: { type: "string", description: "可选：为什么改（记进 _store.stateReason）" },
      },
      required: ["id", "state"],
      additionalProperties: false,
    },
    output: { schema: { type: "object" }, ...textOutput },
    isConcurrencySafe: () => false,
    execute: async (args, exec) => {
      try {
        const scopeKey = scopeOfExec(exec);
        if (!scopeKey) return { ok: false, error: { code: "memory/no-scope", message: "当前会话没有 cwd，无法确定工作区" } };
        return await markClaimState({
          home,
          scopeKey,
          id: args?.id,
          state: args?.state,
          reason: typeof args?.reason === "string" ? args.reason : null,
          now: Date.now(),
        });
      } catch (error) {
        return { ok: false, error: { code: "memory/write-failed", message: String(error?.message ?? error) } };
      }
    },
  };

  const memoryPin = {
    name: "memory_pin",
    description: "把当前工作区可见的一条长期记忆（claim）固定/取消固定为「核心记忆」（pinned）。pinned=true 的 claim 会在每步 pre-step 始终注入（独立预算），不依赖 query 召回。",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "claim id（从 memory_search 得到）" },
        pinned: { type: "boolean", description: "true=固定为核心记忆；false=取消固定（默认 true）" },
      },
      required: ["id"],
      additionalProperties: false,
    },
    output: { schema: { type: "object" }, ...textOutput },
    isConcurrencySafe: () => false,
    execute: async (args, exec) => {
      try {
        const scopeKey = scopeOfExec(exec);
        if (!scopeKey) return { ok: false, error: { code: "memory/no-scope", message: "当前会话没有 cwd，无法确定工作区" } };
        const pinned = typeof args?.pinned === "boolean" ? args.pinned : true;
        return await setClaimPinned({ home, scopeKey, id: args?.id, pinned, now: Date.now() });
      } catch (error) {
        return { ok: false, error: { code: "memory/write-failed", message: String(error?.message ?? error) } };
      }
    },
  };

  const memorySupersede = {
    name: "memory_supersede",
    description: "用一条新的、已存在的 claim 替代旧 claim：旧 claim 置 invalidated 并记 supersededBy / 时间 / 原因；不物理删除。两条 claim 都必须在当前可见 scope。",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "要被替代的旧 claim id" },
        by: { type: "string", description: "替代它的新 claim id（必须已存在）" },
        reason: { type: "string", description: "可选：为什么替代" },
      },
      required: ["id", "by"],
      additionalProperties: false,
    },
    output: { schema: { type: "object" }, ...textOutput },
    isConcurrencySafe: () => false,
    execute: async (args, exec) => {
      try {
        const scopeKey = scopeOfExec(exec);
        if (!scopeKey) return { ok: false, error: { code: "memory/no-scope", message: "当前会话没有 cwd，无法确定工作区" } };
        return await supersedeClaim({
          home,
          scopeKey,
          id: args?.id,
          by: args?.by,
          reason: typeof args?.reason === "string" ? args.reason : null,
          now: Date.now(),
        });
      } catch (error) {
        return { ok: false, error: { code: "memory/write-failed", message: String(error?.message ?? error) } };
      }
    },
  };

  const memoryInvalidate = {
    name: "memory_invalidate",
    description: "把当前工作区可见的一条 claim 置 invalidated（无替代者），记原因/时间；不物理删除，之后可由裁决或 memory_mark 恢复。",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "要失效的 claim id" },
        reason: { type: "string", description: "可选：为什么失效" },
      },
      required: ["id"],
      additionalProperties: false,
    },
    output: { schema: { type: "object" }, ...textOutput },
    isConcurrencySafe: () => false,
    execute: async (args, exec) => {
      try {
        const scopeKey = scopeOfExec(exec);
        if (!scopeKey) return { ok: false, error: { code: "memory/no-scope", message: "当前会话没有 cwd，无法确定工作区" } };
        return await invalidateClaim({
          home,
          scopeKey,
          id: args?.id,
          reason: typeof args?.reason === "string" ? args.reason : null,
          now: Date.now(),
        });
      } catch (error) {
        return { ok: false, error: { code: "memory/write-failed", message: String(error?.message ?? error) } };
      }
    },
  };

  const memoryAdjudicate = {
    name: "memory_adjudicate",
    description: "对一组冲突 claim 裁决：winner 恢复/置为 winnerState（默认 observed），loser 置 loserState（默认 invalidated），并写一条 adjudications 记录。所有 claim 都必须在当前可见 scope。",
    parameters: {
      type: "object",
      properties: {
        claimIds: { type: "array", items: { type: "string" }, description: "参与裁决的 claim id（至少两条，包含 winnerId）" },
        winnerId: { type: "string", description: "胜出的 claim id" },
        loserIds: { type: "array", items: { type: "string" }, description: "可选：显式指定败方；省略时 claimIds 里除 winnerId 外都是败方" },
        winnerState: { type: "string", description: "可选：胜者状态，默认 observed（observed | candidate | semantic）" },
        loserState: { type: "string", description: "可选：败者状态，默认 invalidated（invalidated | stale | disputed）" },
        reason: { type: "string", description: "可选：裁决理由" },
      },
      required: ["claimIds", "winnerId"],
      additionalProperties: false,
    },
    output: { schema: { type: "object" }, ...textOutput },
    isConcurrencySafe: () => false,
    execute: async (args, exec) => {
      try {
        const scopeKey = scopeOfExec(exec);
        if (!scopeKey) return { ok: false, error: { code: "memory/no-scope", message: "当前会话没有 cwd，无法确定工作区" } };
        return await adjudicateClaims({
          home,
          scopeKey,
          claimIds: args?.claimIds,
          winnerId: args?.winnerId,
          loserIds: args?.loserIds,
          winnerState: typeof args?.winnerState === "string" ? args.winnerState : null,
          loserState: typeof args?.loserState === "string" ? args.loserState : "invalidated",
          reason: typeof args?.reason === "string" ? args.reason : null,
          now: Date.now(),
        });
      } catch (error) {
        return { ok: false, error: { code: "memory/write-failed", message: String(error?.message ?? error) } };
      }
    },
  };

  const memoryConsolidate = {
    name: "memory_consolidate",
    description: "用模型把当前工作区可见、措辞相近的同 kind 记忆整合成更短的候选结论（state=candidate，带来源出处与 derived_from 链接）；不删除来源、不改来源状态。没有模型时不产出。",
    parameters: {
      type: "object",
      properties: {
        limit: { type: "integer", description: "最多整合几组（默认 5，最小 1，最大 20）" },
      },
      required: [],
      additionalProperties: false,
    },
    output: { schema: { type: "object" }, ...textOutput },
    isConcurrencySafe: () => false,
    execute: async (args, exec) => {
      try {
        const scopeKey = scopeOfExec(exec);
        if (!scopeKey) return { ok: false, error: { code: "memory/no-scope", message: "当前会话没有 cwd，无法确定工作区" } };
        const limit = Number.isInteger(args?.limit) ? Math.max(1, Math.min(20, args.limit)) : 5;
        return await consolidateClaims({
          home,
          scopeKey,
          model: modelPortFor({ model }, "memory"),
          now: Date.now(),
          limit,
        });
      } catch (error) {
        return { ok: false, error: { code: "memory/write-failed", message: String(error?.message ?? error) } };
      }
    },
  };

  return [memorySearch, memoryMark, memoryPin, memorySupersede, memoryInvalidate, memoryAdjudicate, memoryConsolidate];
}

export { supersedeClaim, invalidateClaim, adjudicateClaims };
export default { createMemoryTools, searchClaims, markClaimState, supersedeClaim, invalidateClaim, adjudicateClaims };
