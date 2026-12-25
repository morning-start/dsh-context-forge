/**
 * engine/compress.mjs —— 一次压缩尝试的宿主机无关编排（SDK 独立半）。
 *
 * 流程（与宿主 `agent/pre-step` 自动通道 / 手动「立即压缩」同一套）：
 *   选区间（planReplacement）→ 只取将被替换的中段事件 → 跑算法（带超时/abort）→
 *   covers / validateDigest / verifyDigest → 空摘要不换 → 同 hash 幂等 → 净省判定 →
 *   应用替换（applyReplacement）→ 返回结果。
 *
 * 宿主只注入「怎么读」与「怎么写」：
 *   · planReplacement(session, {keepRecentTurns}) → 宿主会话 surface 的替换计划
 *       （默认是内置的 surface 规划器，适用于 session.surface.nodes / eventAt / deriveEventMessage 形状）
 *   · applyReplacement(session, digestMessage, { surfaceOp, sourceEventSeqs })
 *       （默认调用 session.append("user/message", digestMessage, opts)）
 *   · graph / settings 由调用方读好传进来；本模块不读文件、不碰 DSH、不读配置。
 *
 * 超时：算法 run 超过 timeoutMs 就 abort（signal 传给 run 合作式）并返回 `{ok:false, reason:"timeout"}`；
 * 同步算法无法被真正中断，返回后若已超时仍按超时处理（不替换）。异常 → `reason:"algorithm-error"`。
 */
import { performance } from "node:perf_hooks";
import { middleTokens, digestBudgetTokens, netSaving } from "../contract/auto-range.mjs";
import { renderDigestMessage, renderDigestText, hasDigestMessage } from "../contract/digest-message.mjs";
import { validateDigest, verifyDigest } from "../contract/validate.mjs";
import { estimateTokens } from "../contract/tokens.mjs";
import { planSurfaceReplacement } from "./surface-range.mjs";

export const COMPRESS_TIMEOUT_CODE = "context-forge/timeout";

/** 会话 id → episode id：去掉 `session-` 前缀、取字母数字前 8 位小写；空 → `ep-unknown`。 */
export function episodeIdForSession(sessionId) {
  const raw = typeof sessionId === "string" ? sessionId : String(sessionId ?? "");
  const bare = raw.startsWith("session-") ? raw.slice("session-".length) : raw;
  const short = bare.replace(/[^0-9a-zA-Z]/g, "").slice(0, 8).toLowerCase();
  return `ep-${short === "" ? "unknown" : short}`;
}

/**
 * 以 timeoutMs 为上限 await 算法 run。超时会 abort signal 并 throw（code=COMPRESS_TIMEOUT_CODE）。
 * @template T
 * @param {(input:any)=>T|Promise<T>} run
 * @param {any} input
 * @param {number} timeoutMs
 * @returns {Promise<{value:T, elapsedMs:number}>}
 */
export async function runWithTimeout(run, input, timeoutMs) {
  const ms = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Number(timeoutMs) : 0;
  const startedAt = performance.now();
  const controller = new AbortController();
  const at = () => Math.max(0, Math.round(performance.now() - startedAt));
  const call = () => Promise.resolve().then(() => run({ ...input, signal: controller.signal }));
  if (!ms) {
    try {
      const value = await call();
      return { value, elapsedMs: at() };
    } catch (error) {
      if (error && typeof error === "object") error.elapsedMs = at();
      throw error;
    }
  }
  let timer = null;
  try {
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        try { controller.abort(); } catch { /* ignore */ }
        reject(Object.assign(new Error(`压缩算法超时（> ${ms}ms）`), { code: COMPRESS_TIMEOUT_CODE }));
      }, ms);
      if (typeof timer.unref === "function") timer.unref();
    });
    const value = await Promise.race([call(), timeout]);
    if (at() > ms) {
      try { controller.abort(); } catch { /* ignore */ }
      throw Object.assign(new Error(`压缩算法超时（> ${ms}ms）`), { code: COMPRESS_TIMEOUT_CODE });
    }
    return { value, elapsedMs: at() };
  } catch (error) {
    if (error && typeof error === "object") error.elapsedMs = at();
    throw error;
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

function defaultApplyReplacement(session, message, opts) {
  if (typeof session?.append !== "function") throw new Error("session.apply 不可用");
  session.append("user/message", message, opts);
}

/**
 * 对当前会话做一次压缩尝试（不读策略、不改计数；只做算法 + 校验 + 替换）。
 *
 * @param {{session:any, sessionId:string, algorithm:any, events:any[], windowTokens:number,
 *          keepRecentTurns?:number, now?:()=>number, timeoutMs?:number, manual?:boolean,
 *          settings?:object, graph?:any, model?:any, planReplacement?:Function, applyReplacement?:Function}} input
 * @returns {Promise<{ok:true, digest:any, digestMessage:any, plan:any, removedTokens:number, digestTokens:number,
 *                    droppedTokens:number, elapsedMs:number, mode:string}
 *          | {ok:false, reason:string, planReason?:string|null, error?:string, elapsedMs?:number|null,
 *             droppedTokens?:number, removedTokens?:number, digestTokens?:number}>}
 */
export async function attemptCompression({
  session,
  sessionId,
  algorithm,
  events,
  windowTokens,
  keepRecentTurns = 2,
  now = () => Date.now(),
  timeoutMs = 80,
  manual = false,
  settings = {},
  graph = null,
  model = null,
  planReplacement = planSurfaceReplacement,
  applyReplacement = defaultApplyReplacement,
} = {}) {
  if (!algorithm || typeof algorithm.run !== "function") return { ok: false, reason: "algorithm-invalid" };
  if (!Array.isArray(events) || events.length === 0) return { ok: false, reason: "no-events" };
  if (typeof planReplacement !== "function") return { ok: false, reason: "plan-unavailable", planReason: "no-planner" };

  let plan;
  try {
    plan = planReplacement(session, { keepRecentTurns });
  } catch {
    plan = { ok: false, reason: "surface-read-failed" };
  }
  if (!plan || !plan.ok) return { ok: false, reason: "plan-unavailable", planReason: plan?.reason ?? null };

  // 只喂**将被替换的中段事件**（scope = plan.shadowedSeqs）：digest 要代表要被压掉的内容。
  const scope = new Set(plan.shadowedSeqs ?? []);
  const scopedEvents = events.filter((e) => Number.isInteger(e?.seq) && scope.has(e.seq));
  if (scopedEvents.length === 0) return { ok: false, reason: "no-scoped-events" };

  const episode = episodeIdForSession(sessionId);
  const budgetTokens = digestBudgetTokens(windowTokens);

  let timed;
  try {
    timed = await runWithTimeout(
      algorithm.run,
      { events: scopedEvents, graph, model, episode, budgetTokens, settings: settings ?? {}, now: now(), manual },
      timeoutMs,
    );
  } catch (error) {
    return {
      ok: false,
      reason: error?.code === COMPRESS_TIMEOUT_CODE ? "timeout" : "algorithm-error",
      error: String(error?.message ?? error).slice(0, 300),
      elapsedMs: Number.isFinite(error?.elapsedMs) ? error.elapsedMs : null,
    };
  }
  const elapsedMs = timed.elapsedMs;
  const digest = timed.value;
  if (!digest || typeof digest !== "object") return { ok: false, reason: "digest-invalid", elapsedMs };

  // covers：算法声明了就必须恰好等于这次要替换的「事件 seq 跨度」；没声明由宿主补上。
  // seq 跨度按 shadowedSeqs 的 min/max 取（surface 顺序不一定等于 seq 数值顺序）。
  const shadowedSeqs = (plan.shadowedSeqs ?? []).filter((seq) => Number.isInteger(seq));
  const span = shadowedSeqs.length > 0
    ? { startSeq: Math.min(...shadowedSeqs), endSeq: Math.max(...shadowedSeqs) }
    : { startSeq: plan.startSeq, endSeq: plan.endSeq };
  const covers = digest.covers === undefined ? span : digest.covers;
  const coversOk = Boolean(covers) && Number.isInteger(covers.startSeq) && Number.isInteger(covers.endSeq)
    && covers.startSeq === span.startSeq && covers.endSeq === span.endSeq
    && (plan.shadowedSeqs ?? []).every((seq) => seq >= covers.startSeq && seq <= covers.endSeq);
  const digestWithCovers = coversOk && digest.covers === undefined ? { ...digest, covers } : digest;
  if (!coversOk) return { ok: false, reason: "covers-mismatch", elapsedMs };
  if (!validateDigest(digestWithCovers).ok || !verifyDigest(digestWithCovers, { events: scopedEvents }).ok) {
    return { ok: false, reason: "digest-invalid", elapsedMs };
  }
  if (!Array.isArray(digestWithCovers.items) || digestWithCovers.items.length === 0) {
    return { ok: false, reason: "digest-empty", elapsedMs };
  }
  const digestMessage = renderDigestMessage(digestWithCovers);
  if (hasDigestMessage(plan.messages, digestMessage.source.digestHash)) {
    return { ok: false, reason: "duplicate-digest", elapsedMs };
  }

  const removedTokens = middleTokens(plan.middle);
  const digestTokens = estimateTokens(renderDigestText(digestWithCovers));
  const saved = netSaving({ removedTokens, digestTokens, windowTokens });
  if (!saved.ok) {
    return { ok: false, reason: "not-enough-net-saving", droppedTokens: saved.droppedTokens, removedTokens, digestTokens, elapsedMs };
  }
  try {
    await applyReplacement(session, digestMessage, {
      surfaceOp: { op: "replace", startSeq: plan.startSeq, endSeq: plan.endSeq },
      sourceEventSeqs: [...plan.shadowedSeqs],
    });
  } catch {
    return { ok: false, reason: "apply-failed", elapsedMs };
  }

  return {
    ok: true,
    digest: digestWithCovers,
    digestMessage,
    plan,
    removedTokens,
    digestTokens,
    droppedTokens: saved.droppedTokens,
    elapsedMs,
    mode: digestWithCovers.mode === "generative" ? "generative" : "extractive",
  };
}

export default { attemptCompression, runWithTimeout, episodeIdForSession, COMPRESS_TIMEOUT_CODE };
