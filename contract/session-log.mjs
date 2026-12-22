/**
 * contract/session-log.mjs —— 读 DSH 会话日志（拼接式 zstd + JSONL）的最小实现。
 *
 * 为什么需要它：真实 claim 的 `support.seq` 是**会话事件 seq**、`support.quote` 是事件消息文本的
 * 归一化子串（见 `longmemory:src/rooms/claim.mjs:155-159` 的 clipQuote 与 `docs/数据契约.md` §1）。
 * 只拿棋谱当裁判会把 6/8 条真实 claim 误判成失败（台账 memory-claims 条目 1）。
 *
 * 帧扫描是从 `longmemory:src/rooms/logread.mjs:79-136` **移植**的最小实现
 * （`zlib.zstdDecompressSync` 整文件只解首帧，必须逐帧定位）。只保留本仓用得到的：
 * 定位帧 → 逐帧解 → 拆 JSONL → 取事件。坏尾不抛（返回已解前缀 + truncated），坏行计数不抛。
 */
import fs from "node:fs";
import zlib from "node:zlib";
import path from "node:path";

const ZSTD_MAGIC = 0xfd2fb528;

/**
 * 只定位完整帧的字节区间，不解压。
 * @param {Buffer} buf
 * @returns {{frames: {start:number, end:number}[], tornStart?: number}}
 */
export function scanFrames(buf) {
  const frames = [];
  let offset = 0;
  while (offset < buf.length) {
    const start = offset;
    if (buf.length - offset < 4) return { frames, tornStart: start };
    if (buf.readUInt32LE(offset) !== ZSTD_MAGIC) throw new Error(`logread: invalid frame magic at byte ${offset}`);
    offset += 4;
    if (offset === buf.length) return { frames, tornStart: start };

    const descriptor = buf.readUInt8(offset);
    offset += 1;
    if ((descriptor & 0b00011000) !== 0) throw new Error(`logread: reserved frame-header bit at byte ${offset - 1}`);
    const contentSizeFlag = descriptor >>> 6;
    const singleSegment = (descriptor & 0b00100000) !== 0;
    const checksum = (descriptor & 0b00000100) !== 0;
    const dictionaryFlag = descriptor & 0b00000011;
    const dictionaryBytes = dictionaryFlag === 3 ? 4 : dictionaryFlag;
    const contentSizeBytes = contentSizeFlag === 0 ? (singleSegment ? 1 : 0) : 1 << contentSizeFlag;
    const restHeaderBytes = (singleSegment ? 0 : 1) + dictionaryBytes + contentSizeBytes;
    if (buf.length - offset < restHeaderBytes) return { frames, tornStart: start };
    offset += restHeaderBytes;

    for (;;) {
      if (buf.length - offset < 3) return { frames, tornStart: start };
      const blockHeader = buf.readUIntLE(offset, 3);
      offset += 3;
      const lastBlock = (blockHeader & 1) !== 0;
      const blockType = (blockHeader >>> 1) & 0b11;
      const blockSize = blockHeader >>> 3;
      if (blockType === 3) throw new Error(`logread: reserved block type at byte ${offset - 3}`);
      const payloadBytes = blockType === 1 ? 1 : blockSize;
      if (buf.length - offset < payloadBytes) return { frames, tornStart: start };
      offset += payloadBytes;
      if (lastBlock) break;
    }
    if (checksum) {
      if (buf.length - offset < 4) return { frames, tornStart: start };
      offset += 4;
    }
    frames.push({ start, end: offset });
  }
  return { frames };
}

/**
 * 读日志文件 → {header, events:[{type,seq,time,data}], truncated, badLines}。
 * 坏尾/坏行不抛；文件不存在或连一帧都解不出 → 返回 null（调用方报 log-missing）。
 * @param {string} file
 */
export function readSessionLog(file) {
  let buf;
  try {
    buf = fs.readFileSync(file);
  } catch {
    return null;
  }
  let ranges;
  try {
    ranges = scanFrames(buf);
  } catch {
    return null;
  }
  const chunks = [];
  let truncated = ranges.tornStart !== undefined;
  for (let i = 0; i < ranges.frames.length; i += 1) {
    const { start, end } = ranges.frames[i];
    try {
      chunks.push(zlib.zstdDecompressSync(buf.subarray(start, end)));
    } catch {
      if (i === ranges.frames.length - 1) {
        truncated = true;
        break;
      }
      return null;
    }
  }
  const text = Buffer.concat(chunks).toString("utf8");
  let header = null;
  const events = [];
  let badLines = 0;
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === "") continue;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      badLines += 1;
      continue;
    }
    if (!obj || typeof obj !== "object") {
      badLines += 1;
      continue;
    }
    if (header === null && obj.type === "session") {
      header = obj;
      continue;
    }
    if (!Number.isInteger(obj.seq)) {
      badLines += 1;
      continue;
    }
    events.push({ type: obj.type, seq: obj.seq, time: obj.time, data: obj.data });
  }
  return { header, events, truncated, badLines, frameCount: ranges.frames.length };
}

/**
 * 归一化：去 ANSI + 空白折叠 + trim。与长记忆仓 `clipQuote` 的口径一致
 * （`longmemory:src/rooms/claim.mjs:155-159`；去 ANSI 来自 `stripAnsi` 同文件）。
 * @param {unknown} value
 * @returns {string}
 */
export function normalizeText(value) {
  return String(value ?? "")
    .replace(/\u001b\[[0-9;]*[A-Za-z]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * 一条事件的消息文本。真实数据里两种形状都出现过：
 *   · `user/message`  → `data.content`（数组，元素 {type,text} 或字符串）
 *   · `tool/result` / `agent/message` → `data.message.content`
 * 都没有时退回 `data.text` / 空串。
 * @param {any} event
 * @returns {string}
 */
export function eventText(event) {
  const data = event?.data ?? {};
  const content = data?.message?.content ?? data?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === "string" ? part : typeof part?.text === "string" ? part.text : ""))
      .filter(Boolean)
      .join(" ");
  }
  if (typeof data?.text === "string") return data.text;
  return "";
}

/**
 * 把日志读成 `seq → 归一化消息文本`。
 * @param {string} file
 * @returns {Map<number,string>|null}
 */
export function logTextBySeq(file) {
  const log = readSessionLog(file);
  if (!log) return null;
  const map = new Map();
  for (const event of log.events) map.set(event.seq, normalizeText(eventText(event)));
  return map;
}

/**
 * 找一个会话的日志文件。两处布局：
 *   1. 夹具/同目录：`<graphRoot>/sessions/<sid>/session.v4.jsonl.zstd`
 *   2. 真机：`<DSH_HOME>/sessions/<scope>/<sid>/session.v4.jsonl.zstd`
 * @param {string} graphRoot
 * @param {string} sid 会话目录名（可能是 `session-…` 或裸 uuid）
 * @returns {string|null}
 */
export function findSessionLog(graphRoot, sid) {
  const direct = path.join(graphRoot, "sessions", sid, "session.v4.jsonl.zstd");
  if (fs.existsSync(direct)) return direct;
  const dshHome = path.dirname(path.resolve(graphRoot));
  const scopesDir = path.join(dshHome, "sessions");
  let scopes;
  try {
    scopes = fs.readdirSync(scopesDir);
  } catch {
    return null;
  }
  for (const scope of scopes) {
    const candidate = path.join(scopesDir, scope, sid, "session.v4.jsonl.zstd");
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}