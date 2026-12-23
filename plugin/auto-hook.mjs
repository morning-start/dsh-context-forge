/**
 * plugin/auto-hook.mjs —— D-101/D-102 的**真实宿主适配器**：挂在 `agent/pre-step` 上的一步自动压缩。
 *
 * 已核对的宿主契约（DSH 0.3.0-rc.4，`dsh-agent-loop/src/agent.ts` preStep()/step()/buildRequest() +
 * `dsh-session-store/src/surface.ts` 的折叠 + `dsh-compaction-basic/src/region.ts` 的用法）：
 *   · `agent/pre-step` 是 waterfall：
 *       (payload: { agent, messages, turn, step, signal, modelSelection }, next) => Promise<PreStepDecision>
 *       PreStepDecision = { kind:'reject' } | { kind:'enter', messages: UserMessage[], startsRequestSeries?: true }
 *     ⚠ `decision.messages` **只是本步新认领的消息**（next() 的默认实现：claimed + runtime-context），不是完整历史。
 *       宿主在 step() 里把它们逐条 append 成 `user/message`（surfaceOp:'append'）—— 返回改过的 decision.messages
 *       只会"多追加几条 user 消息"，压缩不了任何旧历史（2026-12-23 沙盒实测 + 读源码后改正）。
 *   · 真正替换历史：`session.append('user/message', digestMessage, { surfaceOp: { op:'replace', startSeq, endSeq },
 *     sourceEventSeqs: [...shadowedSeqs] })`。surface 折叠把它**原位**放进被遮区间（H + digest + T），旧节点从
 *     模型可见历史消失；日志只增不减。约束：区间连续、都在当前 surface 上、不覆盖 node 0 的 system、
 *     sourceEventSeqs 必须覆盖每个被遮节点、不拆 tool-call/tool-result 配对。
 *   · `payload.agent.session` → `session.id`、`session.surface.nodes`、`session.eventAt(seq)`、
 *     `session.deriveEventMessage(event)`、`session.snapshotEvents()`、`session.deriveMessages()`。
 *   · `ctx.tokenMeter.contextPressure(session)` → `{ pressureTokens?, contextWindow? }`：
 *       pressureTokens = 上一个请求的 input+cacheRead+cacheWrite（"latest logged provider prompt size"）；
 *       contextWindow 来自最新的 `request/context`。没记录过就是 undefined → 我们不估、不压。
 *     注意它是"上一个请求"的数：刚压完、请求还没发出去之前，pressureTokens 还是旧的（会偏大）。
 *
 * 每一步（与 docs/design/05 §5 对齐）：
 *   next() → 只处理 kind==='enter' → 读 usage（真实值，缺→不压）→ tickStep/observeUsage → 读选择与自动策略 →
 *   shouldAutoCompress → 跑所选压缩算法 → validateDigest/verifyDigest → planSurfaceReplacement（surface 上选区间、
 *   工具配对平衡）→ 净省判定 → renderDigestMessage → session.append(replace) 原位替换 → 记账（sidecar）→
 *   原样返回 decision（本步新消息照常被宿主追加）。
 * v1.6（每段只摘一次）：`planSurfaceReplacement` 把头部之后的 digest 当已折叠边界 → 只压新增部分；
 *   digest 带 `covers:{startSeq,endSeq}`（= 本次替换区间）：算法给了就要等于 plan 的边界，没给由宿主补上。
 * v1.6-c：`algorithm.run` 的结果被 await（generative 的 run 允许 async）；verifyDigest 按 digest.mode 分轨。
 * 任何异常 → 原样返回 next() 的 decision（自动压缩永远不许弄坏会话）。
 */
import fs from "node:fs";
import path from "node:path";

import { DEFAULT_AUTO_POLICY, validateAutoPolicy, shouldAutoCompress, recordAutoRun } from "../contract/auto.mjs";
import { middleTokens, digestBudgetTokens, netSaving } from "../contract/auto-range.mjs";
import { planSurfaceReplacement } from "./surface-range.mjs";
import { renderDigestMessage, renderDigestText, hasDigestMessage } from "../contract/digest-message.mjs";
import { validateDigest, verifyDigest } from "../contract/validate.mjs";
import { effectiveSelection } from "../contract/catalog.mjs";
import { estimateTokens } from "../contract/tokens.mjs";
import {
  initialState, loadAutoState, saveAutoState, tickStep, observeUsage, applyRunOutcome, safeSessionId,
} from "./auto-state.mjs";

/** 配置文件里的自动策略；没写/不合法 → 默认（开启，即 DEFAULT_AUTO_POLICY）。 @param {string} home */
export function readAutoPolicy(home) {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(home, "compress-memory-container.json"), "utf8"));
    if (cfg && cfg.autoPolicy && validateAutoPolicy(cfg.autoPolicy).ok) return cfg.autoPolicy;
  } catch {
    /* 没文件 / 坏 JSON → 默认 */
  }
  return DEFAULT_AUTO_POLICY;
}

/** 选择：复用设置页保存的；非法→默认。 @param {string} home @param {any} registry */
export function readSelection(home, registry) {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(home, "compress-memory-container.json"), "utf8"));
    return effectiveSelection(registry, cfg?.selection ?? null).selection;
  } catch {
    return effectiveSelection(registry, null).selection;
  }
}

/** 读该会话的棋谱（compact 写的 sidecar）；没有就是 null（算法自己决定能不能工作）。 */
function readGraph(home, sessionId) {
  try {
    const file = path.join(home, "chess-context", "sessions", safeSessionId(sessionId), "graph.json");
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/** 从宿主 tokenMeter 读真实 usage；没有就 null。 */
function readUsageFromHost(ctx, payload) {
  try {
    const meter = (typeof ctx?.get === "function" ? ctx.get("tokenMeter") : undefined) ?? ctx?.tokenMeter;
    const session = payload?.agent?.session;
    if (!meter || typeof meter.contextPressure !== "function" || !session) return null;
    const p = meter.contextPressure(session) ?? {};
    const promptTokens = Number(p.pressureTokens);
    const windowTokens = Number(p.contextWindow);
    if (!Number.isFinite(promptTokens) || promptTokens <= 0 || !Number.isFinite(windowTokens) || windowTokens <= 0) return null;
    return { promptTokens, windowTokens };
  } catch {
    return null;
  }
}

/**
 * @param {{home:string, registry:any, ctx?:any, readUsage?:(payload:any)=>any, now?:()=>number, onCompressed?:(sessionId:string)=>any}} deps
 * @returns {(payload:any, next:()=>Promise<any>)=>Promise<any>}
 */
export function createAutoPreStep({ home, registry, ctx = null, readUsage, now = () => Date.now(), onCompressed = null } = {}) {
  const usageReader = typeof readUsage === "function" ? readUsage : (payload) => readUsageFromHost(ctx, payload);

  return async function autoPreStep(payload, next) {
    const decision = await next();
    try {
      if (!decision || decision.kind !== "enter" || !Array.isArray(decision.messages)) return decision;

      const session = payload?.agent?.session;
      const sessionId = String(payload?.agent?.id ?? session?.id ?? "");
      if (!sessionId) return decision;

      // 1) 真实 usage —— 读不到就不压（不估）
      const usage = usageReader(payload);
      if (!usage || !Number.isFinite(usage.promptTokens) || !Number.isFinite(usage.windowTokens) || usage.windowTokens <= 0) return decision;

      // 2) 状态：tick + 观察增长
      let state = tickStep(loadAutoState(home, sessionId));
      state = observeUsage(state, usage.promptTokens, usage.windowTokens);

      // 3) 策略与算法
      const policy = readAutoPolicy(home);
      if (policy.enabled !== true) return decision; // 关着：连步数都不用记
      const selection = readSelection(home, registry);
      let algorithm;
      try {
        algorithm = registry.select("compression", selection.compression);
      } catch {
        return decision;
      }

      // 4) 判定
      const d = shouldAutoCompress(policy, {
        usageRatio: usage.promptTokens / usage.windowTokens,
        windowTokens: usage.windowTokens,
        autoRuns: state.autoRuns,
        stepsSinceLast: state.stepsSinceLast,
        tokensGrownSinceLast: state.tokensGrownSinceLast,
        consecutiveNoBenefit: state.consecutiveNoBenefit,
        algorithmUsesModel: algorithm.usesModel,
        algorithmAutoTrigger: algorithm.autoTrigger ?? null,
      });
      if (!d.run) {
        persist(home, sessionId, state);
        return decision;
      }

      // 5) 事件（宿主 session 的已落盘事件；拿不到就不压）
      let events = null;
      try {
        if (typeof session?.snapshotEvents === "function") events = session.snapshotEvents();
      } catch {
        events = null;
      }
      if (!Array.isArray(events) || events.length === 0) {
        persist(home, sessionId, state);
        return decision;
      }

      // 6) 在 session surface 上选可替换区间（实机：decision.messages 只是本步新消息，不能用来选）
      const plan = planSurfaceReplacement(session, { keepRecentTurns: policy.keepRecentTurns });
      if (!plan.ok) {
        persist(home, sessionId, state);
        return decision;
      }

      // 7) 跑算法 + 两道校验。只喂**将被替换的中段事件**（scope = plan.shadowedSeqs）：
      //    digest 要代表要被压掉的内容。2026-12-23 实机首次触发时传的是全量 events → FFE 的"最近两条真人 user"
      //    恰好是还留在 tail 里的 seq36/45 → digest 变成复读机；改成中段 scope 后才真在压中段。
      const scope = new Set(plan.shadowedSeqs);
      const scopedEvents = events.filter((e) => Number.isInteger(e?.seq) && scope.has(e.seq));
      if (scopedEvents.length === 0) {
        persist(home, sessionId, state);
        return decision;
      }
      const graph = readGraph(home, sessionId);
      const episode = `ep-${String(sessionId).replace(/^session-/, "").slice(0, 8)}`;
      // v1.6-c：generative 的 run 可以返回 Promise → await 一次（extractive 的同步返回值 await 也无害）
      const digest = await algorithm.run({
        events: scopedEvents,
        graph,
        episode,
        budgetTokens: digestBudgetTokens(usage.windowTokens),
        now: now(),
      });
      if (!digest || typeof digest !== "object") {
        state = applyRunOutcome(state, { benefit: false, promptTokens: usage.promptTokens, now: now(), outcome: { benefit: false, reason: "digest-invalid" } });
        persist(home, sessionId, state);
        return decision;
      }
      // v1.6 covers：算法声明了就必须恰好等于我们要替换的边界；没声明（旧提供方）由宿主补上。
      const covers = digest.covers === undefined ? { startSeq: plan.startSeq, endSeq: plan.endSeq } : digest.covers;
      const coversOk = covers && covers.startSeq === plan.startSeq && covers.endSeq === plan.endSeq
        && plan.shadowedSeqs.every((seq) => seq >= covers.startSeq && seq <= covers.endSeq);
      const digestWithCovers = coversOk && digest.covers === undefined ? { ...digest, covers } : digest;
      if (!coversOk || !validateDigest(digestWithCovers).ok || !verifyDigest(digestWithCovers, { events: scopedEvents }).ok) {
        state = applyRunOutcome(state, { benefit: false, promptTokens: usage.promptTokens, now: now(), outcome: { benefit: false, reason: coversOk ? "digest-invalid" : "covers-mismatch" } });
        persist(home, sessionId, state);
        return decision;
      }
      if (!Array.isArray(digestWithCovers.items) || digestWithCovers.items.length === 0) {
        // 中段里没有任何值得留下的东西（没有真人 user、没有 failure）→ 不换：只剩一个空头 digest 的"压缩"只会丢信息
        state = applyRunOutcome(state, { benefit: false, promptTokens: usage.promptTokens, now: now(), outcome: { benefit: false, reason: "digest-empty" } });
        persist(home, sessionId, state);
        return decision;
      }
      const digestMessage = renderDigestMessage(digestWithCovers);
      if (hasDigestMessage(plan.messages, digestMessage.source.digestHash)) {
        persist(home, sessionId, state);
        return decision;
      }

      // 8) 净省判定（不净省 → 不改 surface）
      const removedTokens = middleTokens(plan.middle);
      const digestTokens = estimateTokens(renderDigestText(digestWithCovers));
      const saved = netSaving({ removedTokens, digestTokens, windowTokens: usage.windowTokens });
      if (!saved.ok) {
        state = applyRunOutcome(state, { benefit: false, promptTokens: usage.promptTokens, now: now(), outcome: { benefit: false, reason: "not-enough-net-saving", droppedTokens: saved.droppedTokens } });
        persist(home, sessionId, state);
        return decision;
      }

      // 9) 原位替换：append 一条带 surfaceOp replace 的 user/message —— 宿主唯一认的替换方式
      //    （surface 折叠 nodes.splice(startIdx, endIdx-startIdx+1, newSeq) → H + digest + T；旧节点只从模型可见面消失，日志保留）
      if (typeof session.append !== "function") {
        persist(home, sessionId, state);
        return decision;
      }
      try {
        session.append("user/message", digestMessage, {
          surfaceOp: { op: "replace", startSeq: plan.startSeq, endSeq: plan.endSeq },
          sourceEventSeqs: [...plan.shadowedSeqs],
        });
      } catch {
        state = applyRunOutcome(state, { benefit: false, promptTokens: usage.promptTokens, now: now(), outcome: { benefit: false, reason: "apply-failed" } });
        persist(home, sessionId, state);
        return decision;
      }

      // 10) 记账：dropped 是按 estimate 口径的净省；benefit 还要求压后 ≤ targetRetention。
      //     decision 原样返回 —— 本步新认领的 user 消息由宿主照常 append。
      const outcome = recordAutoRun(policy, {
        droppedTokens: saved.droppedTokens,
        compressibleTokens: usage.promptTokens,
        elapsedMs: 0,
        previousNoBenefit: state.consecutiveNoBenefit,
        resultingUsageRatio: (usage.promptTokens - saved.droppedTokens) / usage.windowTokens,
      });
      state = applyRunOutcome(state, {
        benefit: outcome.benefit,
        promptTokens: usage.promptTokens,
        now: now(),
        digestHash: digestMessage.source.digestHash,
        outcome: { benefit: outcome.benefit, droppedTokens: saved.droppedTokens, removedTokens, digestTokens, reasons: outcome.reasons, replacedSeqs: plan.shadowedSeqs, covers: digestWithCovers.covers ?? null },
      });
      persist(home, sessionId, state);
      // v1.8：自动压缩成功 → 通知记忆自动触发器（压缩计数 +1；不影响压缩结果）
      try { if (typeof onCompressed === "function") onCompressed(sessionId); } catch { /* ignore */ }
      return decision;
    } catch {
      return decision;
    }
  };
}

function persist(home, sessionId, state) {
  try {
    saveAutoState(home, sessionId, state);
  } catch {
    /* 记账失败不影响本步 */
  }
}