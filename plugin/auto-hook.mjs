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
 *   shouldAutoCompress → 跑所选压缩算法（`plugin/compress-core.mjs`：同一实现也供手动工具用）→
 *   validateDigest/verifyDigest → planSurfaceReplacement → 净省判定 → renderDigestMessage →
 *   session.append(replace) 原位替换 → 记账（sidecar）→ 原样返回 decision（本步新消息照常被宿主追加）。
 * v1.6（每段只摘一次）：只压 digest 之后的新增部分；digest 带 `covers`（算法给了就要等于 plan 边界，没给宿主补上）。
 * v1.6-c：algorithm.run 的结果被 await（generative 的 run 允许 async）；verifyDigest 按 digest.mode 分轨。
 * v1.9.4（A3/C1）：
 *   · `lastDecision`（A3）：每次判定都写进每会话状态（`{at, reason, …}`）—— 没压也要有理由（除「策略显式关」
 *     「usage 不可得」「不是 enter」三种既有约定不写状态外）；`status` 诊断命令读它；
 *   · `timeoutMs` 真执行（C1）：超过策略里的 timeoutMs → abort + 返回具体原因，不改 surface；
 *   · 真实 `elapsedMs` 进 `recordAutoRun`（旧版硬编码 0）；
 *   · `compressNow(payload)`（C1）：手动「立即压缩一次」，**不过** 阈值/开关/模型闸门，仍走同一套校验与替换，
 *     结果写 `lastManualOutcome`。
 * 任何异常 → 原样返回 next() 的 decision（自动压缩永远不许弄坏会话）。
 */
import { DEFAULT_AUTO_POLICY, validateAutoPolicy, shouldAutoCompress, recordAutoRun } from "@morning-start/dsh-context-forge-sdk/contract/auto.mjs";
import { effectiveSelection } from "@morning-start/dsh-context-forge-sdk/contract/catalog.mjs";
import { attemptCompression } from "./compress-core.mjs";
import { initialState, loadAutoState, saveAutoState, tickStep, observeUsage, applyRunOutcome, safeSessionId } from "./auto-state.mjs";
import { readConfigObject } from "./paths.mjs";

/**
 * 配置文件里的自动策略；partial 与默认合并后校验；缺/坏 → 默认（开启）。
 * （v1.9.4 起 partial 也接受：`{autoPolicy:{enabled:false}}` 以前会被校验整份失败而回默认开启。）
 * @param {string} home
 */
export function readAutoPolicy(home) {
  const cfg = readConfigObject(home);
  const raw = cfg && cfg.autoPolicy && typeof cfg.autoPolicy === "object" && !Array.isArray(cfg.autoPolicy) ? cfg.autoPolicy : null;
  if (raw) {
    const merged = { ...DEFAULT_AUTO_POLICY, ...raw };
    if (validateAutoPolicy(merged).ok) return merged;
  }
  return DEFAULT_AUTO_POLICY;
}

/** 选择：复用设置页保存的；非法→默认。 @param {string} home @param {any} registry */
export function readSelection(home, registry) {
  const cfg = readConfigObject(home);
  return effectiveSelection(registry, cfg?.selection ?? null).selection;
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
 * @returns {((payload:any, next:()=>Promise<any>)=>Promise<any>) & {compressNow:(payload:any)=>Promise<any>}}
 */
export function createAutoPreStep({ home, registry, ctx = null, readUsage, now = () => Date.now(), onCompressed = null } = {}) {
  const usageReader = typeof readUsage === "function" ? readUsage : (payload) => readUsageFromHost(ctx, payload);
  /** 给每会话状态加的「最近一次判定」字段（A3）。 */
  const remember = (state, reason, extra = {}) => ({ ...state, lastDecision: { at: now(), reason, ...extra } });
  // 这些结果按既有约定「只记步数、不计一次压缩（autoRuns 不变）」：
  //   plan 选不出来 / 没东西可压 / 同 hash 已在 surface。
  const NO_OUTCOME_REASONS = new Set(["plan-unavailable", "no-scoped-events", "no-events", "duplicate-digest", "cannot-apply"]);

  async function autoPreStep(payload, next) {
    const decision = await next();
    try {
      if (!decision || decision.kind !== "enter" || !Array.isArray(decision.messages)) return decision;

      const session = payload?.agent?.session;
      const sessionId = String(payload?.agent?.id ?? session?.id ?? "");
      if (!sessionId) return decision;

      // 1) 真实 usage —— 读不到就不压（不估）；既有约定：也不写状态
      const usage = usageReader(payload);
      if (!usage || !Number.isFinite(usage.promptTokens) || !Number.isFinite(usage.windowTokens) || usage.windowTokens <= 0) return decision;

      // 2) 状态：tick + 观察增长
      let state = tickStep(loadAutoState(home, sessionId));
      state = observeUsage(state, usage.promptTokens, usage.windowTokens);

      // 3) 策略与算法
      const policy = readAutoPolicy(home);
      if (policy.enabled !== true) return decision; // 关着：连步数都不用记（既有约定）
      const selection = readSelection(home, registry);
      let algorithm;
      try {
        algorithm = registry.select("compression", selection.compression);
      } catch {
        persist(home, sessionId, remember(state, "selection-unknown"));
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
        persist(home, sessionId, remember(state, d.reason, {
          pressureThreshold: d.pressureThreshold,
          source: d.source,
          usageRatio: Number((usage.promptTokens / usage.windowTokens).toFixed(4)),
        }));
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
        persist(home, sessionId, remember(state, "no-events"));
        return decision;
      }

      // 6) 一次压缩尝试（选区间 + 取中段事件 + 跑算法/超时 + 校验 + 净省 + 原位替换）
      const outcome = await attemptCompression({
        home,
        session,
        sessionId,
        algorithm,
        events,
        windowTokens: usage.windowTokens,
        keepRecentTurns: policy.keepRecentTurns,
        now,
        timeoutMs: policy.timeoutMs,
      });

      if (!outcome.ok) {
        const decisionExtra = {
          ...(outcome.planReason ? { planReason: outcome.planReason } : {}),
          ...(outcome.error ? { error: outcome.error } : {}),
          ...(Number.isFinite(outcome.elapsedMs) ? { elapsedMs: outcome.elapsedMs } : {}),
          ...(Number.isFinite(outcome.droppedTokens) ? { droppedTokens: outcome.droppedTokens } : {}),
          algorithm: selection.compression,
        };
        if (NO_OUTCOME_REASONS.has(outcome.reason)) {
          persist(home, sessionId, remember(state, outcome.reason, decisionExtra));
          return decision;
        }
        state = applyRunOutcome(state, {
          benefit: false,
          promptTokens: usage.promptTokens,
          now: now(),
          outcome: {
            benefit: false,
            reason: outcome.reason,
            ...(Number.isFinite(outcome.droppedTokens) ? { droppedTokens: outcome.droppedTokens } : {}),
          },
        });
        persist(home, sessionId, remember(state, outcome.reason, decisionExtra));
        return decision;
      }

      // 7) 记账：dropped 是按 estimate 口径的净省；benefit 还要求压后 ≤ targetRetention。
      const outcomeRecord = recordAutoRun(policy, {
        droppedTokens: outcome.droppedTokens,
        compressibleTokens: usage.promptTokens,
        elapsedMs: outcome.elapsedMs,
        previousNoBenefit: state.consecutiveNoBenefit,
        resultingUsageRatio: (usage.promptTokens - outcome.droppedTokens) / usage.windowTokens,
      });
      state = applyRunOutcome(state, {
        benefit: outcomeRecord.benefit,
        promptTokens: usage.promptTokens,
        now: now(),
        digestHash: outcome.digestMessage.source.digestHash,
        outcome: {
          benefit: outcomeRecord.benefit,
          droppedTokens: outcome.droppedTokens,
          removedTokens: outcome.removedTokens,
          digestTokens: outcome.digestTokens,
          reasons: outcomeRecord.reasons,
          replacedSeqs: outcome.plan.shadowedSeqs,
          covers: outcome.digest.covers ?? null,
        },
      });
      persist(home, sessionId, remember(state, "compressed", {
        benefit: outcomeRecord.benefit,
        reasons: outcomeRecord.reasons,
        elapsedMs: outcome.elapsedMs,
        mode: outcome.mode,
        algorithm: selection.compression,
      }));
      // v1.8：自动压缩成功 → 通知记忆自动触发器（压缩计数 +1；不影响压缩结果）
      try { if (typeof onCompressed === "function") onCompressed(sessionId); } catch { /* ignore */ }
      return decision;
    } catch {
      return decision;
    }
  }

  /**
   * C1 · 手动「立即压缩一次」：不过阈值/开关/模型闸门；仍走同一套算法校验、净省与替换；失败不改 surface。
   * @param {any} payload 形如 {agent:{id, session}}
   */
  async function compressNow(payload) {
    const startedAt = Date.now();
    try {
      const session = payload?.agent?.session;
      const sessionId = String(payload?.agent?.id ?? session?.id ?? "");
      if (!session || !sessionId) return { ok: false, reason: "no-session", message: "没有当前会话" };
      const policy = readAutoPolicy(home);
      const selection = readSelection(home, registry);
      let algorithm;
      try {
        algorithm = registry.select("compression", selection.compression);
      } catch {
        return { ok: false, reason: "selection-unknown", message: `未知压缩算法：${String(selection.compression)}` };
      }
      const usage = usageReader(payload);
      if (!usage || !Number.isFinite(usage.promptTokens) || !usage.windowTokens) {
        return { ok: false, reason: "usage-unknown", message: "还没有请求用量记录（先完成一轮对话再试）" };
      }
      let events = null;
      try {
        if (typeof session.snapshotEvents === "function") events = session.snapshotEvents();
      } catch {
        events = null;
      }
      if (!Array.isArray(events) || events.length === 0) return { ok: false, reason: "no-events", message: "会话还没有事件" };

      const outcome = await attemptCompression({
        home,
        session,
        sessionId,
        algorithm,
        events,
        windowTokens: usage.windowTokens,
        keepRecentTurns: policy.keepRecentTurns,
        now,
        timeoutMs: policy.timeoutMs,
        manual: true,
      });
      const elapsedMs = Number.isFinite(outcome.elapsedMs) ? outcome.elapsedMs : Math.max(0, Date.now() - startedAt);
      const summary = outcome.ok
        ? {
            at: now(),
            ok: true,
            reason: "compressed",
            algorithm: selection.compression,
            mode: outcome.mode,
            removedTokens: outcome.removedTokens,
            digestTokens: outcome.digestTokens,
            droppedTokens: outcome.droppedTokens,
            replacedSeqs: outcome.plan.shadowedSeqs,
            covers: outcome.digest.covers ?? null,
            elapsedMs,
          }
        : {
            at: now(),
            ok: false,
            reason: outcome.reason,
            algorithm: selection.compression,
            ...(outcome.planReason ? { planReason: outcome.planReason } : {}),
            ...(outcome.error ? { error: outcome.error } : {}),
            elapsedMs,
          };
      try {
        const st = loadAutoState(home, sessionId);
        saveAutoState(home, sessionId, { ...st, lastManualOutcome: summary });
      } catch { /* 记账失败不影响本次结果 */ }

      if (!outcome.ok) {
        return {
          ok: false,
          reason: outcome.reason,
          ...(outcome.planReason ? { planReason: outcome.planReason } : {}),
          ...(outcome.error ? { error: outcome.error } : {}),
          elapsedMs,
          algorithm: selection.compression,
        };
      }
      return {
        ok: true,
        algorithm: selection.compression,
        mode: outcome.mode,
        removedTokens: outcome.removedTokens,
        digestTokens: outcome.digestTokens,
        droppedTokens: outcome.droppedTokens,
        replacedSeqs: outcome.plan.shadowedSeqs,
        covers: outcome.digest.covers ?? null,
        elapsedMs,
      };
    } catch (error) {
      return { ok: false, reason: "internal-error", error: String(error?.message ?? error) };
    }
  }

  autoPreStep.compressNow = compressNow;
  return autoPreStep;
}

function persist(home, sessionId, state) {
  try {
    saveAutoState(home, sessionId, state);
  } catch {
    /* 记账失败不影响本步 */
  }
}

export default { createAutoPreStep, readAutoPolicy, readSelection, initialState, safeSessionId };
