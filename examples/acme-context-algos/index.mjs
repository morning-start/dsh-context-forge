/**
 * examples/acme-context-algos/index.mjs —— 第三方算法插件示例（只依赖 SDK）。
 *
 * 它不是产品内置算法（内置算法是根主包的 algorithms/ 目录，不属于 SDK）；它是给第三方作者看的**最小可跑模板**：
 *   · 一个 extractive 压缩器（取中段里最新一条真人 user 消息的逐字前缀；不调模型、确定性）；
 *   · 一个词面召回器（按 query token 命中数打分；遵循 scope 可见性/state/预算/limit）；
 *   · 一个约束句提取器（把真人 user 句子里含「必须/不要/禁止/never/must」的句子变成 rule claim）。
 * 三个都过 `scripts/conformance.mjs`（checkCompressionConformance / checkMemoryConformance / checkExtractionConformance）。
 *
 * 用法（作者自己的 DSH 插件）：
 *   import { defineAlgorithmPlugin } from "@morning-start/dsh-context-forge-sdk";
 *   export const { name, apply, providers } = defineAlgorithmPlugin({ name: "acme-context-algos", ... });
 * 装进宿主后，设置页三区块出现这些条目；选中后自动压缩 / 自动召回 / 自动提取都走它们。
 * `providers` 是给 conformance CLI 用的（DSH 只读 name / apply）。
 */
import { createHash } from "node:crypto";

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

/** 示例压缩器：acme-first-verbatim（extractive / 确定性）。 */
const acmeFirstVerbatim = {
  id: "acme-first-verbatim",
  version: 1,
  title: "ACME 最近原话（示例）",
  summary: "第三方示例：取中段里最新一条真人 user 消息的逐字前缀。",
  description: "只演示 SDK 接入：确定性、不调模型、每项逐字来自事件原文。",
  bestFor: ["演示第三方接入"],
  deterministic: true,
  usesModel: false,
  lossless: false,
  run({ events = [], episode = "ep-acme001", budgetTokens = 500 } = {}) {
    const list = (Array.isArray(events) ? events : []).filter((e) => Number.isInteger(e?.seq));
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
      algorithm: acmeFirstVerbatim.id,
      version: 1,
      episode,
      budgetTokens,
      tokensEstimate: estimateTokens(items.map((i) => i.text).join("\n")),
      mode: "extractive",
      items,
      dropped: { failures: [], users: [], count: 0 },
    };
  },
};

/** 示例召回器：acme-lexical-recall（词面 token 命中计数；确定性）。 */
const acmeLexicalRecall = {
  id: "acme-lexical-recall",
  version: 1,
  title: "ACME 词面召回（示例）",
  summary: "第三方示例：按 query token 命中数打分，遵守 scope 可见性 / state / 预算 / limit。",
  description: "只演示 SDK 接入：不调模型、确定性、每个命中带 cite。",
  bestFor: ["演示第三方接入"],
  deterministic: true,
  usesModel: false,
  run({ claims = [], query = "", scopeKey = null, budgetTokens = 300, limit = 5 } = {}) {
    const q = String(query ?? "").toLowerCase();
    const tokens = [...new Set(q.match(/[a-z0-9_]{2,}|[\u4e00-\u9fff]/g) ?? [])];
    const list = Array.isArray(claims) ? claims : [];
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
      algorithm: acmeLexicalRecall.id,
      version: 1,
      query: String(query ?? ""),
      scopeKey: scopeKey ?? null,
      totalClaims: pool.length,
      matched: scored.length,
      hits,
      budgetTokens,
      tokensEstimate: spent,
      dropped: { count: dropped },
    };
  },
};

/** 示例提取器：acme-constraint-extractive（真人 user 里的约束句 → rule claim；确定性）。 */
const acmeConstraintExtractive = {
  id: "acme-constraint-extractive",
  version: 1,
  title: "ACME 约束句提取（示例）",
  summary: "第三方示例：真人 user 句子里含必须/不要/禁止/never/must 的句子 → rule claim。",
  description: "只演示 SDK 接入：确定性、quote 逐字来自事件原文、scopeKey 与输入一致。",
  bestFor: ["演示第三方接入"],
  deterministic: true,
  usesModel: false,
  run({ events = [], episode = "", scopeKey = "", limit = 12, maxQuote = 160 } = {}) {
    if (typeof scopeKey !== "string" || scopeKey.trim() === "") return [];
    const list = Array.isArray(events) ? events : [];
    const out = [];
    const seen = new Set();
    for (let i = list.length - 1; i >= 0 && out.length < limit; i -= 1) {
      const ev = list[i];
      if (!isRealUser(ev) || !Number.isInteger(ev.seq)) continue;
      const text = normalizeText(eventText(ev));
      const sentences = text.split(/(?<=[。！？!?；;\n])/).map((s) => s.trim()).filter(Boolean).reverse();
      for (const raw of sentences) {
        if (out.length >= limit) break;
        if (!/(必须|不要|禁止|never|must)/i.test(raw)) continue;
        const quote = clip(raw, maxQuote);
        if (!quote || seen.has(quote)) continue;
        seen.add(quote);
        out.push({
          id: `acme-${createHash("sha256").update(`${scopeKey}\u0000${episode}\u0000${ev.seq}\u0000${quote}`).digest("hex").slice(0, 16)}`,
          kind: "rule",
          scopeKey,
          state: "observed",
          text: quote,
          support: [{ episode, seq: ev.seq, quote }],
        });
      }
    }
    return out;
  },
};

export const { name, apply, providers } = defineAlgorithmPlugin({
  name: "acme-context-algos",
  compression: [acmeFirstVerbatim],
  memory: [acmeLexicalRecall],
  extraction: [acmeConstraintExtractive],
});
