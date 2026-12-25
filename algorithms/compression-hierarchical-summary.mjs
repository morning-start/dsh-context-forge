/**
 * algorithms/compression-hierarchical-summary.mjs —— 分层递归摘要（Hierarchical Summary，HS）。
 *
 * 单次压缩摘要在很长的会话里会越压越「薄」：每压一次，上一份摘要又被当成新素材重新压缩。
 * HS 在 structured-handoff 之上维护一棵**摘要树**（存在 provider 会话的 state 里）：
 *   · 每次 compress 产生一个 level 1 节点（覆盖本次替换的 seq 区间，带 items 文本与来源 seq）；
 *   · 同一层节点达到 3 个时，把最早的 3 个交给模型合并成 1 个上层节点（level+1），
 *     保留 children 节点 id 与合并后的 covers 区间；模型不可用时退化为确定性截断拼接；
 *   · 逐层向上合并（最多 4 层）；
 *   · reinject 时把 level 2+ 的上层摘要作为补充注入（slot=compression:hierarchy），
 *     避免更早的阶段被完全抹掉。
 *
 * 摘要树只存摘要文本与来源 id / covers；**原文不在这里**——原始事件仍在会话日志里，
 * 可用 host 工具 context_restore 按 (episode, seq) 取回。
 */
import { compressStructuredHandoff, name as baseName, version as baseVersion, SETTINGS as BASE_SETTINGS } from "./compression-structured-handoff.mjs";

export const name = "hierarchical-summary";
export const version = 1;

const TREE_STATE_KEY = "hierarchical-summary:tree:v1";
const MAX_LEVEL = 4;
const FANOUT = 3;

export const SETTINGS = Object.freeze([
  ...BASE_SETTINGS,
  Object.freeze({
    key: "summaryChars", label: "单个上层节点保留字数", type: "number", integer: true, default: 500, min: 80, max: 4000, step: 20, unit: "字符",
    hint: "每层摘要节点正文最多保留多少字（超出截断；原文仍可用 context_restore 取回）。",
  }),
]);

function clipChars(text, max) {
  const chars = [...String(text ?? "")];
  return chars.length <= max ? String(text ?? "") : chars.slice(0, Math.max(1, max)).join("");
}

function loadTree(context) {
  const value = context?.state?.load?.(TREE_STATE_KEY);
  return Array.isArray(value) ? value.filter((n) => n && typeof n === "object" && typeof n.id === "string") : [];
}

function saveTree(context, tree) {
  try {
    context?.state?.save?.(TREE_STATE_KEY, tree);
  } catch {
    /* state 写失败不影响本次压缩 */
  }
}

function coversOf(input, digest) {
  if (digest?.covers && Number.isInteger(digest.covers.startSeq) && Number.isInteger(digest.covers.endSeq)) return digest.covers;
  const seqs = (Array.isArray(input.events) ? input.events : []).map((e) => e?.seq).filter((n) => Number.isInteger(n));
  return seqs.length > 0 ? { startSeq: Math.min(...seqs), endSeq: Math.max(...seqs) } : null;
}

function digestText(digest, maxChars) {
  const items = Array.isArray(digest?.items) ? digest.items : [];
  return clipChars(items.map((it) => `[${it.role}] ${it.text}`).join("\n"), maxChars);
}

function parseText(text) {
  const raw = String(text ?? "").replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/i, "").trim();
  if (raw === "") return "";
  try {
    const parsed = JSON.parse(raw);
    if (typeof parsed === "string") return parsed.trim();
    if (parsed && typeof parsed.text === "string") return parsed.text.trim();
  } catch {
    /* 不是 JSON：当纯文本用 */
  }
  return raw;
}

async function mergeNodes(nodes, { model, level, summaryChars, now }) {
  const covers = {
    startSeq: Math.min(...nodes.map((n) => Number(n.covers?.startSeq ?? 0))),
    endSeq: Math.max(...nodes.map((n) => Number(n.covers?.endSeq ?? 0))),
  };
  const joined = nodes.map((n, i) => `${i + 1}. [level ${n.level ?? 1} · covers ${n.covers?.startSeq ?? "?"}-${n.covers?.endSeq ?? "?"}] ${n.text}`).join("\n");
  let text = "";
  if (model && typeof model.invoke === "function") {
    try {
      const result = await model.invoke({
        system: [
          "你是一个对话摘要的层级合并器。把下面几段同一条会话的分层摘要合并成一段更短的上层摘要。",
          '只输出一个 JSON 对象：{"text": "<合并后的摘要>"}，不要解释、不要 markdown 代码块。',
          "保留阶段目标、约束、关键决定与未决问题；不要编造这些摘要里没有的新事实；使用中文。",
        ].join("\n"),
        messages: [{ role: "user", content: [{ type: "text", text: `待合并的摘要：\n${joined}` }] }],
        maxTokens: 320,
        temperature: 0.15,
      });
      text = parseText(typeof result === "string" ? result : result?.text ?? "");
    } catch {
      text = "";
    }
  }
  if (!text) text = clipChars(joined, summaryChars);
  const id = `h-l${level}-${covers.startSeq}-${covers.endSeq}`;
  return {
    id,
    level,
    covers,
    text: clipChars(text, summaryChars),
    children: nodes.map((n) => n.id),
    createdAt: now,
  };
}

/**
 * @param {{state?:any, model?:any, settings?:any, now?:()=>number, logger?:any}} context
 */
export function createHierarchicalSummarySession(context = {}) {
  const summaryChars = Number.isInteger(context?.settings?.summaryChars) && context.settings.summaryChars >= 0 ? context.settings.summaryChars : 500;
  const now = typeof context?.now === "function" ? context.now : () => Date.now();
  const model = context?.model ?? null;
  let tree = loadTree(context);

  async function collapse() {
    let changed = false;
    for (let level = 1; level < MAX_LEVEL; level += 1) {
      for (;;) {
        const atLevel = tree.filter((n) => (n.level ?? 1) === level);
        if (atLevel.length < FANOUT) break;
        const group = atLevel.slice(0, FANOUT);
        const parent = await mergeNodes(group, { model, level: level + 1, summaryChars, now: now() });
        const ids = new Set(group.map((n) => n.id));
        tree = [...tree.filter((n) => !ids.has(n.id)), parent];
        changed = true;
      }
    }
    if (changed) saveTree(context, tree);
  }

  return {
    async compress(input = {}) {
      const digest = await compressStructuredHandoff(input);
      const covers = coversOf(input, digest);
      if (covers) {
        const id = `h-l1-${covers.startSeq}-${covers.endSeq}`;
        if (!tree.some((n) => n.id === id)) {
          tree = [...tree, {
            id,
            level: 1,
            covers,
            text: digestText(digest, summaryChars),
            children: [],
            createdAt: now(),
          }];
          saveTree(context, tree);
        }
        await collapse();
      }
      return {
        ...digest,
        stats: {
          ...(digest.stats ?? {}),
          treeNodes: tree.length,
          treeTopLevels: [...new Set(tree.map((n) => n.level ?? 1))].sort((a, b) => b - a),
        },
      };
    },
    reinject() {
      const upper = tree.filter((n) => (n.level ?? 1) >= 2).sort((a, b) => (b.level ?? 1) - (a.level ?? 1) || (b.createdAt ?? 0) - (a.createdAt ?? 0)).slice(0, 2);
      if (upper.length === 0) return [];
      return [{
        slot: "compression:hierarchy",
        kind: "dsh-context-forge",
        form: "hierarchy",
        priority: 3,
        text: [
          `[context-forge · 分层摘要 · ${baseName} v${baseVersion}] 下面是更早阶段的摘要（原文可用 context_restore 按 episode/seq 取回）：`,
          ...upper.map((n) => `- [level ${n.level} · covers ${n.covers?.startSeq}-${n.covers?.endSeq}] ${n.text}`),
        ].join("\n"),
      }];
    },
    refresh() {
      tree = loadTree(context);
      return { ok: true, nodes: tree.length };
    },
    dispose() {
      saveTree(context, tree);
    },
  };
}

export default { createHierarchicalSummarySession, name, version, SETTINGS };
