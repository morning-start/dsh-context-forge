import test from "node:test";
import assert from "node:assert/strict";

import { compressSession, pickQuoteLine, name as COMP_NAME } from "../algorithms/compression-failure-first.mjs";
import { recall, tokenize, name as MEM_NAME } from "../algorithms/memory-lexical.mjs";
import { recallRuleRecency, claimOccurredAt } from "../algorithms/memory-rule-recency.mjs";
import { validateDigest, validateRecall, verifyDigest, validate } from "@morning-start/dsh-context-forge-sdk/contract/validate.mjs";
import { BUILTIN, DEFAULT_COMPRESSION, DEFAULT_MEMORY, REGISTRY } from "../algorithms/index.mjs";
import { checkExtractionConformance } from "@morning-start/dsh-context-forge-sdk/contract/conformance.mjs";

const ev = (seq, type, text, extra = {}) => ({ type, seq, time: seq, data: extra.data ?? (type === "user/message" ? { content: [{ type: "text", text }], ...(extra.kind ? { source: { kind: extra.kind } } : {}) } : { message: { content: [{ type: "text", text }] } }) });

function graphWith(edges) {
  const nodes = { n1: { id: "n1", kind: "user", seq: 1 } };
  const map = {};
  edges.forEach((e, i) => {
    map[`e${i + 1}`] = { id: `e${i + 1}`, from: "n1", to: null, result: e.result ?? "failure", ts: 1, evidence: { start: e.start ?? 1, end: e.end ?? e.seq }, ...(e.errorSnippet ? { errorSnippet: e.errorSnippet } : {}) };
  });
  return { version: 1, nodes, edges: map };
}

test("内置注册表：两类各有算法，默认是 recommended 的 GFC + HR", () => {
  assert.equal(COMP_NAME, "failure-first-extractive");
  assert.equal(MEM_NAME, "lexical-claim-recall");
  assert.equal(DEFAULT_COMPRESSION.id, "goal-failure-constraint");
  assert.equal(DEFAULT_MEMORY.id, "semantic-hybrid-recall");
  assert.equal(BUILTIN.compression.length, 8);
  assert.equal(BUILTIN.memory.length, 5);
  assert.deepEqual(BUILTIN.compression.map((d) => d.id).sort(), [
    "failure-first-extractive",
    "goal-and-recent-decisions",
    "goal-failure-constraint",
    "hierarchical-summary",
    "observation-masking",
    "structured-handoff",
    "tool-output-compact",
    "user-constraint-first",
  ]);
  assert.deepEqual(BUILTIN.memory.map((d) => d.id).sort(), [
    "lexical-claim-recall",
    "lexical-graph-recall",
    "multi-evidence-recall",
    "rule-recency-recall",
    "semantic-hybrid-recall",
  ]);
});

test("pickQuoteLine：跳过 PowerShell 样板行，取真正的错误行", () => {
  const raw = "[stderr]\r\nuv : Using CPython 3.12\r\n+ CategoryInfo          : NotSpecified: (Using ...) [], RemoteException\r\n+ FullyQualifiedErrorId : NativeCommandError\r\nerror: Failed to download `x`\r\n[exit code: 1]";
  assert.equal(pickQuoteLine(raw), "error: Failed to download `x`");
  assert.equal(pickQuoteLine("all good\nno problems here", 10), "all good n");
});

test("压缩：只要真人 user 消息；注入（chess-context 等）不算 user", () => {
  const events = [
    ev(1, "user/message", "真实用户的目标约束：不要动 app/"),
    ev(2, "user/message", "LEARNED (5 failed attempts):", { kind: "chess-context" }),
    ev(3, "tool/result", "boom\nerror: real failure\n[exit code: 1]"),
    ev(4, "user/message", "真实用户的第二条：README 也要更新"),
  ];
  const graph = graphWith([{ seq: 3 }]);
  const d = compressSession({ events, graph, episode: "ep-abcdefgh", budgetTokens: 500 });
  const roles = d.items.map((i) => i.role);
  assert.deepEqual(roles.sort(), ["failure", "user", "user"]);
  assert.equal(d.items.some((i) => i.seq === 2), false, "注入消息不许进 user 摘要");
  assert.equal(d.items.find((i) => i.role === "failure").text, "error: real failure");
  assert.equal(validateDigest(d).ok, true);
  assert.equal(verifyDigest(d, { events }).ok, true);
});

test("压缩：预算不够先保 failure，丢掉的进 dropped 不静默", () => {
  const events = [ev(1, "user/message", "很长的用户消息 ".repeat(40)), ev(2, "tool/result", "error: a".repeat(5)), ev(3, "tool/result", "error: b".repeat(5))];
  const graph = graphWith([{ seq: 2 }, { seq: 3 }]);
  const roomy = compressSession({ events, graph, episode: "ep-abcdefgh", budgetTokens: 500 });
  assert.equal(roomy.items.length, 3);
  const tight = compressSession({ events, graph, episode: "ep-abcdefgh", budgetTokens: 60 });
  assert.ok(tight.tokensEstimate <= 60);
  assert.equal(tight.items.every((i) => i.role === "failure"), true);
  assert.equal(tight.items.length + tight.dropped.failures.length + tight.dropped.users.length, 3 - 1 + 1, "每条候选要么被保留要么被记为丢弃");
  assert.equal(tight.dropped.users.includes(1), true);
  assert.equal(tight.dropped.count, tight.dropped.failures.length + tight.dropped.users.length);
  assert.equal(validateDigest(tight).ok, true);
});

test("verifyDigest：改一个字 / 不存在的 seq 都要红", () => {
  const events = [ev(1, "user/message", "真实用户的话")];
  const d = compressSession({ events, graph: graphWith([]), episode: "ep-abcdefgh" });
  assert.equal(d.items.length, 1);
  const tampered = structuredClone(d);
  tampered.items[0].text = "真实用户的话！";
  const r1 = verifyDigest(tampered, { events });
  assert.equal(r1.ok, false);
  assert.equal(r1.errors[0].code, "digest/quote");
  const badSeq = structuredClone(d);
  badSeq.items[0].seq = 999;
  assert.equal(verifyDigest(badSeq, { events }).errors[0].code, "digest/source");
});

test("validateDigest 拒绝坏形状", () => {
  assert.equal(validateDigest({}).ok, false);
  assert.equal(validate("digest", { episode: "ep-abcdefgh", items: [], budgetTokens: 10, tokensEstimate: 99, dropped: { failures: [], users: [] } }).errors[0].code, "digest/budget");
  assert.equal(validate("unknown-shape", {}).errors[0].code, "contract/unknown-shape");
});

const claims = [
  { id: "c1", kind: "antipattern", scopeKey: "w:e:/a", state: "observed", text: "error: Failed to download uv package", support: [{ episode: "ep-aaaaaaa1", seq: 104, quote: "error: Failed to download uv package" }] },
  { id: "c2", kind: "antipattern", scopeKey: "w:e:/a", state: "observed", text: "Failed to download something else in another project", support: [{ episode: "ep-aaaaaaa1", seq: 67, quote: "Failed to download something else in another project" }] },
  { id: "c3", kind: "preference", scopeKey: "w:e:/b", state: "observed", text: "下载失败时不要重试网络", support: [{ episode: "ep-bbbbbbb2", seq: 14, quote: "下载失败时不要重试网络" }] },
  { id: "c4", kind: "antipattern", scopeKey: "w:e:/a", state: "invalidated", text: "error: Failed to download uv package (已被推翻)", support: [{ episode: "ep-aaaaaaa1", seq: 105, quote: "error: Failed to download uv package (已被推翻)" }] },
];

test("词面召回：作用域严格相等，跨域一条都不许进；invalidated 不召回", () => {
  const r = recall({ claims, query: "Failed to download 下载失败", scopeKey: "w:e:/a" });
  const ids = r.hits.map((h) => h.claimId);
  assert.equal(ids.includes("c3"), false, "跨作用域泄漏");
  assert.equal(ids.includes("c4"), false, "被遮蔽的记忆不许召回");
  assert.equal(ids.includes("c1"), true);
  assert.equal(r.hits[0].cite.episode, "ep-aaaaaaa1");
  assert.equal(validateRecall(r).ok, true, JSON.stringify(validateRecall(r).errors));
});

test("词面召回：antipattern 有加权，引用与分数合形；中文按 2-gram 分词", () => {
  assert.deepEqual(tokenize("下载失败 uv"), ["uv", "下载", "载失", "失败"]);
  const r = recall({ claims, query: "uv download", scopeKey: "w:e:/a" });
  assert.equal(r.hits[0].claimId, "c1");
  assert.ok(r.hits[0].score > 0);
  const kinds = recall({ claims, query: "uv", scopeKey: "w:e:/a" });
  assert.equal(kinds.hits[0].kind, "antipattern");
});

test("词面召回：不传 scope 时不过滤；空查询不命中也不报错；预算装不下就记 dropped", () => {
  const all = recall({ claims, query: "Failed to download 下载失败", scopeKey: null });
  assert.equal(all.hits.some((h) => h.claimId === "c3"), true);
  const empty = recall({ claims, query: "zzzz-nothing-matches", scopeKey: "w:e:/a" });
  assert.equal(empty.hits.length, 0);
  assert.equal(empty.matched, 0);
  assert.equal(validateRecall(empty).ok, true);
  const tight = recall({ claims, query: "Failed to download uv", scopeKey: "w:e:/a", budgetTokens: 12 });
  assert.ok(tight.tokensEstimate <= 12);
  assert.ok(tight.dropped.count > 0);
  assert.equal(tight.hits.length + tight.dropped.count, tight.matched);
});

test("validateRecall 拒绝坏 cite / 坏 kind", () => {
  const r = recall({ claims, query: "uv", scopeKey: "w:e:/a" });
  const badKind = structuredClone(r);
  badKind.hits[0].kind = "memory";
  assert.ok(validateRecall(badKind).errors.some((e) => e.code === "recall/hit"));
  const badCite = structuredClone(r);
  badCite.hits[0].cite.episode = "not-episode";
  assert.ok(validateRecall(badCite).errors.some((e) => e.code === "recall/cite"));
});
test("v1.6 digest：covers = 输入事件 seq 区间；failure 项带 ref.edgeId；user 项不带 ref", async () => {
  const { compressUserConstraintFirst } = await import("../algorithms/compression-user-constraint-first.mjs");
  const events = [
    ev(3, "user/message", "真实用户的目标约束：不要动 app/"),
    ev(10, "tool/result", "boom\nerror: real failure\n[exit code: 1]"),
  ];
  const graph = graphWith([{ seq: 10 }]);
  const d = compressSession({ events, graph, episode: "ep-abcdefgh", budgetTokens: 500 });
  assert.deepEqual(d.covers, { startSeq: 3, endSeq: 10 });
  assert.equal(validateDigest(d).ok, true, JSON.stringify(validateDigest(d).errors));
  assert.equal(verifyDigest(d, { events }).ok, true);
  const failure = d.items.find((i) => i.role === "failure");
  assert.deepEqual(failure.ref, { edgeId: "e1" }, "失败项指回图上的边");
  assert.equal(d.items.find((i) => i.role === "user").ref, undefined, "user 项没有图引用");
  const u = compressUserConstraintFirst({ events, graph: null, episode: "ep-abcdefgh", budgetTokens: 500 });
  assert.deepEqual(u.covers, { startSeq: 3, endSeq: 10 }, "UCF 也声明 covers");
  assert.equal(validateDigest(u).ok, true);
  assert.equal(compressSession({ events: [], graph: graphWith([]), episode: "ep-abcdefgh" }).covers, undefined, "空输入不硬造 covers");
});

test("validateDigest v1.6：covers 形状/范围；item.seq 出界 → digest/coverage；ref 坏形状 → digest/ref", () => {
  const base = {
    algorithm: "failure-first-extractive", version: 1, episode: "ep-abcdefgh", budgetTokens: 100, tokensEstimate: 10,
    items: [{ seq: 5, role: "user", text: "x", reason: "r" }],
    dropped: { failures: [], users: [], count: 0 },
  };
  assert.equal(validateDigest(base).ok, true, "没 covers 照旧通过（可选字段，旧提供方兼容）");
  assert.equal(validateDigest({ ...base, covers: { startSeq: 1, endSeq: 9 } }).ok, true);
  assert.ok(validateDigest({ ...base, covers: { startSeq: 9, endSeq: 1 } }).errors.some((e) => e.code === "digest/coverage"), "start>end");
  assert.ok(validateDigest({ ...base, covers: { startSeq: 6, endSeq: 9 } }).errors.some((e) => e.code === "digest/coverage" && /outside/.test(e.message)), "item.seq 在 covers 之外");
  assert.equal(validateDigest({ ...base, covers: { startSeq: 1.5, endSeq: 9 } }).errors[0].code, "digest/coverage");
  assert.equal(validateDigest({ ...base, covers: [1, 9] }).errors[0].code, "digest/coverage");
  for (const ref of [{ edgeId: "e1" }, { nodeId: "n1" }, { edgeId: "e1", nodeId: "n1" }]) {
    assert.equal(validateDigest({ ...base, items: [{ ...base.items[0], ref }] }).ok, true, JSON.stringify(ref));
  }
  for (const ref of [{}, { edgeId: "" }, { edgeId: 5 }, { nodeId: "  " }, { foo: "x" }, { edgeId: "e1", nodeId: 2 }]) {
    assert.ok(validateDigest({ ...base, items: [{ ...base.items[0], ref }] }).errors.some((e) => e.code === "digest/ref"), JSON.stringify(ref));
  }
});

test("validateDigest v1.6-b：role 扩成六类；retention 形状/计数对账/required≥1", () => {
  const base = {
    algorithm: "x", version: 1, episode: "ep-abcdefgh", budgetTokens: 100, tokensEstimate: 10,
    items: [{ seq: 1, role: "goal", text: "g", reason: "r" }, { seq: 2, role: "constraint", text: "c", reason: "r" }],
    dropped: { failures: [], users: [], count: 0 },
  };
  assert.equal(validateDigest(base).ok, true, JSON.stringify(validateDigest(base).errors));
  for (const role of ["goal", "constraint", "failure", "unverified", "decision", "user"]) {
    assert.equal(validateDigest({ ...base, items: [{ seq: 1, role, text: "t", reason: "r" }] }).ok, true, role);
  }
  assert.ok(validateDigest({ ...base, items: [{ seq: 1, role: "summary", text: "t", reason: "r" }] }).errors.some((e) => e.code === "digest/item"));
  const good = { ...base, retention: { required: ["goal", "constraint"], counts: { goal: 1, constraint: 1 } } };
  assert.equal(validateDigest(good).ok, true, JSON.stringify(validateDigest(good).errors));
  const badCount = validateDigest({ ...base, retention: { required: ["goal"], counts: { goal: 2, constraint: 1 } } });
  assert.ok(badCount.errors.some((e) => e.code === "digest/retention"));
  const zero = validateDigest({ ...base, retention: { required: ["goal", "failure"], counts: { goal: 1, constraint: 1 } } });
  assert.ok(zero.errors.some((e) => e.code === "digest/retention" && /count 0/.test(e.message)), JSON.stringify(zero.errors));
  assert.ok(validateDigest({ ...base, retention: { required: "goal", counts: {} } }).errors.some((e) => e.code === "digest/retention"));
  assert.ok(validateDigest({ ...base, retention: { required: ["nope"], counts: {} } }).errors.some((e) => e.code === "digest/retention"));
  assert.ok(validateDigest({ ...base, retention: { required: ["goal"], counts: { goal: 1, bogus: 0 } } }).errors.some((e) => e.code === "digest/retention"));
});

test("validateDigest v1.6-c：digest.mode 枚举；extractive 禁 quoted:false；verifyDigest 对 generative 只查 quoted:true", () => {
  const events = [ev(1, "user/message", "真实用户目标：不要动 app/"), ev(2, "tool/result", "boom\nerror: real failure\n[exit code: 1]")];
  const base = { algorithm: "x", version: 1, episode: "ep-abcdefgh", budgetTokens: 100, tokensEstimate: 10, items: [{ seq: 1, role: "user", text: "真实用户目标", reason: "r" }], dropped: { failures: [], users: [], count: 0 } };
  assert.equal(validateDigest({ ...base, mode: "extractive" }).ok, true);
  assert.equal(validateDigest({ ...base, mode: "generative" }).ok, true);
  assert.ok(validateDigest({ ...base, mode: "hybrid" }).errors.some((e) => e.code === "digest/mode"));
  assert.ok(validateDigest({ ...base, items: [{ ...base.items[0], quoted: "yes" }] }).errors.some((e) => e.code === "digest/item"));
  assert.ok(validateDigest({ ...base, items: [{ ...base.items[0], quoted: false }] }).errors.some((e) => e.code === "digest/item"), "extractive 不允许 quoted:false");
  const gen = { ...base, mode: "generative", items: [{ seq: 1, role: "user", text: "概括句：用户要求别动 app", reason: "summary", quoted: false }] };
  assert.equal(validateDigest(gen).ok, true, JSON.stringify(validateDigest(gen).errors));
  assert.equal(verifyDigest(gen, { events }).ok, true, "generative 概括句不要求逐字（seq 存在即可）");
  assert.ok(verifyDigest({ ...gen, items: [{ ...gen.items[0], quoted: true }] }, { events }).errors.some((e) => e.code === "digest/quote"), "标了 quoted:true 就必须逐字");
  assert.ok(verifyDigest({ ...gen, items: [{ ...gen.items[0], seq: 999 }] }, { events }).errors.some((e) => e.code === "digest/source"), "seq 必须存在");
  assert.ok(verifyDigest({ ...base, items: [{ ...base.items[0], quoted: true }] }, { events }).ok, "extractive 的引文照旧逐字通过");
});

test("写侧内置 v1.7-b：user-constraint-extractive —— 只从真人 user 抽约束句；硬→rule / 软→preference；注入不算；逐字", async () => {
  const events = [
    ev(1, "user/message", "提交前必须跑测试，真实用户目标：不要动 app/"),
    ev(2, "user/message", "REFRESH", { kind: "chess-context" }),
    ev(3, "user/message", "今天聊点别的"),
    ev(4, "user/message", "记得先备份再改配置"),
  ];
  const sample = { events, episode: "ep-abcdefgh", scopeKey: "w:e:/a", limit: 10 };
  const provider = REGISTRY.select("extraction", "user-constraint-extractive");
  const claims = provider.run(sample);
  assert.ok(claims.length >= 2);
  assert.equal(claims.every((c) => c.scopeKey === "w:e:/a" && c.support[0].episode === "ep-abcdefgh"), true);
  assert.equal(claims.some((c) => c.support[0].seq === 2), false, "注入（source.kind != user）不算");
  assert.equal(claims.some((c) => c.support[0].seq === 3), false, "没约束词的句子不产 claim");
  const rule = claims.find((c) => c.support[0].seq === 1);
  assert.equal(rule.kind, "rule");
  assert.ok(rule.support[0].quote.includes("必须跑测试"));
  const pref = claims.find((c) => c.support[0].seq === 4);
  assert.equal(pref.kind, "preference");
  for (const c of claims) {
    const src = events.find((e) => e.seq === c.support[0].seq).data.content[0].text;
    assert.ok(src.includes(c.support[0].quote), "quote 是原文子串");
  }
  const r = await checkExtractionConformance(provider, sample);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.equal(provider.run({ ...sample, limit: 1 }).length, 1, "limit 生效");
  assert.equal(new Set(claims.map((c) => c.id)).size, claims.length, "同批 id 唯一");
  assert.deepEqual(provider.run(sample), claims, "同 input 两次同 JSON（确定性）");
  assert.deepEqual(provider.run({ ...sample, scopeKey: "" }), [], "scopeKey 空 → 不产 claim");
});

test("v1.9.7 RPR 时间衰减：occurredAt 在 support[] 上也生效（14 天半衰期）；没时间戳不衰减；顶层仍优先", () => {
  const DAY = 86400000;
  const now = 1_800_000_000_000;
  const mk = (id, at) => ({
    id, kind: "rule", state: "observed", scopeKey: "w:e:/a", text: "提交前必须跑测试",
    support: [{ episode: "ep-1", seq: 1, quote: "提交前必须跑测试", ...(at !== null ? { occurredAt: at } : {}) }],
  });
  const fresh = recallRuleRecency({ claims: [mk("x-old", now - 60 * DAY), mk("x-new", now - 1 * DAY)], query: "提交 测试", scopeKey: "w:e:/a", budgetTokens: 1000, limit: 5, now });
  assert.equal(fresh.hits.length, 2);
  assert.equal(fresh.hits[0].claimId, "x-new", "更新的一条排前面");
  assert.ok(fresh.hits[0].score > fresh.hits[1].score, "support[].occurredAt 参与打分（修复前两者相等）");
  const noTime = recallRuleRecency({ claims: [mk("x-old", null), mk("x-new", null)], query: "提交 测试", scopeKey: "w:e:/a", budgetTokens: 1000, limit: 5, now });
  assert.equal(noTime.hits[0].score, noTime.hits[1].score, "没有时间戳 → 不衰减");
  assert.equal(claimOccurredAt({ occurredAt: 5, support: [{ occurredAt: 99 }] }), 5, "顶层优先");
  assert.equal(claimOccurredAt({ support: [{ occurredAt: 10 }, { occurredAt: 30 }] }), 30, "多条出处取最新");
  assert.equal(claimOccurredAt({ support: [{}] }), null);
});

test("v1.9.7 UCE 去噪：问句 / 引用行（>）不抽、'要不要' 不再被 '不要' 命中；support.occurredAt = 事件 time", async () => {
  const events = [
    ev(1, "user/message", "我想知道 UI 想展示什么信息？这涉及到数据应该放在什么位置上。\n还应该做什么\n应该是两部分吗？"),
    ev(2, "user/message", "看一下能被接入吗？如果不能，是因为什么"),
    ev(3, "user/message", "> 不能直接接进现在的契约。\n这个信息展示面板不要放在设置上面。"),
    ev(4, "user/message", "> 旧上下文：要不要放进长期库\n可以，工作区的要不要放在文件夹里？"),
    ev(5, "user/message", "提交前必须跑测试。"),
  ];
  const provider = REGISTRY.select("extraction", "user-constraint-extractive");
  const sample = { events, episode: "ep-abcdefgh", scopeKey: "w:e:/a", limit: 10 };
  const claims = provider.run(sample);
  assert.deepEqual(claims.map((c) => c.support[0].seq).sort((a, b) => a - b), [3, 5], "只剩真正的约束（问句/引用行/要不要 都不算）");
  const rule = claims.find((c) => c.support[0].seq === 3);
  assert.equal(rule.kind, "rule");
  assert.equal(rule.support[0].quote, "这个信息展示面板不要放在设置上面。");
  const pref = claims.find((c) => c.support[0].seq === 5);
  assert.equal(pref.support[0].occurredAt, 5, "occurredAt 取事件 time（给 RPR 用）");
  const r = await checkExtractionConformance(provider, sample);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.deepEqual(provider.run(sample), claims, "确定性不变");
});
