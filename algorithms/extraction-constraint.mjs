/**
 * algorithms/extraction-constraint.mjs —— 内置记忆写侧算法：**用户约束抽取（UCE）**
 *
 * 从会话事件里把「真人说过的约束句」变成待写入的 claim（kind: rule / preference）。
 * 与压缩侧的 UCF / FFE 「只认真人 user」同口径：`user/message` 且 `source.kind === 'user'`（缺省也算）。
 *
 * 选什么：
 *   · 从最新的一条真人 user 消息往前装（与 UCF 同序），遇到 limit 就停；
 *   · 逐行看：`>` 开头的引用行是转述（助手/别处的话）→ 跳过（2026-12-24 真机：转述被抽成用户自己的约束）；
 *   · 按句号/问号/感叹号/分号切句；**问句**（`?？` / 要不要 / 是不是 / 为什么 / 什么 …）不是约束 → 跳过
 *     （真机：「还应该做什么」「应该是两部分吗？」「如果不能，是因为什么」曾被抽成 rule/preference；
 *      `不要` 还会命中「要不要」）；
 *   · 命中**硬约束词**（必须/不要/禁止/只能/永远/never/must…）→ kind "rule"；
 *     只命中**软约束词**（记得/注意/最好/避免/remember…）→ kind "preference"；都没命中 → 不要；
 *   · 每条 quote 是 normalizeText(eventText(ev)) 里一句话的**逐字前缀**（clip ≤ maxQuote 码点，不加省略号）；
 *   · support[].occurredAt = ev.time（数字；v1.9.7）—— 给 RPR 的时间衰减用。
 *
 * 不变式（checkExtractionConformance 证明）：
 *   · claims[] 的 claim.id 同批唯一（sha256(scopeKey|episode|seq|quote) 前 16 位）；
 *   · claim.scopeKey === 入参 scopeKey（空 scopeKey → 不产 claim，返回 []）；
 *   · support[].episode === 入参 episode、support[].seq 是 events 里的 seq、support[].quote 逐字来自该事件；
 *   · 确定性：同输入两次 JSON 逐字节相同（不读时钟；occurredAt 只取输入事件的 ev.time）。
 */
import { createHash } from "node:crypto";

import { eventText, normalizeText } from "@morning-start/dsh-context-forge-sdk/contract/session-log.mjs";

export const name = "user-constraint-extractive";
export const version = 1;
/** limit 缺省：一次最多产这么多条 claim。 */
export const DEFAULT_LIMIT = 12;

/** v1.10：每算法可调参数（宿主把有效值放进 run 的 input.settings）。 */
export const SETTINGS = Object.freeze([
  Object.freeze({
    key: "maxQuoteChars", label: "每条引文最多字数", type: "number", integer: true, default: 200, min: 20, max: 2000, step: 10, unit: "字符",
    hint: "每条 claim 的 quote 最多取句子的前多少字（逐字前缀，不加省略号，仍须是事件原文子串）。",
  }),
]);

function pickCount(...candidates) {
  for (const c of candidates) if (Number.isInteger(c) && c >= 0) return c;
  return undefined;
}

/** 硬约束词：命中 → kind "rule"。 */
const HARD_RE = /(必须|务必|不要|不能|不许|禁止|只能|一定要|永远|绝不|千万|别改|别动|别删|别写|别用|never|must|do not|don't|shall not|always|only)/i;
/** 软约束词：只命中它 → kind "preference"。 */
const SOFT_RE = /(记得|注意|要求|应该|最好|避免|remember|prefer|avoid)/i;

/**
 * 问句判据（v1.9.7）：带问号、或带疑问词/疑问尾巴的句子不是约束。
 * 宁可少抽：把一个问句抽成 rule，比漏掉一条偏好更伤（会被当真约束召回）。
 */
const QUESTION_RE = /[?？]|是不是|要不要|能不能|可不可以|是否|为什么|什么|怎么|怎样|如何|哪些|哪个|哪里|谁|吗|呢/;

/** 这一行是不是引用行（`> …` = 转述别人的话，不算用户自己的约束）。 */
function isQuoteLine(line) {
  return String(line ?? "").trimStart().startsWith(">");
}

const SENTENCE_SPLIT = /(?<=[。！？!?；;\n])/;

/** 取文本最多 max 个码点（不加省略号 —— 截断结果必须仍是原文子串）。 */
function clipChars(text, max) {
  const chars = [...String(text ?? "")];
  return chars.length <= max ? String(text ?? "") : chars.slice(0, Math.max(1, max)).join("");
}

/** 真人 user 消息（与 UCF/FFE 同口径）。 */
function isRealUser(ev) {
  return ev?.type === "user/message" && (ev?.data?.source?.kind ?? "user") === "user";
}

/** 稳定 id（同 scope/episode/seq/quote → 同 id）。 */
function idFor(scopeKey, episode, seq, quote) {
  return "x-" + createHash("sha256").update(`${scopeKey}\u0000${episode}\u0000${seq}\u0000${quote}`).digest("hex").slice(0, 16);
}

/**
 * @param {{events?:any[], episode?:string, scopeKey?:string, limit?:number, maxQuote?:number, settings?:any}} [input]
 * @returns {{id:string, kind:"rule"|"preference", scopeKey:string, state:"observed", text:string, support:{episode:string, seq:number, quote:string}[]}[]}
 */
export function extractUserConstraints({ events = [], episode = "", scopeKey = "", limit = DEFAULT_LIMIT, maxQuote = undefined, settings = null } = {}) {
  if (typeof scopeKey !== "string" || scopeKey.trim() === "") return [];
  const list = Array.isArray(events) ? events : [];
  const max = Number.isInteger(limit) && limit > 0 ? limit : DEFAULT_LIMIT;
  const configured = settings && typeof settings === "object" ? settings : {};
  const quoteMax = pickCount(maxQuote, configured.maxQuoteChars) ?? 200;
  const seen = new Set();
  const out = [];
  // 最新的一条真人 user 消息先装；同一条消息里从后往前（越新的句子越先装）。
  for (let i = list.length - 1; i >= 0 && out.length < max; i -= 1) {
    const ev = list[i];
    if (!isRealUser(ev) || !Number.isInteger(ev.seq)) continue;
    // 逐行处理：引用行直接跳过；每行单独 normalize + 切句 —— 跨行拼出来的片段不保证还是原文子串。
    const lines = String(eventText(ev) ?? "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line !== "" && !isQuoteLine(line));
    for (let li = lines.length - 1; li >= 0 && out.length < max; li -= 1) {
      const text = normalizeText(lines[li]);
      if (!text) continue;
      const sentences = text.split(SENTENCE_SPLIT).map((x) => x.trim()).filter(Boolean);
      for (let j = sentences.length - 1; j >= 0 && out.length < max; j -= 1) {
        const raw = sentences[j];
        if (QUESTION_RE.test(raw)) continue; // 问句不是约束
        const hard = HARD_RE.test(raw);
        const soft = !hard && SOFT_RE.test(raw);
        if (!hard && !soft) continue;
        const quote = clipChars(raw, quoteMax);
        if (!quote || seen.has(quote)) continue;
        seen.add(quote);
        const hasTime = ev.time !== undefined && ev.time !== null && Number.isFinite(Number(ev.time));
        const occurredAt = hasTime ? Number(ev.time) : null;
        out.push({
          id: idFor(scopeKey, episode, ev.seq, quote),
          kind: hard ? "rule" : "preference",
          scopeKey,
          state: "observed",
          text: quote,
          support: [{ episode, seq: ev.seq, quote, ...(occurredAt !== null ? { occurredAt } : {}) }],
        });
      }
    }
  }
  // 装的时候是新→旧，返回时不倒序也行；保持「最新在前」以便调用方按 limit 截断时留下的是最新的。
  return out;
}
