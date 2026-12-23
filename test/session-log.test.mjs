import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

import {
  normalizeText,
  eventText,
  eventTextsBySeq,
  readSessionLog,
  scanFrames,
  logTextBySeq,
  findSessionLog,
} from "@morning-start/dsh-context-forge-core/contract/session-log.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");
const fixtureRoot = path.join(repoRoot, "packages", "core", "contract", "fixtures");
const fx3 = "session-cfaf2ba1-034c-44e0-9e14-5e723c6c13cd";

test("归一化：去 ANSI + 空白折叠 + trim（与长记忆仓 clipQuote 同口径）", () => {
  assert.equal(normalizeText("  a\r\n\tb \u001b[31mred\u001b[0m  "), "a b red");
  assert.equal(normalizeText(undefined), "");
});

test("事件文本两种形状都认：data.content 与 data.message.content", () => {
  assert.equal(eventText({ data: { content: [{ type: "text", text: "用户说" }] } }), "用户说");
  assert.equal(eventText({ data: { message: { content: [{ type: "text", text: "工具输出" }] } } }), "工具输出");
  assert.equal(eventText({ data: { text: "兜底" } }), "兜底");
  assert.equal(eventText({}), "");
});

test("tool/call 事件：arguments 也算事件原文（v1.7-b；事实 claim 的版本字面量引用它）", () => {
  const call = { type: "tool/call", seq: 2, data: { name: "bash", arguments: JSON.stringify({ command: "npm view dsh-gokifu-compact@1.16.0" }) } };
  const text = normalizeText(eventText(call));
  assert.ok(text.includes("dsh-gokifu-compact@1.16.0"), text);
  assert.ok(text.includes('npm view dsh-gokifu-compact@1.16.0'), "解析后的 command 也收（转义时它不是 JSON 原文的子串）");
  // 有转义的命令：解析后的串在原文里被转义，必须靠第二段才找得到
  const escaped = { type: "tool/call", seq: 3, data: { name: "bash", arguments: JSON.stringify({ command: 'echo "hi" && exit 0' }) } };
  assert.ok(eventText(escaped).includes('echo "hi" && exit 0'), eventText(escaped));
  // arguments 不是 JSON 字符串：原样当文本
  assert.equal(eventText({ type: "tool/call", data: { arguments: "plain-args" } }), "plain-args");
  // 非 tool/call 事件不因此多出文本
  assert.equal(eventText({ type: "tool/result", data: { arguments: "should-not-count" } }), "");
});

test("读夹具日志：header + 事件 seq 2995 的文本与图节点一致", () => {
  const file = path.join(fixtureRoot, "sessions", fx3, "session.v4.jsonl.zstd");
  const log = readSessionLog(file);
  assert.ok(log);
  assert.equal(log.header.version, 4);
  assert.equal(log.badLines, 0);
  assert.equal(log.truncated, false);
  const ev = log.events.find((e) => e.seq === 2995);
  assert.ok(ev);
  assert.equal(ev.type, "user/message");
  const graph = JSON.parse(fs.readFileSync(path.join(fixtureRoot, "sessions", fx3, "graph.json"), "utf8"));
  assert.equal(normalizeText(eventText(ev)), normalizeText(graph.nodes.n1.text));
});

test("多帧拼接：两帧都能读出来（zstdDecompressSync 整文件只解首帧，所以必须逐帧）", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zstd-frames-"));
  const file = path.join(dir, "two.zstd");
  const f1 = zlib.zstdCompressSync(Buffer.from(`${JSON.stringify({ type: "session", version: 4, id: "s" })}\n`));
  const f2 = zlib.zstdCompressSync(
    Buffer.from(`${JSON.stringify({ type: "user/message", seq: 1, time: 1, data: { content: "hello" } })}\n`),
  );
  fs.writeFileSync(file, Buffer.concat([f1, f2]));
  const log = readSessionLog(file);
  assert.equal(log.events.length, 1);
  assert.equal(log.events[0].seq, 1);
  assert.equal(scanFrames(fs.readFileSync(file)).frames.length, 2);
});

test("坏尾不抛：截断的最后一帧只丢该帧，前缀照常返回", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zstd-trunc-"));
  const file = path.join(dir, "trunc.zstd");
  const f1 = zlib.zstdCompressSync(Buffer.from(`${JSON.stringify({ type: "session", version: 4, id: "s" })}\n`));
  const f2 = zlib.zstdCompressSync(Buffer.from(`${JSON.stringify({ type: "user/message", seq: 1, time: 1, data: { content: "hello" } })}\n`));
  fs.writeFileSync(file, Buffer.concat([f1, f2.subarray(0, 6)]));
  const log = readSessionLog(file);
  assert.ok(log, "坏尾不应整份失败");
  assert.equal(log.truncated, true);
  assert.equal(log.events.length, 0);
});

test("坏行计数不抛", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zstd-badline-"));
  const file = path.join(dir, "bad.zstd");
  const body = [
    JSON.stringify({ type: "session", version: 4, id: "s" }),
    JSON.stringify({ type: "user/message", seq: 1, time: 1, data: { content: "ok" } }),
    "{broken json",
  ].join("\n");
  fs.writeFileSync(file, zlib.zstdCompressSync(Buffer.from(body)));
  const log = readSessionLog(file);
  assert.equal(log.events.length, 1);
  assert.equal(log.badLines, 1);
});

test("findSessionLog：夹具原地找得到；不存在的会话返回 null", () => {
  assert.ok(findSessionLog(fixtureRoot, fx3));
  assert.equal(findSessionLog(fixtureRoot, "session-95bf65d4-32fe-4d88-8c43-7d39d6b37bf4"), null);
});

test("logTextBySeq：seq → 归一化文本", () => {
  const map = logTextBySeq(path.join(fixtureRoot, "sessions", fx3, "session.v4.jsonl.zstd"));
  assert.equal(map.has(2995), true);
  assert.match(map.get(2995), /^这是需要的字段，你看一下。/);
});

test("eventTextsBySeq：tool/result 并入同一次调用（按 callId/toolCallId 对上的）arguments；不跨调用；assistant tool-call 块也算", () => {
  const events = [
    { type: "tool/call", seq: 2, data: { callId: "c1", name: "bash", arguments: JSON.stringify({ command: "pnpm add yaml@1.16.0" }) } },
    { type: "tool/result", seq: 3, data: { toolCallId: "c1", message: { role: "tool", content: [{ type: "text", text: "[exit code: 0]" }] } } },
    { type: "tool/result", seq: 4, data: { toolCallId: "c2", message: { role: "tool", content: [{ type: "text", text: "[exit code: 0]" }] } } },
  ];
  const map = eventTextsBySeq(events);
  assert.ok(map.get(3).includes("yaml@1.16.0"), map.get(3));
  assert.ok(!map.get(4).includes("yaml@1.16.0"), "c2 没对上调用，不得串用 c1 的参数");
  const am = { type: "assistant/message", seq: 9, data: { message: { content: [{ type: "tool-call", id: "c3", name: "bash", arguments: JSON.stringify({ command: "pnpm add yaml@1.17.6" }) }] } } };
  assert.ok(eventTextsBySeq([am]).get(9).includes("yaml@1.17.6"));
});
