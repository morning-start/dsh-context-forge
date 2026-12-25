/**
 * algorithms/compression-structured-handoff.mjs —— 结构化交接摘要（Structured Handoff，SHS）。
 *
 * 长任务真正怕丢的不是「上下文长度」本身，而是几类东西：
 *   目标（最初的真人要求）、硬约束（后来补充的必须/不要）、失败尝试、已确认的决定、仍未验证的问题。
 * 这个算法把这些组织成一份固定结构的交接摘要：
 *   · 确定性锚点：最初目标、最近真人消息、硬约束句、失败行、最近助手结论 —— 逐字引用（quoted:true）；
 *   · 可选模型归纳：再让模型用概括句补充「已完成/未决/下一步」等叙述（quoted:false），
 *     但每条概括句必须挂在一条真实事件 seq 上；模型给的「引文」若不是事件原文子串，自动降级为概括句。
 *   · 没有 model / 模型报错时，只用确定性锚点，仍然是一份能用的交接摘要。
 *
 * 为什么能直接接入：provider 契约 v1.6-c 已支持 generative（可 async / 可调模型；quoted:true 项才查逐字），
 * 压缩引擎会把 model 放进 run 的输入（engine/compress.mjs）；这里不碰宿主、不存状态。
 *
 * 预算：与 FFE 同口径，用 estimateTokens 计算整个渲染文本，超预算就不装并记进 dropped。
 */
import { estimateTokens } from "@morning-start/dsh-context-forge-sdk/contract/tokens.mjs";
import { eventText, normalizeText } from "@morning-start/dsh-context-forge-sdk/contract/session-log.mjs";
import { DIGEST_ROLES } from "@morning-start/dsh-context-forge-sdk/contract/names.mjs";

export const name = "structured-handoff";
export const version = 1;

export const SETTINGS = Object.freeze([
  Object.freeze({
    key: "maxQuoteChars", label: "逐字锚点最长字数", type: "number", integer: true, default: 200, min: 20, max: 2000, step: 10, unit: "字符",
    hint: "确定性锚点（目标、约束句、失败行、最近消息）每条最多保留多少字；截断仍是事件原文前缀。",
  }),
  Object.freeze({
    key: "recentUserMessages", label: "保留最近几条真人消息", type: "number", integer: true, default: 2, min: 0, max: 10, step: 1, unit: "条",
    hint: "除最初目标外，再带上的最近真人消息条数；0 = 只保最初目标。",
  }),
  Object.freeze({
    key: "maxInputChars", label: "模型输入上限", type: "number", integer: true, default: 6000, min: 500, max: 50000, step: 500, unit: "字符",
    hint: "送进模型的交接素材总字数上限（先保目标/约束/失败/最近消息，再补其他事件）。",
  }),
  Object.freeze({
    key: "modelItems", label: "是否让模型补充概括", type: "boolean", default: true,
    hint: "开 = 有模型时生成「已完成/未决/下一步」等概括句；关 = 只做确定性锚点（零模型调用）。",
  }),
]);

const HARD_RE = /(必须|务必|不要|不能|不许|禁止|只能|一定要|永远|绝不|千万|别改|别动|别删|别写|别用|never|must|do not|don't|shall not|always|only)/i;
const ERROR_LINE_RE = /(error|cannot|can't|could not|failed|failure|not found|no such|denied|refused|invalid|unexpected|traceback|timeout|timed out|already exists|missing|错误|失败)/i;
const BOILERPLATE_RE = /^\+?\s*(CategoryInfo|FullyQualifiedErrorId|~+)/;
const ROLE_RANK = { goal: 0, user: 1, constraint: 2, failure: 3, decision: 4, unverified: 5 };

function pickCount(...candidates) {
  for (const c of candidates) if (Number.isInteger(c) && c >= 0) return c;
  return undefined;
}

function clipChars(text, max) {
  const chars = [...String(text ?? "")];
  return chars.length <= max ? String(text ?? "") : chars.slice(0, Math.max(1, max)).join("");
}

function isRealUser(ev) {
  return ev?.type === "user/message" && (ev?.data?.source?.kind ?? "user") === "user";
}

/** 逐字锚点的取法：有错误行取错误行，否则取归一化后的原文前缀。 */
function anchorText(raw, max) {
  const lines = String(raw ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "" && !BOILERPLATE_RE.test(line) && !/^\+?\s*~+$/.test(line));
  const hit = lines.find((line) => ERROR_LINE_RE.test(line));
  const chosen = hit ?? normalizeText(raw);
  const text = clipChars(chosen, max).trim();
  return text;
}

function coversOf(list) {
  const seqs = list.map((ev) => ev?.seq).filter((n) => Number.isInteger(n));
  return seqs.length > 0 ? { startSeq: Math.min(...seqs), endSeq: Math.max(...seqs) } : undefined;
}

function renderItems(items) {
  return items.map((it) => `[seq ${it.seq} · ${it.role}] ${it.text}`).join("\n");
}

/** 从模型输出里尽量稳地抠出 JSON 数组（容忍 ```json 包裹与前后闲聊）。 */
function parseModelItems(text) {
  const raw = String(text ?? "").replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/i, "").trim();
  if (raw === "") return null;
  const attempt = (value) => {
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) return parsed;
      if (parsed && Array.isArray(parsed.items)) return parsed.items;
      return null;
    } catch {
      return null;
    }
  };
  const direct = attempt(raw);
  if (direct) return direct;
  const start = raw.indexOf("[");
  const end = raw.lastIndexOf("]");
  if (start >= 0 && end > start) return attempt(raw.slice(start, end + 1));
  return null;
}

function normalizeModelItems(rawItems, events, quoteChars) {
  const bySeq = new Map();
  for (const ev of events) if (Number.isInteger(ev?.seq)) bySeq.set(ev.seq, ev);
  const out = [];
  const seen = new Set();
  for (const item of Array.isArray(rawItems) ? rawItems : []) {
    if (!item || typeof item !== "object") continue;
    const seq = Number(item.seq);
    if (!Number.isInteger(seq) || !bySeq.has(seq)) continue;
    const role = DIGEST_ROLES.includes(item.role) ? item.role : null;
    if (!role) continue;
    const text = clipChars(normalizeText(item.text), quoteChars).trim();
    if (!text) continue;
    const eventNormalized = normalizeText(eventText(bySeq.get(seq)));
    const verbatim = eventNormalized.includes(text);
    // 模型标了 quoted:true 但不是原文子串 → 降级为概括句，绝不伪造「逐字」身份。
    const quoted = item.quoted === false ? false : verbatim;
    const reason = typeof item.reason === "string" && item.reason.trim() !== "" ? item.reason.trim().slice(0, 80) : "model-summary";
    const key = `${seq}\u0000${role}\u0000${text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ seq, role, text, reason, quoted });
  }
  return out;
}

/** 确定性锚点：不调模型也能给出可用的交接摘要。 */
function deterministicAnchors({ list, quoteChars, recentUsers }) {
  const anchors = [];
  const seen = new Set();
  const add = (item) => {
    if (!item || !Number.isInteger(item.seq) || !item.text) return;
    const key = `${item.seq}\u0000${item.role}\u0000${item.text}`;
    if (seen.has(key)) return;
    seen.add(key);
    anchors.push(item);
  };
  const userEvents = list.filter(isRealUser).filter((ev) => Number.isInteger(ev?.seq));
  const first = userEvents[0] ?? null;
  if (first) {
    add({ seq: first.seq, role: "goal", reason: "initial-goal", text: anchorText(eventText(first), quoteChars), quoted: true });
  }
  // 硬约束句：从真人消息里按行/句挑出，逐字保留。
  for (const ev of userEvents) {
    const raw = String(eventText(ev) ?? "");
    for (const line of raw.split(/\r?\n/)) {
      const normalized = normalizeText(line);
      if (!normalized || !HARD_RE.test(normalized)) continue;
      add({ seq: ev.seq, role: "constraint", reason: "user-constraint", text: clipChars(normalized, quoteChars).trim(), quoted: true });
      if (anchors.filter((a) => a.role === "constraint").length >= 6) break;
    }
  }
  // 最近真人消息（新的优先装，排除已经作为 goal 的那条）。
  const recent = (recentUsers <= 0 ? [] : userEvents.slice(-recentUsers)).filter((ev) => !first || ev.seq !== first.seq);
  for (const ev of recent) {
    add({ seq: ev.seq, role: "user", reason: "recent-user", text: anchorText(eventText(ev), quoteChars), quoted: true });
  }
  // 失败行：只认 tool/result 里确实像报错的行。
  for (const ev of list) {
    if (ev?.type !== "tool/result" || !Number.isInteger(ev?.seq)) continue;
    const raw = eventText(ev);
    const lines = String(raw ?? "").split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !BOILERPLATE_RE.test(line));
    const errorLine = lines.find((line) => ERROR_LINE_RE.test(line));
    if (!errorLine) continue;
    add({ seq: ev.seq, role: "failure", reason: "failure", text: clipChars(normalizeText(errorLine), quoteChars).trim(), quoted: true });
  }
  // 最近的助手消息（已确认的决定/结论）。
  const assistant = list.filter((ev) => ev?.type === "assistant/message" && Number.isInteger(ev?.seq));
  for (const ev of assistant.slice(-2)) {
    const text = anchorText(eventText(ev), quoteChars);
    if (!text) continue;
    add({ seq: ev.seq, role: "decision", reason: "recent-decision", text, quoted: true });
  }
  return anchors;
}

function buildCorpus({ list, quoteChars, maxInputChars, limits }) {
  const bySeq = [];
  const seen = new Set();
  const add = (ev, cap = Math.max(200, Math.floor(maxInputChars / 4))) => {
    if (!ev || !Number.isInteger(ev?.seq) || seen.has(ev.seq)) return;
    const text = normalizeText(eventText(ev));
    if (!text) return;
    seen.add(ev.seq);
    const kind = ev.type === "user/message" ? (isRealUser(ev) ? "user" : "injected") : ev.type === "assistant/message" ? "assistant" : ev.type === "tool/result" ? "tool-result" : ev.type ?? "event";
    bySeq.push({ seq: ev.seq, kind, text: clipChars(text, cap), large: text.length > cap });
  };
  const realUsers = list.filter(isRealUser);
  add(realUsers[0]);
  for (const ev of realUsers.slice(-Math.max(1, limits.users))) add(ev);
  for (const ev of list) {
    if (ev?.type === "tool/result") {
      const text = normalizeText(eventText(ev));
      if (ERROR_LINE_RE.test(text)) add(ev);
    }
  }
  for (const ev of list.filter((x) => x?.type === "assistant/message").slice(-6)) add(ev);
  // 还有预算就把其余事件按新→旧补进来（长工具输出只进头部，避免吃掉全部预算）。
  for (const ev of [...list].reverse()) {
    if (bySeq.reduce((sum, x) => sum + x.text.length + 30, 0) >= maxInputChars) break;
    add(ev);
  }
  bySeq.sort((a, b) => a.seq - b.seq);
  const lines = [];
  let used = 0;
  for (const ev of bySeq) {
    const line = `[seq ${ev.seq} | ${ev.kind}${ev.large ? " | truncated" : ""}] ${ev.text}`;
    if (used + line.length > maxInputChars) continue;
    used += line.length + 1;
    lines.push(line);
  }
  return lines.join("\n");
}

function systemPrompt() {
  return [
    "你是一个长任务交接摘要器。把给你的会话事件压缩成一份结构化交接摘要，供后续模型在本轮继续工作。",
    "只输出一个 JSON 数组，不要解释、不要 markdown 代码块。数组元素形状：",
    '{"seq": <整数，必须是给定事件里的 seq>, "role": "goal|user|constraint|failure|decision|unverified", "text": "<内容>", "quoted": <true|false>, "reason": "<简短原因>"}',
    "规则：",
    "1. 必须保留：最初目标（role=goal）、仍然有效的硬约束（role=constraint）、失败尝试（role=failure）、已确认的决定（role=decision）、下一步或未决问题（role=unverified）。",
    "2. 用户原话、报错原文、路径、命令、版本号等精确事实：quoted=true，text 必须逐字来自该 seq 的事件文本；不确定就改成 quoted=false 的概括句。",
    "3. 概括句（quoted=false）要用简短中文写，不要编造事件里没有的事实；每条仍要写它依据的真实事件 seq。",
    "4. 不要重复同一内容；总共不要超过 12 条。",
  ].join("\n");
}

/**
 * @param {{events?:any[], graph?:any, model?:any, episode?:string, budgetTokens?:number, settings?:any, now?:number}} input
 */
export async function compressStructuredHandoff({ events = [], model = null, episode = "", budgetTokens = 500, settings = null } = {}) {
  const list = Array.isArray(events) ? events.filter((ev) => ev && typeof ev === "object") : [];
  const configured = settings && typeof settings === "object" ? settings : {};
  const quoteChars = pickCount(configured.maxQuoteChars) ?? 200;
  const recentUsers = pickCount(configured.recentUserMessages) ?? 2;
  const maxInputChars = pickCount(configured.maxInputChars) ?? 6000;
  const useModel = configured.modelItems !== false && model && typeof model.invoke === "function";
  const covers = coversOf(list);
  const anchors = deterministicAnchors({ list, quoteChars, recentUsers });
  /** @type {any[]} */
  let modelItems = [];
  let modelUsed = false;
  let modelError = null;

  if (useModel) {
    const corpus = buildCorpus({ list, quoteChars, maxInputChars, limits: { users: Math.max(2, recentUsers) } });
    if (corpus !== "") {
      try {
        const result = await model.invoke({
          system: systemPrompt(),
          messages: [{ role: "user", content: [{ type: "text", text: `会话事件（每行以 [seq …] 开头）：\n${corpus}` }] }],
          maxTokens: Math.max(200, Math.min(1200, budgetTokens * 2)),
          temperature: 0.2,
        });
        const text = typeof result === "string" ? result : result?.text ?? "";
        const parsed = parseModelItems(text);
        if (parsed) {
          modelItems = normalizeModelItems(parsed, list, quoteChars);
          modelUsed = true;
        } else {
          modelError = "model-output-not-json";
        }
      } catch (error) {
        modelError = String(error?.message ?? error).slice(0, 200);
      }
    }
  }

  // 锚点优先（保证 goal/user 至少在预算允许时被保留），模型条目补在后面。
  const candidates = [...anchors, ...modelItems]
    .filter((it) => DIGEST_ROLES.includes(it.role))
    .sort((a, b) => (ROLE_RANK[a.role] ?? 9) - (ROLE_RANK[b.role] ?? 9) || a.seq - b.seq);

  /** @type {any[]} */
  const kept = [];
  const droppedFailures = [];
  const droppedUsers = [];
  const seen = new Set();
  for (const item of candidates) {
    const key = `${item.seq}\u0000${item.role}\u0000${item.text}`;
    if (seen.has(key)) continue;
    const normalized = {
      seq: item.seq,
      role: item.role,
      text: String(item.text),
      reason: String(item.reason ?? "handoff"),
      quoted: item.quoted === true,
    };
    const next = [...kept, normalized].sort((a, b) => {
      const rank = (ROLE_RANK[a.role] ?? 9) - (ROLE_RANK[b.role] ?? 9);
      return rank !== 0 ? rank : a.seq - b.seq;
    });
    if (estimateTokens(renderItems(next)) > budgetTokens) {
      if (item.role === "failure") droppedFailures.push(item.seq);
      else if (item.role === "user") droppedUsers.push(item.seq);
      continue;
    }
    seen.add(key);
    kept.push(normalized);
  }
  kept.sort((a, b) => {
    const rank = (ROLE_RANK[a.role] ?? 9) - (ROLE_RANK[b.role] ?? 9);
    return rank !== 0 ? rank : a.seq - b.seq;
  });
  const tokensEstimate = estimateTokens(renderItems(kept));
  return {
    algorithm: name,
    version,
    mode: "generative",
    episode: String(episode ?? ""),
    budgetTokens,
    tokensEstimate,
    items: kept,
    dropped: {
      failures: [...new Set(droppedFailures)].sort((a, b) => a - b),
      users: [...new Set(droppedUsers)].sort((a, b) => a - b),
      count: droppedFailures.length + droppedUsers.length,
    },
    stats: {
      anchorCandidates: anchors.length,
      modelItems: modelUsed ? modelItems.length : 0,
      modelUsed: modelUsed === true,
      fallback: !modelUsed,
      ...(modelError ? { modelError } : {}),
      kept: kept.length,
    },
    ...(covers ? { covers } : {}),
  };
}

export default { compressStructuredHandoff, name, version };
