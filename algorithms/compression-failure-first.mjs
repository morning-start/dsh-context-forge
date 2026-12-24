/**
 * algorithms/compression-failure-first.mjs —— 内置压缩算法：**失败优先的抽取式压缩**
 * （Failure-First Extractive，FFE）。
 *
 * 为什么选它：本仓前五轮在真实数据上验过的唯一硬不变量是「引文必须是事件原文的逐字子串」；
 * 这条算法的每个保留项都直接满足它 —— 不调模型、不改写、不总结，只做**挑选 + 逐字截取**。
 * 与"摘要式压缩"相比它更慢地丢信息：留下的每一条都能用 (episode, seq) 回到原文。
 *
 * 选什么（机械规则，按优先级）：
 *   1. **failure**：图里 `result==='failure'` 的边，或悬空判为 residue/candidate 的边 →
 *      用边自己的 evidence（结果侧优先取 end）找到那条事件 → 取它的「错误行」（原文里逐字的一行）；
 *   2. **user**：最近两条 `user/message` 事件 → 取文本前缀（逐字前缀，不加省略号）。
 *
 * 预算：`estimateTokens`（contract/tokens.mjs）。超预算时**先保 failure**（新的优先），
 * 被丢掉的一律记进 `dropped.failures / dropped.users`，不静默丢。
 *
 * 输出里每一项的 `text` 都必须是该 seq 事件文本（normalizeText 后）的子串 ——
 * 由 `verifyDigest` 检查，可被 `algo:compress` 的退出码证明。
 */
import { classifyDangling } from "@morning-start/dsh-context-forge-sdk/contract/classify.mjs";
import { estimateTokens } from "@morning-start/dsh-context-forge-sdk/contract/tokens.mjs";
import { eventText, normalizeText } from "@morning-start/dsh-context-forge-sdk/contract/session-log.mjs";

export const name = "failure-first-extractive";
export const version = 1;

/**
 * v1.10：每算法可调参数（设置页卡片详情页按这份 schema 生成表单；宿主把有效值放进 run 的 input.settings）。
 * 常量名保持与实现里的既有入参一致（maxQuoteChars）；recentUserMessages 是新增的可调项（原硬编码 2）。
 */
export const SETTINGS = Object.freeze([
  Object.freeze({
    key: "maxQuoteChars", label: "引文最长字数", type: "number", integer: true, default: 200, min: 20, max: 2000, step: 10, unit: "字符",
    hint: "每条保留项最多取事件原文的前多少字（逐字截取，不加省略号，仍是原文子串）。",
  }),
  Object.freeze({
    key: "recentUserMessages", label: "保留最近几条真人消息", type: "number", integer: true, default: 2, min: 0, max: 10, step: 1, unit: "条",
    hint: "中段里取最近几条真人 user/message 的原文前缀（新的优先装预算）；0 = 不保留用户消息。",
  }),
]);

/** 取第一个合法的非负整数（显式入参 > settings > 默认）。 */
function pickCount(...candidates) {
  for (const c of candidates) if (Number.isInteger(c) && c >= 0) return c;
  return undefined;
}

/** 取文本最多 max 个码点（**不加省略号** —— 截断结果必须仍是原文子串）。 */
function clipChars(text, max) {
  const chars = [...String(text ?? "")];
  return chars.length <= max ? String(text ?? "") : chars.slice(0, Math.max(1, max)).join("");
}

/**
 * 从事件原文里挑「像错误」的那一行（逐字）；认不出就返回整段的前缀。
 * 先剔掉 PowerShell 的样板行（CategoryInfo / FullyQualifiedErrorId / ~~~）——
 * 实测它们含 "RemoteException" 且排在真错误前面，会抢走引文（真实 seq 104 被抢成
 * "+ CategoryInfo : NotSpecified: ... RemoteException"）。
 */
const BOILERPLATE_RE = /^\+?\s*(CategoryInfo|FullyQualifiedErrorId|~+)/;
const ERROR_LINE_RE = /(error|cannot|can't|could not|failed|failure|not found|no such|denied|refused|invalid|unexpected|traceback|timeout|timed out|already exists|missing|错误|失败)/i;
export function pickQuoteLine(rawText, max = 200) {
  const lines = String(rawText ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const meaningful = lines.filter((line) => !BOILERPLATE_RE.test(line) && !/^\+?\s*~+$/.test(line));
  const hit = meaningful.find((line) => ERROR_LINE_RE.test(line));
  const chosen = hit ?? normalizeText(rawText);
  return clipChars(chosen, max);
}

/**
 * @param {{events: any[], graph?: any|null, episode?: string, budgetTokens?: number, maxQuoteChars?: number, recentUserMessages?: number, settings?: any, now?: number}} input
 * @returns {{algorithm:string, version:number, episode:string, budgetTokens:number, tokensEstimate:number,
 *            items:{seq:number, role:"failure"|"user", reason:string, text:string}[],
 *            dropped:{failures:number[], users:number[], count:number},
 *            stats:{failureCandidates:number, userCandidates:number, kept:number}}}
 */
export function compressSession({ events = [], graph = null, episode = "", budgetTokens = 500, maxQuoteChars = undefined, recentUserMessages = undefined, settings = null, now = Date.now() } = {}) {
  const list = Array.isArray(events) ? events : [];
  const configured = settings && typeof settings === "object" ? settings : {};
  const quoteChars = pickCount(maxQuoteChars, configured.maxQuoteChars) ?? 200;
  const userCount = pickCount(recentUserMessages, configured.recentUserMessages) ?? 2;
  // v1.6：digest.covers = 本次输入事件覆盖的 seq 区间（首尾）。增量 fold 用它声明「我摘了哪一段」。
  const seqs = list.map((ev) => ev?.seq).filter((n) => Number.isInteger(n));
  const covers = seqs.length > 0 ? { startSeq: Math.min(...seqs), endSeq: Math.max(...seqs) } : undefined;
  /** @type {Map<number, any>} */
  const bySeq = new Map();
  for (const ev of list) if (Number.isInteger(ev?.seq)) bySeq.set(ev.seq, ev);

  // ── 1. failure 候选 ─────────────────────────────────────────
  /** @type {{seq:number, role:"failure", reason:string, text:string}[]} */
  const failures = [];
  const seen = new Set();
  for (const edge of Object.values(graph?.edges ?? {})) {
    if (!edge) continue;
    const kind = classifyDangling(edge, { graph, now });
    const isFailure = edge.result === "failure";
    const isDangling = kind === "residue" || kind === "candidate" || kind === "live-unsettled";
    if (!isFailure && !isDangling) continue;
    const ev = edge.evidence ?? {};
    let seq = null;
    for (const candidate of [ev.end, ev.start]) {
      if (Number.isInteger(candidate) && bySeq.has(candidate)) {
        seq = candidate;
        break;
      }
    }
    if (seq === null || seen.has(seq)) continue;
    const raw = eventText(bySeq.get(seq));
    const text = pickQuoteLine(raw, quoteChars);
    if (!text) continue;
    seen.add(seq);
    failures.push({
      seq, role: "failure", reason: isFailure ? `failure:${edge.id ?? "?"}` : `dangling:${kind}:${edge.id ?? "?"}`, text,
      // v1.6：图上的出处（可选）—— 这条失败来自哪条边
      ...(edge.id !== undefined && edge.id !== null && String(edge.id) !== "" ? { ref: { edgeId: String(edge.id) } } : {}),
    });
  }
  failures.sort((a, b) => a.seq - b.seq);

  // ── 2. user 候选（最近两条）─────────────────────────────────
  // 只要**真人**说的：user/message 里混着大量注入（chess-context 热清单、agent-instructions、
  // runtime-context…）。判据与 longmemory 的 isUserMessage 同源：source.kind === 'user'（缺 source 时按 user 算）。
  const isRealUser = (ev) => ev?.type === "user/message" && (ev?.data?.source?.kind ?? "user") === "user";
  const users = (userCount <= 0 ? [] : list
    .filter(isRealUser)
    .slice(-userCount))
    .map((ev) => ({ seq: ev.seq, role: "user", reason: "recent-user", text: pickQuoteLine(eventText(ev), quoteChars) }))
    .filter((item) => item.text && Number.isInteger(item.seq));

  // ── 3. 预算：failure 新的优先，再 user 新的优先 ─────────────
  const render = (items) => items.map((it) => `[seq ${it.seq} · ${it.role}] ${it.text}`).join("\n");
  /** @type {typeof failures} */
  const kept = [];
  const droppedFailures = [];
  const droppedUsers = [];
  const tryAdd = (item, droppedList) => {
    const next = [...kept, item].sort((a, b) => a.seq - b.seq);
    if (estimateTokens(render(next)) <= budgetTokens) kept.push(item);
    else droppedList.push(item.seq);
  };
  for (const item of [...failures].reverse()) tryAdd(item, droppedFailures);
  for (const item of [...users].reverse()) tryAdd(item, droppedUsers);
  kept.sort((a, b) => a.seq - b.seq);
  droppedFailures.sort((a, b) => a - b);
  droppedUsers.sort((a, b) => a - b);

  const tokensEstimate = estimateTokens(render(kept));
  return {
    algorithm: name,
    version,
    episode: String(episode ?? ""),
    budgetTokens,
    tokensEstimate,
    items: kept,
    dropped: { failures: droppedFailures, users: droppedUsers, count: droppedFailures.length + droppedUsers.length },
    stats: { failureCandidates: failures.length, userCandidates: users.length, kept: kept.length },
    ...(covers ? { covers } : {}),
  };
}