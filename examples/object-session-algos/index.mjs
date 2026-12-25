/**
 * examples/object-session-algos/index.mjs —— 对象形态第三方算法插件示例（只依赖 SDK）。
 *
 * 和 examples/acme-context-algos 的简单形态（run）示例互补：这里演示未来算法需要的
 * **对象会话形态**（createSession(context) → 会话对象）：
 *   · 压缩 provider：observe / shouldCompress / compress / reinject / turnEnd / idle / archive / dispose
 *   · 记忆 provider：observe / recall / inject / turnEnd / refresh / consolidate / dispose
 * 对象会话拿到 context.state / context.jobs / context.store 等通用端口（由 SDK flows/session.mjs 提供）。
 *
 * 这不是产品内置算法；它只用来证明「按契约写对象形态 provider → conformance 验收通过」。
 *   node scripts/conformance.mjs ./examples/object-session-algos/index.mjs
 */
import { defineAlgorithmPlugin } from "@morning-start/dsh-context-forge-sdk";
import { estimateTokens } from "@morning-start/dsh-context-forge-sdk/contract/tokens.mjs";
import { eventText, normalizeText } from "@morning-start/dsh-context-forge-sdk/contract/session-log.mjs";
import { isScopeVisible } from "@morning-start/dsh-context-forge-sdk/contract/scope.mjs";

const RECALLABLE_STATES = new Set(["observed", "candidate", "semantic"]);
const clip = (text, max) => {
  const chars = [...String(text ?? "")];
  return chars.length <= max ? String(text ?? "") : chars.slice(0, Math.max(1, max)).join("");
};
const isRealUser = (ev) => ev?.type === "user/message" && (ev?.data?.source?.kind ?? "user") === "user";

/** 示例压缩器（对象形态）：acme-object-compression（extractive / 确定性）。 */
const acmeObjectCompression = {
  id: "acme-object-compression",
  version: 1,
  title: "ACME 对象会话压缩（示例）",
  summary: "对象形态示例：用一个会话对象记住观察到的步数，压缩时取最新一条真人 user 原话前缀。",
  description: "只演示对象形态接入：确定性、不调模型、每项逐字来自事件原文；生命周期钩子可选用。",
  bestFor: ["演示对象形态 provider"],
  deterministic: true,
  usesModel: false,
  lossless: false,
  createSession(context) {
    // context.jobs / context.state / context.store 均可按需使用；这里只演示跨步计数，不登记后台任务。
    let observed = 0;
    let turnEnds = 0;
    return {
      observe() { observed += 1; },
      shouldCompress() { return { due: true, reasons: ["acme-object-demo"] }; },
      compress(input = {}) {
        const list = (Array.isArray(input.events) ? input.events : []).filter((e) => Number.isInteger(e?.seq));
        const users = list.filter(isRealUser);
        const pool = users.length > 0 ? users : list;
        let pick = null;
        let text = "";
        for (let i = pool.length - 1; i >= 0; i -= 1) {
          const t = clip(normalizeText(eventText(pool[i])), 200);
          if (t.trim() !== "") { pick = pool[i]; text = t; break; }
        }
        const items = pick ? [{ seq: pick.seq, role: isRealUser(pick) ? "user" : "decision", text, reason: "latest-verbatim-prefix" }] : [];
        return {
          algorithm: acmeObjectCompression.id,
          version: 1,
          episode: input.episode ?? "ep-acme001",
          budgetTokens: input.budgetTokens ?? 500,
          tokensEstimate: estimateTokens(items.map((i) => i.text).join("\n")),
          mode: "extractive",
          items,
          dropped: { failures: [], users: [], count: 0 },
        };
      },
      reinject() {
        // 可返回 Injection 贡献（压缩热清单）；这里只演示形状，不额外注入。
        return [];
      },
      turnEnd() { turnEnds += 1; },
      idle() {},
      archive() {},
      dispose() { /* 释放本会话对象持有的资源；SessionContext 还会清理 context.jobs 登记的任务 */ },
    };
  },
};

/** 示例召回器（对象形态）：acme-object-recall（词面 token 命中计数；确定性）。 */
const acmeObjectRecall = {
  id: "acme-object-recall",
  version: 1,
  title: "ACME 对象会话记忆（示例）",
  summary: "对象形态示例：按 query token 命中数打分，遵循 scope 可见性 / state / 预算 / limit，并演示注入与整理钩子。",
  description: "只演示对象形态接入：不调模型、确定性、每个命中带 cite；inject / refresh / consolidate 为可选钩子。",
  bestFor: ["演示对象形态 provider"],
  deterministic: true,
  usesModel: false,
  createSession(context) {
    let observed = 0;
    let refreshes = 0;
    return {
      observe() { observed += 1; },
      recall(input = {}) {
        const query = String(input.query ?? "");
        const scopeKey = input.scopeKey ?? context.scopeKey ?? null;
        const budgetTokens = input.budgetTokens ?? 300;
        const limit = input.limit ?? 5;
        const tokens = [...new Set(query.toLowerCase().match(/[a-z0-9_]{2,}|[\u4e00-\u9fff]/g) ?? [])];
        const list = Array.isArray(input.claims) ? input.claims : [];
        const pool = list.filter((c) => c && typeof c === "object"
          && (!scopeKey || isScopeVisible(c.scopeKey, scopeKey))
          && (typeof c.state !== "string" || RECALLABLE_STATES.has(c.state)));
        const scored = [];
        for (const c of pool) {
          const support = Array.isArray(c.support) ? c.support : [];
          if (support.length === 0 || typeof c.text !== "string" || c.text.trim() === "") continue;
          const hay = `${c.text}\n${support.map((s) => s?.quote ?? "").join("\n")}`.toLowerCase();
          const score = tokens.reduce((n, t) => n + (hay.includes(t) ? 1 : 0), 0);
          if (score > 0) scored.push({ c, score });
        }
        scored.sort((a, b) => b.score - a.score || String(a.c.id).localeCompare(String(b.c.id)));
        const hits = [];
        let spent = 0;
        let dropped = 0;
        for (const { c, score } of scored) {
          if (hits.length >= limit) { dropped += 1; continue; }
          const support = c.support[0];
          const text = clip(c.text, 200);
          const cost = estimateTokens(text);
          if (spent + cost > budgetTokens) { dropped += 1; continue; }
          spent += cost;
          hits.push({
            rank: hits.length + 1,
            claimId: c.id,
            kind: c.kind,
            score,
            text,
            cite: { episode: support.episode, seq: support.seq, quote: support.quote },
          });
        }
        return {
          algorithm: acmeObjectRecall.id,
          version: 1,
          query,
          scopeKey,
          totalClaims: pool.length,
          matched: scored.length,
          hits,
          budgetTokens,
          tokensEstimate: spent,
          dropped: { count: dropped },
        };
      },
      inject(recallOutcome) {
        // 对象形态 memory provider 可自带召回注入（Injection 契约；slot / priority / tokens / message）。
        const hits = Array.isArray(recallOutcome?.hits) ? recallOutcome.hits : [];
        if (hits.length === 0) return [];
        return [{
          slot: "memory:recall",
          kind: "dsh-context-forge",
          form: "recall",
          priority: 5,
          tokens: estimateTokens(`[acme-object-recall] ${hits.length} 条`),
          text: `[acme-object-recall] 召回 ${hits.length} 条（示例注入；observed=${observed}）`,
        }];
      },
      refresh() { refreshes += 1; return { refreshed: true, refreshes }; },
      consolidate() { return { consolidated: true, observed }; },
      turnEnd() {},
      idle() {},
      archive() {},
      dispose() {},
    };
  },
};

export const { name, apply, providers } = defineAlgorithmPlugin({
  name: "acme-object-session-algos",
  compression: [acmeObjectCompression],
  memory: [acmeObjectRecall],
});
