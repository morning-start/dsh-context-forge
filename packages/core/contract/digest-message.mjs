/**
 * contract/digest-message.mjs —— 把压缩算法的 digest 变成**一条可注入的消息**（D-101 替换式用）。
 *
 * 形状与长记忆仓的 makeUserMessageFallback 对齐（createUserMessage = {...input, role:'user', id}）：
 *   { role: "user", id, content: [{type:"text", text}], source: { kind, form:"digest", algorithm, algorithmVersion, episode, digestHash, kept, dropped } }
 *
 * 文本格式（逐字，来自 digest.items；每个 item.text 已过 verifyDigest）：
 *   <auto-digest alg="failure-first-extractive" v="1" episode="ep-02cd0466" kept="7" dropped="0" hash="a1b2c3d4e5f60718">
 *   [seq 14 · user] 这个服务要上生产了…
 *   [seq 67 · failure] INFO: Could not find files for the given pattern(s).
 *   </auto-digest>
 *
 * `source.digestHash` 是幂等键：messages 里已有同 hash 的 digest 就不再注入（见 hasDigestMessage）。
 */
import { createHash, randomUUID } from "node:crypto";

/** digest 消息 source.kind 的当前值（2026-12-23 项目改名：dsh-compress-memory-container → dsh-context-forge）。 */
export const DIGEST_SOURCE_KIND = "dsh-context-forge";
/** 改名前的 source.kind：已落盘的旧 digest 仍按 digest 认（只读兼容，不再新写）。 */
export const LEGACY_DIGEST_SOURCE_KINDS = Object.freeze(["compress-memory-container"]);

/** @param {any} kind */
function isOwnDigestKind(kind) {
  return kind === DIGEST_SOURCE_KIND || LEGACY_DIGEST_SOURCE_KINDS.includes(kind);
}

/** @param {string} text */
export function digestHash(text) {
  return createHash("sha256").update(String(text ?? ""), "utf8").digest("hex").slice(0, 16);
}

/** @param {any} digest */
export function renderDigestText(digest) {
  const items = Array.isArray(digest?.items) ? digest.items : [];
  const c = digest?.covers;
  // v1.6：有 covers 就在头里给模型一句「我摘了哪段 seq」（可回查）；没有就不写（旧 digest 文本不变）。
  const coversAttr = c && Number.isInteger(c.startSeq) && Number.isInteger(c.endSeq) ? ` covers="${c.startSeq}-${c.endSeq}"` : "";
  const lines = [
    `<auto-digest alg="${digest?.algorithm ?? "?"}" v="${digest?.version ?? "?"}" episode="${digest?.episode ?? ""}" kept="${items.length}" dropped="${digest?.dropped?.count ?? 0}"${coversAttr}>`,
  ];
  for (const it of items) lines.push(`[seq ${it.seq} · ${it.role}] ${it.text}`);
  lines.push("</auto-digest>");
  return lines.join("\n");
}

/**
 * @param {any} digest 已过 validateDigest + verifyDigest 的输出
 * @param {{id?: string}} [opts]
 * @returns {{role:"user", id:string, content:{type:"text", text:string}[], source:any}}
 */
export function renderDigestMessage(digest, { id } = {}) {
  const text = renderDigestText(digest);
  const hash = digestHash(text);
  return {
    role: "user",
    id: id ?? randomUUID(),
    content: [{ type: "text", text }],
    source: {
      kind: DIGEST_SOURCE_KIND,
      form: "digest",
      algorithm: digest?.algorithm ?? "?",
      algorithmVersion: digest?.version ?? null,
      episode: digest?.episode ?? "",
      digestHash: hash,
      kept: Array.isArray(digest?.items) ? digest.items.length : 0,
      dropped: digest?.dropped?.count ?? 0,
      ...(digest?.covers && Number.isInteger(digest.covers.startSeq) && Number.isInteger(digest.covers.endSeq) ? { covers: { startSeq: digest.covers.startSeq, endSeq: digest.covers.endSeq } } : {}),
    },
  };
}

/**
 * 这一条是不是我们容器产出的 digest 消息（增量 fold 时把头部连续的 digest 当「已折叠边界」保护）。
 * @param {any} message
 */
export function isDigestMessage(message) {
  return !!(message && typeof message === "object" && message.source && isOwnDigestKind(message.source.kind) && message.source.form === "digest");
}

/**
 * 幂等：这批 messages 里是否已经有一条同 hash 的 digest（或同 kind/form）。
 * @param {any[]} messages
 * @param {string} hash
 */
export function hasDigestMessage(messages, hash) {
  if (!Array.isArray(messages)) return false;
  return messages.some((m) => m && typeof m === "object" && m.source && isOwnDigestKind(m.source.kind) && m.source.form === "digest" && m.source.digestHash === hash);
}
