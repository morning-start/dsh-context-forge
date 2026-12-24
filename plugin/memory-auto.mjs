/**
 * plugin/memory-auto.mjs —— 记忆写侧**自动触发**（v1.8，设计 10 §1/§2）。
 *
 * 与压缩的自动触发对称，但挂在 `agent/turn-stopping`（轮次收尾；此时本轮 user/assistant 事件都已落 seq，
 * 能作为 claim.support 的 (episode, seq) 证据；`agent/pre-step` 时本轮新 user 消息还没 append、没有 seq）。
 *
 * 触发（都是「距上次成功记忆写入（一次 ok:true 的提取，含 0 条）」的累计，OR）：
 *   · agent/turn-stopping 加 1 轮；≥ afterTurns（默认 10）→ 提取
 *   · agent/pre-step（enter 时）加 1 步；≥ afterSteps（默认 100）→ 提取
 *   · 自动压缩成功（auto-hook 的 onCompressed 回调）加 1 次；≥ afterCompressions（默认 5）→ 提取
 *   · 墙钟 ≥ afterMinutes（默认 0=关）
 *   · agent/disposed（onSessionEnd）与 agent 工具 `memory_extract_now`（onAgentCall）→ 立即提取（不看阈值）
 * 只在轮次收尾执行。提取是**增量**的（每会话 lastSeq 游标），成功（含 0 条）清零计数 + 前移游标，
 * 失败不清零/不前移（下一轮再试）。任何异常吞掉 —— 自动记忆绝不弄坏会话。
 *
 * 写库：只写进 longmemory 的 claim store（plugin/memory-store.mjs；一个写路径）。测试可注入 writeClaims。
 * 状态：<home>/context-forge/memory-auto/<sid>.json；最近一次结果：extract-last.json（设置页显示）。
 * （改名前的 compress-memory-container/memory-auto/… 只读回退；写入一律新目录）
 */
import fs from "node:fs";
import path from "node:path";

import {
  DEFAULT_MEMORY_POLICY,
  validateMemoryPolicy,
  tickMemoryCounter,
  memoryDue,
  applyMemoryRunOutcome,
  emptyMemoryRunState,
} from "@morning-start/dsh-context-forge-sdk/contract/memory-auto.mjs";
import { workspaceScopeKey } from "@morning-start/dsh-context-forge-sdk/contract/scope.mjs";
import { runExtractionCore, episodeIdForSession } from "./extract-core.mjs";
import { writeClaimsToStore, memoryStoreRoot } from "./memory-store.mjs";
import { readSelection } from "./auto-hook.mjs";
import { lastExtractionPath } from "./extract-once.mjs";
import { readConfigObject, readStateText, statePath } from "./paths.mjs";

/** @param {string} home */
export function memoryAutoDir(home) {
  return statePath(home, "memory-auto");
}

/** 会话状态文件路径（sid 只留文件名安全字符）。 */
export function memoryAutoStatePath(home, sessionId) {
  const safe = String(sessionId ?? "unknown").replace(/[^0-9a-zA-Z._-]/g, "_").slice(0, 120) || "unknown";
  return path.join(memoryAutoDir(home), `${safe}.json`);
}

/** 每会话记忆写入状态版本（v1.9.9）：旧文件没有 version 按 1 读；别的版本 → 当空状态。 */
export const MEMORY_AUTO_STATE_VERSION = 1;

function normalizeState(raw) {
  const s = raw && typeof raw === "object" ? raw : {};
  const n = (v) => (Number.isInteger(v) && v >= 0 ? v : 0);
  return {
    ...s,
    version: MEMORY_AUTO_STATE_VERSION,
    lastSeq: Number.isInteger(s.lastSeq) ? s.lastSeq : null,
    sinceLast: { turns: n(s.sinceLast?.turns), steps: n(s.sinceLast?.steps), compressions: n(s.sinceLast?.compressions) },
    lastRunAt: Number.isFinite(s.lastRunAt) ? s.lastRunAt : null,
  };
}

/** @param {string} home @param {string} sessionId */
export function loadMemoryAutoState(home, sessionId) {
  const raw = readStateText(home, "memory-auto", `${String(sessionId ?? "unknown").replace(/[^0-9a-zA-Z._-]/g, "_").slice(0, 120) || "unknown"}.json`);
  if (raw === null) return emptyMemoryRunState();
  try {
    const obj = JSON.parse(raw);
    if (obj?.version !== undefined && obj.version !== MEMORY_AUTO_STATE_VERSION) return emptyMemoryRunState();
    return normalizeState(obj);
  } catch {
    return emptyMemoryRunState();
  }
}

/** @param {string} home @param {string} sessionId @param {any} state */
export function saveMemoryAutoState(home, sessionId, state) {
  try {
    const file = memoryAutoStatePath(home, sessionId);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, `${JSON.stringify(normalizeState(state), null, 2)}\n`, "utf8");
    fs.renameSync(tmp, file);
    return true;
  } catch {
    return false;
  }
}

/** 读 `memoryAuto` 策略（config 里的 partial 与默认合并后校验；坏/缺 → 默认 10/100/5）。 @param {string} home */
export function readMemoryPolicy(home) {
  const cfg = readConfigObject(home);
  const raw = cfg?.memoryAuto;
  if (raw && typeof raw === "object") {
    const merged = { ...DEFAULT_MEMORY_POLICY, ...raw };
    if (validateMemoryPolicy(merged).ok) return merged;
  }
  return DEFAULT_MEMORY_POLICY;
}

function writeLastExtraction(home, result) {
  try {
    const file = lastExtractionPath(home);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(result, null, 2)}\n`, "utf8");
  } catch {
    /* 写不了 last 不影响结果 */
  }
}

function sessionOf(payload) {
  const agent = payload?.agent ?? null;
  const session = agent?.session ?? null;
  const sid = String(agent?.id ?? session?.id ?? "");
  return { session, sid };
}

function eventsOf(session) {
  try {
    if (typeof session?.snapshotEvents === "function") {
      const ev = session.snapshotEvents();
      if (Array.isArray(ev)) return ev;
    }
  } catch {
    /* ignore */
  }
  return [];
}

/** A3：写进每会话状态的「最近一次结果」摘要（不含整批 claims）。 */
function resultSummary(res) {
  return {
    ok: res?.ok === true,
    reason: Array.isArray(res?.reason) ? res.reason : res?.reason ?? null,
    claims: Number(res?.claims ?? 0),
    accepted: Number(res?.accepted ?? 0),
    written: Number(res?.written ?? 0),
    errors: Array.isArray(res?.errors) ? res.errors.length : 0,
    ...(res?.error ? { error: String(res.error).slice(0, 300) } : {}),
    ...(res?.storeAvailable === false ? { storeAvailable: false } : {}),
    at: res?.at ?? null,
  };
}

/**
 * @param {{home:string, registry:any, now?:()=>number, writeClaims?:Function|null, createStore?:Function|null, limit?:number, env?:any}} deps
 */
export function createMemoryAuto({ home, registry, now = () => Date.now(), writeClaims = null, createStore = null, limit = 12, env = process.env } = {}) {
  const selectionOf = () => {
    try {
      return readSelection(home, registry) ?? null;
    } catch {
      return null;
    }
  };

  /**
   * v1.9.7：extraction 一次最多产 `limit` 条（UCE 从最新往旧装，装满就停）。如果一局里合规的句子
   * 比 limit 多，一次 runExtractionCore 只拿得到最新的 limit 条；而成功后 lastSeq 又会推到 maxSeq
   * → 更早的那些句子永远看不到。这里按 seq 由新到旧分批往前扫：
   *   第 1 批 = 全部新事件 → 打满 limit 就取本批最旧的产出 seq 作下一批的上界（只喂比它更早的事件），
   *   直到某批返回 < limit 条（说明扫到最旧了）或没有更早的事件。
   * 批边界那条消息里没装下的句子会随本批一起被越过（宁可少抽；不为了它引回「重复产同一条」的死循环）。
   * 跨批按产出文本（UCE 的 text = quote）去重（UCE 调用内部的 `seen` 只在一批里有效；同一句话在不同 seq 重复出现时只留先碰到的那条）。
   * 返回与 runExtractionCore 同形的聚合结果（claims 是各批并集）。
   */
  async function extractAll({ events, episode, scopeKey, limit, providerId }) {
    const claims = [];
    const errors = [];
    const seenText = new Set(); // 跨批去重（同一次 UCE 调用内部的 `seen` 只在那一批里有效）
    let upperSeq = Infinity;
    for (let round = 0; round < 1000; round += 1) {
      const batch = upperSeq === Infinity ? events : events.filter((e) => e.seq < upperSeq);
      if (batch.length === 0) break;
      const core = await runExtractionCore({ home, events: batch, episode, scopeKey, limit, providerId, registry, now: now() });
      if (core.error || core.ok !== true) {
        return {
          ...core,
          ok: false,
          claims,
          accepted: 0,
          errors: [...errors, ...(core.errors ?? [])],
        };
      }
      for (const c of core.claims) {
        const key = String(c?.text ?? c?.support?.[0]?.quote ?? "");
        if (key !== "" && seenText.has(key)) continue;
        if (key !== "") seenText.add(key);
        claims.push(c);
      }
      errors.push(...(core.errors ?? []));
      if (core.claims.length === 0 || core.claims.length < limit) break;
      const seqs = core.claims.map((c) => c?.support?.[0]?.seq).filter((n) => Number.isInteger(n));
      const oldest = seqs.length > 0 ? Math.min(...seqs) : null;
      if (oldest === null || oldest <= 0 || oldest >= upperSeq) break;
      upperSeq = oldest;
    }
    return { ok: true, provider: providerId, episode, scopeKey, limit, claims, accepted: claims.length, errors };
  }

  async function runOnce({ session, sid, providerId, reason }) {
    const started = now();
    const state0 = loadMemoryAutoState(home, sid);
    const events = eventsOf(session);
    const lastSeq = Number.isInteger(state0.lastSeq) ? state0.lastSeq : -1;
    const maxSeq = events.reduce((m, e) => (Number.isInteger(e?.seq) ? Math.max(m, e.seq) : m), lastSeq);
    const newEvents = events.filter((e) => Number.isInteger(e?.seq) && e.seq > lastSeq);

    if (newEvents.length === 0) {
      // 没有新事件：也算一次成功的「记忆检查」→ 清零计数、游标不倒退（否则会在每个收尾反复触发）
      const res = { ok: true, provider: providerId, sessionId: sid, episode: episodeIdForSession(sid), claims: 0, accepted: 0, written: 0, errors: [], reason, auto: true, elapsedMs: now() - started, at: now() };
      saveMemoryAutoState(home, sid, { ...applyMemoryRunOutcome(state0, { ok: true, at: now(), lastSeq: maxSeq }), lastResult: resultSummary(res) });
      writeLastExtraction(home, res);
      return res;
    }

    // 与 recall-inject 同口径：header.cwd 优先，退到 session.cwd（v1.9.7 对齐；旧代码只读 header.cwd）
    const scopeKey = workspaceScopeKey(session?.header?.cwd ?? session?.cwd);
    if (!scopeKey) {
      const res = { ok: false, provider: providerId, sessionId: sid, episode: episodeIdForSession(sid), scopeKey: null, claims: 0, accepted: 0, written: 0, errors: [], error: "缺少 workspace scope（session.header.cwd / session.cwd 为空）", reason, auto: true, elapsedMs: now() - started, at: now() };
      saveMemoryAutoState(home, sid, { ...state0, lastResult: resultSummary(res) });
      writeLastExtraction(home, res);
      return res; // 失败不推进游标/计数
    }

    const episode = episodeIdForSession(sid);
    const core = await extractAll({ events: newEvents, episode, scopeKey, limit, providerId });

    let writeRes = null;
    if (core.ok && core.claims.length > 0) {
      if (typeof writeClaims === "function") {
        writeRes = await writeClaims({ storeRoot: memoryStoreRoot(home), claims: core.claims, at: now() });
      } else {
        writeRes = await writeClaimsToStore({ storeRoot: memoryStoreRoot(home), claims: core.claims, at: now(), createStore, env });
      }
    }
    const writeOk = !writeRes || writeRes.ok !== false;
    const okAll = core.ok === true && writeOk;
    const res = {
      ok: okAll,
      provider: providerId,
      sessionId: sid,
      episode,
      scopeKey,
      limit,
      claims: core.claims.length,
      accepted: core.ok ? core.accepted : 0,
      written: writeRes ? Number(writeRes.written ?? 0) : 0,
      errors: core.errors ?? [],
      ...(core.error ? { error: core.error } : {}),
      ...(writeRes && writeRes.error ? { error: writeRes.error } : {}),
      ...(writeRes && writeRes.available === false ? { storeAvailable: false } : {}),
      reason,
      auto: true,
      elapsedMs: now() - started,
      at: now(),
    };

    const nextState = okAll ? applyMemoryRunOutcome(state0, { ok: true, at: now(), lastSeq: maxSeq }) : state0;
    // A3：成功/失败都记本会话最近一次结果（失败时计数/游标不动，只多一个诊断字段）
    saveMemoryAutoState(home, sid, { ...nextState, lastResult: resultSummary(res) });
    writeLastExtraction(home, res);
    return res;
  }

  /** agent/pre-step 的一个独立监听器：enter 时给步数 +1（必须原样返回 decision）。 */
  const onPreStep = async (payload, next) => {
    const decision = await next();
    try {
      if (decision?.kind === "enter") {
        const policy = readMemoryPolicy(home);
        if (policy.enabled === true) {
          const { sid } = sessionOf(payload);
          if (sid) saveMemoryAutoState(home, sid, tickMemoryCounter(loadMemoryAutoState(home, sid), "steps"));
        }
      }
    } catch {
      /* never break the step */
    }
    return decision;
  };

  const onTurnStopping = async (payload) => {
    try {
      const { session, sid } = sessionOf(payload);
      if (!session || !sid) return;
      let state = loadMemoryAutoState(home, sid);
      const policy = readMemoryPolicy(home);
      if (policy.enabled !== true) return;
      state = tickMemoryCounter(state, "turns");
      const sel = selectionOf();
      const providerId = sel?.extraction ?? null;
      if (!providerId) {
        saveMemoryAutoState(home, sid, { ...state, lastDecision: { at: now(), reason: "no-extraction-provider" } });
        return;
      }
      const due = memoryDue(state.sinceLast, { policy, now: now(), lastRunAt: state.lastRunAt });
      if (!due.due) {
        saveMemoryAutoState(home, sid, { ...state, lastDecision: { at: now(), reason: "not-due", sinceLast: state.sinceLast } });
        return;
      }
      saveMemoryAutoState(home, sid, { ...state, lastDecision: { at: now(), reason: "due", reasons: due.reasons } });
      await runOnce({ session, sid, providerId, reason: due.reasons });
    } catch {
      /* never break turn stopping */
    }
  };

  /** 自动压缩成功 → 压缩计数 +1（由 auto-hook 的 onCompressed 调）。 */
  const onCompression = (sessionId) => {
    try {
      const sid = String(sessionId ?? "");
      if (!sid) return;
      const policy = readMemoryPolicy(home);
      if (policy.enabled !== true) return;
      saveMemoryAutoState(home, sid, tickMemoryCounter(loadMemoryAutoState(home, sid), "compressions"));
    } catch {
      /* ignore */
    }
  };

  /** 会话结束（agent/disposed）：onSessionEnd → 无论是否到阈值都做一次增量提取（有新事件才真做事）。 */
  const onSessionEnd = async (payload) => {
    try {
      const { session, sid } = sessionOf(payload);
      if (!session || !sid) return;
      const policy = readMemoryPolicy(home);
      if (policy.enabled !== true || policy.onSessionEnd !== true) return;
      const sel = selectionOf();
      const providerId = sel?.extraction ?? null;
      if (!providerId) return;
      await runOnce({ session, sid, providerId, reason: ["session-end"] });
    } catch {
      /* ignore */
    }
  };

  /** agent 调用的工具：立即做一次增量提取（不看阈值）。 */
  const tool = {
    name: "memory_extract_now",
    description: "立即对当前会话做一次增量记忆提取并写入记忆库（默认提取器 user-constraint-extractive）。返回 {ok, claims, accepted, written}。",
    parameters: { type: "object", properties: {}, required: [], additionalProperties: false },
    output: {
      schema: { type: "object" },
      render(_args, value) {
        return [{ type: "text", text: JSON.stringify(value) }];
      },
    },
    isConcurrencySafe: () => false,
    execute: async (_args, exec) => {
      try {
        const { session, sid } = sessionOf({ agent: exec?.agent });
        if (!session || !sid) return { ok: false, error: "没有当前会话" };
        const policy = readMemoryPolicy(home);
        if (policy.enabled !== true || policy.onAgentCall !== true) return { ok: false, error: "memoryAuto.onAgentCall 未开启" };
        const sel = selectionOf();
        const providerId = sel?.extraction ?? null;
        if (!providerId) return { ok: false, error: "没有选中 extraction provider" };
        return await runOnce({ session, sid, providerId, reason: ["agent-call"] });
      } catch (error) {
        return { ok: false, error: String(error?.message ?? error) };
      }
    },
  };

  return { onPreStep, onTurnStopping, onCompression, onSessionEnd, tool, runOnce };
}

export default { createMemoryAuto, readMemoryPolicy, loadMemoryAutoState, saveMemoryAutoState, memoryAutoDir, memoryAutoStatePath };
