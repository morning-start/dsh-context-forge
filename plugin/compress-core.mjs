/**
 * plugin/compress-core.mjs —— C1：一次压缩尝试的**共享实现**（自动通道 `agent/pre-step` 与手动工具共用）。
 *
 * 为什么抽出来：生成式 / 调模型压缩与「立即压一次」必须走与自动通道**同一套**校验与替换：
 *   planSurfaceReplacement → 取中段事件 → 跑算法（带超时）→ covers/validateDigest/verifyDigest →
 *   空摘要不换 → 幂等 → 净省判定 → session.append(replace) → 返回结果。
 * 只有**触发条件**不同：自动通道先过 shouldAutoCompress（水位/增长/冷却/模型开关）；手动触发不问阈值。
 *
 * 超时（C1）：算法 run 超过 `timeoutMs` 就 abort（AbortSignal 传给 run({..., signal})，合作式）并返回
 *   `{ok:false, reason:"timeout"}` —— 不改 surface。同步算法无法被真正中断（JS 单线程），超时只在它返回后生效；
 *   返回后若已超时仍按超时处理（不替换）。
 * 异常：run 抛错 → `{ok:false, reason:"algorithm-error", error}`（自动通道记一次无收益，不弄坏会话）。
 */
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";

import { middleTokens, digestBudgetTokens, netSaving } from "@morning-start/dsh-context-forge-sdk/contract/auto-range.mjs";
import { renderDigestMessage, renderDigestText, hasDigestMessage } from "@morning-start/dsh-context-forge-sdk/contract/digest-message.mjs";
import { validateDigest, verifyDigest } from "@morning-start/dsh-context-forge-sdk/contract/validate.mjs";
import { estimateTokens } from "@morning-start/dsh-context-forge-sdk/contract/tokens.mjs";
import { planSurfaceReplacement } from "./surface-range.mjs";
import { safeSessionId } from "./auto-state.mjs";
import { effectiveSettingsFor } from "./algorithm-settings.mjs";

export const COMPRESS_TIMEOUT_CODE = "context-forge/timeout";

/** 读该会话的棋谱（compact 写的 sidecar）；没有就是 null（算法自己决定能不能工作）。 */
export function readSessionGraph(home, sessionId) {
  try {
    const file = path.join(home, "chess-context", "sessions", safeSessionId(sessionId), "graph.json");
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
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
    // 同步算法无法被真正中断：若它阻塞到超过上限才返回，也按超时处理（不替换 surface）。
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

/**
 * 尝试对当前 surface 做一次压缩替换（不读策略、不改计数；只做算法 + 校验 + 替换）。
 *
 * @param {{home:string, session:any, sessionId:string, algorithm:any, events:any[], windowTokens:number,
 *          keepRecentTurns?:number, now?:()=>number, timeoutMs?:number, manual?:boolean}} input
 * @returns {Promise<{ok:true, digest:any, digestMessage:any, plan:any, removedTokens:number, digestTokens:number,
 *                    droppedTokens:number, elapsedMs:number, mode:string}
 *          | {ok:false, reason:string, planReason?:string|null, error?:string, elapsedMs?:number|null,
 *             droppedTokens?:number, removedTokens?:number, digestTokens?:number}>}
 */
export async function attemptCompression({
  home,
  session,
  sessionId,
  algorithm,
  events,
  windowTokens,
  keepRecentTurns = 2,
  now = () => Date.now(),
  timeoutMs = 80,
  manual = false,
} = {}) {
  if (!algorithm || typeof algorithm.run !== "function") return { ok: false, reason: "algorithm-invalid" };
  if (!Array.isArray(events) || events.length === 0) return { ok: false, reason: "no-events" };

  const plan = planSurfaceReplacement(session, { keepRecentTurns });
  if (!plan.ok) return { ok: false, reason: "plan-unavailable", planReason: plan.reason ?? null };

  // 只喂**将被替换的中段事件**（scope = plan.shadowedSeqs）：digest 要代表要被压掉的内容。
  const scope = new Set(plan.shadowedSeqs);
  const scopedEvents = events.filter((e) => Number.isInteger(e?.seq) && scope.has(e.seq));
  if (scopedEvents.length === 0) return { ok: false, reason: "no-scoped-events" };

  const graph = readSessionGraph(home, sessionId);
  const episode = `ep-${String(sessionId).replace(/^session-/, "").slice(0, 8)}`;
  const budgetTokens = digestBudgetTokens(windowTokens);
  // v1.10：这个压缩算法自己的可调参数（配置 algorithmSettings.compression[id]，schema 默认值兜底）。
  const settings = effectiveSettingsFor(home, "compression", algorithm);

  let timed;
  try {
    timed = await runWithTimeout(
      algorithm.run,
      { events: scopedEvents, graph, episode, budgetTokens, settings, now: now(), manual },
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

  // covers：算法声明了就必须恰好等于这次要替换的「事件 seq 跨度」；没声明（旧提供方）由宿主补上。
  // v1.9.6：surface 的节点顺序不一定等于 seq 的数值顺序 —— 早先某次 replace 落下的节点（seq 大）
  //   在 surface 上后面可能跟着更早 append 的节点（seq 小）。所以 seq 跨度要按 shadowedSeqs 的
  //   min/max 取，不能用 surface 首尾节点（plan.startSeq / plan.endSeq 是给 surfaceOp 的位置边界）。
  //   实测 13.6MB 长会话：plan.startSeq=11581（一个 replace 节点），shadowedSeqs 的 min=11573 →
  //   算法按输入事件取 min/max 得 covers 11573..13581，被判 covers-mismatch，白白记一次无收益。
  const shadowedSeqs = plan.shadowedSeqs.filter((seq) => Number.isInteger(seq));
  const span = shadowedSeqs.length > 0
    ? { startSeq: Math.min(...shadowedSeqs), endSeq: Math.max(...shadowedSeqs) }
    : { startSeq: plan.startSeq, endSeq: plan.endSeq };
  const covers = digest.covers === undefined ? span : digest.covers;
  const coversOk = Boolean(covers) && Number.isInteger(covers.startSeq) && Number.isInteger(covers.endSeq)
    && covers.startSeq === span.startSeq && covers.endSeq === span.endSeq
    && plan.shadowedSeqs.every((seq) => seq >= covers.startSeq && seq <= covers.endSeq);
  const digestWithCovers = coversOk && digest.covers === undefined ? { ...digest, covers } : digest;
  if (!coversOk) return { ok: false, reason: "covers-mismatch", elapsedMs };
  if (!validateDigest(digestWithCovers).ok || !verifyDigest(digestWithCovers, { events: scopedEvents }).ok) {
    return { ok: false, reason: "digest-invalid", elapsedMs };
  }
  if (!Array.isArray(digestWithCovers.items) || digestWithCovers.items.length === 0) {
    // 中段里没有任何值得留下的东西（没有真人 user、没有 failure）→ 不换：空头 digest 只会丢信息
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
  if (typeof session.append !== "function") return { ok: false, reason: "cannot-apply", elapsedMs };
  try {
    session.append("user/message", digestMessage, {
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

export default { attemptCompression, runWithTimeout, readSessionGraph, COMPRESS_TIMEOUT_CODE };
