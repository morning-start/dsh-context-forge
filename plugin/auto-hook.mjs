/**
 * plugin/auto-hook.mjs —— D-101/D-102 的**真实宿主适配器**：挂在 `agent/pre-step` 上的一步自动压缩。
 *
 * 已核对的宿主契约（运行时 cordis_inspect）：
 *   · 事件 `agent/pre-step` 是 waterfall：
 *       (payload: { agent, messages, turn, step, signal, modelSelection }, next: () => Promise<PreStepDecision>) => Promise<PreStepDecision>
 *       PreStepDecision = { kind:'reject' } | { kind:'enter', messages: UserMessage[], startsRequestSeries?: true }
 *   · `payload.agent.session`（运行时对象）→ `session.id`、`session.snapshotEvents()`（SessionEvent[]，与 session-log 的 eventText 兼容：
 *       user/message 的 data 就是 message（有 content）；tool/result 的 data.message 是 ToolResultMessage）。
 *   · `ctx.tokenMeter.contextPressure(session)` → { pressureTokens?, contextWindow? }（"latest logged provider prompt size and route capacity"；
 *       没记录过就是 undefined → 我们返回 null，按 usage-unknown 不压）。
 *
 * 每一步（与 docs/design/05 §5 对齐）：
 *   next() → 只处理 kind==='enter' → 读 usage（真实值，缺→不压）→ tickStep/observeUsage → 读选择与自动策略 →
 *   shouldAutoCompress → 跑所选压缩算法 → validateDigest/verifyDigest → selectReplaceRange → 净省判定 →
 *   renderDigestMessage → messages = H + digest + T → 记账（sidecar）→ 返回新 decision。
 * 任何异常 → 原样返回 next() 的 decision（自动压缩永远不许弄坏会话）。
 */
import fs from "node:fs";
import path from "node:path";

import { DEFAULT_AUTO_POLICY, validateAutoPolicy, shouldAutoCompress, recordAutoRun } from "../contract/auto.mjs";
import { selectReplaceRange, middleTokens, digestBudgetTokens, netSaving, applyReplacement } from "../contract/auto-range.mjs";
import { renderDigestMessage, renderDigestText, hasDigestMessage } from "../contract/digest-message.mjs";
import { validateDigest, verifyDigest } from "../contract/validate.mjs";
import { effectiveSelection } from "../contract/catalog.mjs";
import { estimateTokens } from "../contract/tokens.mjs";
import {
  initialState, loadAutoState, saveAutoState, tickStep, observeUsage, applyRunOutcome, safeSessionId,
} from "./auto-state.mjs";

/** 配置文件里的自动策略；没写/不合法 → 默认（关闭）。 @param {string} home */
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
 * @param {{home:string, registry:any, ctx?:any, readUsage?:(payload:any)=>any, now?:()=>number, verify?:(digest:any, events:any[])=>any}} deps
 * @returns {(payload:any, next:()=>Promise<any>)=>Promise<any>}
 */
export function createAutoPreStep({ home, registry, ctx = null, readUsage, now = () => Date.now() } = {}) {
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

      // 6) 跑算法 + 两道校验
      const graph = readGraph(home, sessionId);
      const episode = `ep-${String(sessionId).replace(/^session-/, "").slice(0, 8)}`;
      const digest = algorithm.run({
        events,
        graph,
        episode,
        budgetTokens: digestBudgetTokens(usage.windowTokens),
        now: now(),
      });
      if (!digest || !validateDigest(digest).ok || !verifyDigest(digest, { events }).ok) {
        state = applyRunOutcome(state, { benefit: false, promptTokens: usage.promptTokens, now: now(), outcome: { benefit: false, reason: "digest-invalid" } });
        persist(home, sessionId, state);
        return decision;
      }

      // 7) 区间 + 幂等
      const range = selectReplaceRange(decision.messages, { keepRecentTurns: policy.keepRecentTurns });
      if (!range.ok) {
        persist(home, sessionId, state);
        return decision;
      }
      const digestMessage = renderDigestMessage(digest);
      if (hasDigestMessage(decision.messages, digestMessage.source.digestHash)) {
        persist(home, sessionId, state);
        return decision;
      }

      // 8) 净省判定（不净省 → 原样返回）
      const removedTokens = middleTokens(range.middle);
      const digestTokens = estimateTokens(renderDigestText(digest));
      const saved = netSaving({ removedTokens, digestTokens, windowTokens: usage.windowTokens });
      if (!saved.ok) {
        state = applyRunOutcome(state, { benefit: false, promptTokens: usage.promptTokens, now: now(), outcome: { benefit: false, reason: "not-enough-net-saving", droppedTokens: saved.droppedTokens } });
        persist(home, sessionId, state);
        return decision;
      }

      // 9) 记账 + 返回替换后的 decision
      // 记 "可压区" = 本次 promptTokens（宿主真实值）：单次最多丢上下文的 maxDropRatio、至少保留 minRetainRatio。
      // （若拿上一步的 removedTokens 当分母，替换整段中段时比例恒 ≈100%，会必然撞 maxDropRatio。）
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
        outcome: { benefit: outcome.benefit, droppedTokens: saved.droppedTokens, removedTokens, digestTokens, reasons: outcome.reasons },
      });
      persist(home, sessionId, state);
      return { ...decision, messages: applyReplacement(range, digestMessage) };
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