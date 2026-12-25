import test from "node:test";
import assert from "node:assert/strict";

import { defineCompressionAlgorithm, defineMemoryAlgorithm, defineExtractionAlgorithm, validateAlgorithmDescriptor, ContractError } from "@morning-start/dsh-context-forge-sdk/contract/provider.mjs";
import { createRegistry } from "@morning-start/dsh-context-forge-sdk/contract/registry.mjs";
import { resolveSelection, defaultSelection } from "@morning-start/dsh-context-forge-sdk/contract/selection.mjs";
import { checkCompressionConformance, checkMemoryConformance, checkRetentionConformance, checkExtractionConformance } from "@morning-start/dsh-context-forge-sdk/contract/conformance.mjs";
import { validate } from "@morning-start/dsh-context-forge-sdk/contract/validate.mjs";
import { BUILTIN, REGISTRY, DEFAULT_SELECTION, DEFAULT_COMPRESSION, DEFAULT_MEMORY, compressSession, recall } from "../algorithms/index.mjs";

const realUser = (seq, text) => ({ type: "user/message", seq, time: seq, data: { content: [{ type: "text", text }], source: { kind: "user" } } });
const toolResult = (seq, text) => ({ type: "tool/result", seq, time: seq, data: { message: { content: [{ type: "text", text }] } } });

const compSample = () => ({
  events: [realUser(1, "真实用户目标：不要动 app/"), toolResult(2, "boom\nerror: real failure\n[exit code: 1]")],
  graph: {
    version: 1,
    nodes: { n1: { id: "n1", kind: "user", seq: 1 } },
    edges: { e1: { id: "e1", from: "n1", to: null, result: "failure", ts: 1, evidence: { start: 1, end: 2 } } },
  },
  episode: "ep-abcdefgh",
  budgetTokens: 500,
  now: 1_800_000_000_000,
});

const claims = () => [
  { id: "c1", kind: "antipattern", scopeKey: "w:e:/a", state: "observed", text: "error: download failed", support: [{ episode: "ep-aaaaaaaa", seq: 104, quote: "error: download failed" }] },
  { id: "c2", kind: "preference", scopeKey: "w:e:/b", state: "observed", text: "download failed 时不要重试", support: [{ episode: "ep-bbbbbbbb", seq: 14, quote: "download failed 时不要重试" }] },
];
const memSample = () => ({ claims: claims(), query: "download failed", scopeKey: "w:e:/a", budgetTokens: 300, limit: 5 });

test("内置算法已按 v1.3 契约注册：描述符冻结、声明 deterministic/usesModel、默认选择就是它", () => {
  assert.deepEqual(REGISTRY.ids("compression"), [
    "failure-first-extractive",
    "goal-and-recent-decisions",
    "goal-failure-constraint",
    "hierarchical-summary",
    "observation-masking",
    "structured-handoff",
    "tool-output-compact",
    "user-constraint-first",
  ]);
  assert.deepEqual(REGISTRY.ids("memory"), [
    "lexical-claim-recall",
    "lexical-graph-recall",
    "multi-evidence-recall",
    "rule-recency-recall",
    "semantic-hybrid-recall",
  ]);
  assert.deepEqual({ ...DEFAULT_SELECTION }, { compression: "goal-failure-constraint", memory: "semantic-hybrid-recall", extraction: "user-constraint-extractive" }); // v1.8 默认选内置 UCE
  assert.equal(DEFAULT_COMPRESSION, REGISTRY.select("compression", "goal-failure-constraint"));
  assert.equal(DEFAULT_MEMORY.deterministic, true);
  assert.equal(DEFAULT_MEMORY.usesModel, false);
  assert.equal(DEFAULT_COMPRESSION.deterministic, true);
  assert.equal(DEFAULT_COMPRESSION.usesModel, false);
  assert.equal(DEFAULT_COMPRESSION.lossless, false);
  assert.equal(Object.isFrozen(DEFAULT_COMPRESSION), true);
  assert.equal(Object.isFrozen(BUILTIN.memory[0]), true);
});

test("define*：坏的描述符抛 provider/invalid 并指出字段", () => {
  const cases = [
    [{ version: 1, title: "x", run: () => ({}), deterministic: true, usesModel: false }, "id"],
    [{ id: "Bad_ID", version: 1, title: "x", run: () => ({}), deterministic: true, usesModel: false }, "id"],
    [{ id: "ok-id", version: 0, title: "x", run: () => ({}), deterministic: true, usesModel: false }, "version"],
    [{ id: "ok-id", version: 1, title: " ", run: () => ({}), deterministic: true, usesModel: false }, "title"],
    [{ id: "ok-id", version: 1, title: "x", run: "nope", deterministic: true, usesModel: false }, "run"],
    [{ id: "ok-id", version: 1, title: "x", run: () => ({}), deterministic: true }, "usesModel"],
    [{ id: "ok-id", version: 1, title: "x", run: () => ({}), usesModel: false }, "deterministic"],
  ];
  for (const [def, path] of cases) {
    assert.throws(() => defineCompressionAlgorithm(def), (e) => e instanceof ContractError && e.code === "provider/invalid" && e.path === path);
  }
  assert.equal(validateAlgorithmDescriptor("memory", { id: "m1", version: 1, title: "x", run: () => ({}), deterministic: true, usesModel: false }).ok, true);
  assert.equal(validateAlgorithmDescriptor("other", {}).errors[0].code, "provider/unknown-kind");
});

test("createRegistry：每个宿主各一个；重复注册、未知 kind、未知 id 都有码", () => {
  const reg = createRegistry();
  assert.deepEqual(reg.list("compression"), []);
  const d = defineCompressionAlgorithm({ id: "my-comp", version: 1, title: "我的压缩", run: () => ({}), deterministic: true, usesModel: false });
  reg.register("compression", d);
  reg.register("compression", { id: "aaa-comp", version: 2, title: "另一个", run: () => ({}), deterministic: false, usesModel: true });
  assert.deepEqual(reg.ids("compression"), ["aaa-comp", "my-comp"], "list 按 id 排序");
  assert.throws(() => reg.register("compression", d), (e) => e.code === "provider/duplicate");
  assert.throws(() => reg.register("video", d), (e) => e.code === "provider/unknown-kind");
  assert.throws(() => reg.select("compression", "nope"), (e) => e.code === "selection/unknown" && /my-comp/.test(e.message));
  assert.equal(REGISTRY.ids("compression").includes("my-comp"), false, "注册表互不污染");
});

test("selection：形状校验 → 解析出描述符；未知 id 是 selection/unknown；默认取 recommended", () => {
  assert.equal(validate("selection", { compression: "failure-first-extractive", memory: "lexical-claim-recall" }).ok, true);
  assert.equal(validate("selection", { compression: "Bad Id", memory: "lexical-claim-recall" }).errors[0].code, "selection/compression");
  assert.equal(validate("selection", { compression: "x-y" }).errors[0].code, "selection/memory");
  const resolved = resolveSelection({ ...DEFAULT_SELECTION }, REGISTRY);
  assert.equal(resolved.compression.run, DEFAULT_COMPRESSION.run);
  assert.equal(resolved.memory.run, DEFAULT_MEMORY.run);
  assert.throws(() => resolveSelection({ compression: "nope", memory: "lexical-claim-recall" }, REGISTRY), (e) => e.code === "selection/unknown");
  assert.throws(() => resolveSelection({ compression: "Bad Id", memory: "lexical-claim-recall" }, REGISTRY), (e) => e.code === "selection/compression");
  assert.deepEqual({ ...defaultSelection(REGISTRY) }, { ...DEFAULT_SELECTION });
});

test("一致性子集：内置压缩/记忆提供方在自己的样本上全过", async () => {
  const c = await checkCompressionConformance(REGISTRY.select("compression", "failure-first-extractive"), compSample());
  assert.equal(c.ok, true, JSON.stringify(c.errors));
  const m = await checkMemoryConformance(REGISTRY.select("memory", "lexical-claim-recall"), memSample());
  assert.equal(m.ok, true, JSON.stringify(m.errors));
});

test("一致性支持对象形态 provider（createSession）：压缩走 session.compress、记忆走 session.recall，会话被 dispose，坏会话/异步抽取式被拒", async () => {
  const baseC = REGISTRY.select("compression", "failure-first-extractive");
  const baseM = REGISTRY.select("memory", "lexical-claim-recall");
  const lifecycle = [];
  const objC = {
    id: "obj-comp", version: 1, title: "obj comp", deterministic: true, usesModel: false,
    createSession(ctx) {
      lifecycle.push("compression.create");
      assert.equal(typeof ctx.jobs?.after, "function", "对象会话拿到最小 JobsPort");
      assert.equal(typeof ctx.state?.load, "function", "对象会话拿到状态端口");
      return {
        compress(input) { return baseC.run(input); },
        dispose() { lifecycle.push("compression.dispose"); },
      };
    },
  };
  const rc = await checkCompressionConformance(objC, compSample());
  assert.equal(rc.ok, true, JSON.stringify(rc.errors));
  assert.ok(lifecycle.includes("compression.dispose"), "每次调用后应 dispose 会话");

  const objM = {
    id: "obj-mem", version: 1, title: "obj mem", deterministic: true, usesModel: false,
    createSession() {
      lifecycle.push("memory.create");
      return {
        async recall(input) { return baseM.run(input); },
        refresh() { return { ok: true }; },
        dispose() { lifecycle.push("memory.dispose"); },
      };
    },
  };
  const rm = await checkMemoryConformance(objM, memSample());
  assert.equal(rm.ok, true, JSON.stringify(rm.errors));
  assert.ok(lifecycle.includes("memory.dispose"));

  const badSession = {
    id: "bad-comp", version: 1, title: "bad", deterministic: true, usesModel: false,
    createSession() { return {}; },
  };
  const rb = await checkCompressionConformance(badSession, compSample());
  assert.equal(rb.ok, false);
  assert.ok(rb.errors.some((e) => e.code === "provider/invalid" && e.path === "session.compress"), JSON.stringify(rb.errors));

  const asyncExtractive = {
    id: "async-comp", version: 1, title: "async", deterministic: true, usesModel: false,
    createSession() { return { async compress(input) { return baseC.run(input); } }; },
  };
  const ra = await checkCompressionConformance(asyncExtractive, compSample());
  assert.ok(ra.errors.some((e) => e.code === "conformance/async-unsupported"), JSON.stringify(ra.errors));
});

test("一致性会红：不确定 / 抛错 / 篡改引文 / 跨作用域泄漏 / 引用不存在的 claim", async () => {
  const base = REGISTRY.select("compression", "failure-first-extractive");
  let tick = 0;
  const flaky = { ...base, run: (s) => ({ ...base.run(s), tokensEstimate: ++tick }) };
  assert.ok((await checkCompressionConformance(flaky, compSample())).errors.some((e) => e.code === "conformance/nondeterministic"));

  const thrower = { ...base, run: () => { throw new Error("boom"); } };
  assert.ok((await checkCompressionConformance(thrower, compSample())).errors.some((e) => e.code === "conformance/throw"));

  const tamper = { ...base, run: (s) => { const d = structuredClone(base.run(s)); d.items[0].text = "改过的字"; return d; } };
  assert.ok((await checkCompressionConformance(tamper, compSample())).errors.some((e) => e.code === "digest/quote"));

  const mem = REGISTRY.select("memory", "lexical-claim-recall");
  const leaky = { ...mem, run: (s) => ({ ...mem.run(s), hits: [{ rank: 1, claimId: "c2", kind: "preference", score: 1, text: "x", cite: { episode: "ep-bbbbbbbb", seq: 14, quote: "download failed 时不要重试" } }] }) };
  assert.ok((await checkMemoryConformance(leaky, memSample())).errors.some((e) => e.code === "conformance/scope-leak"));

  const badCite = { ...mem, run: (s) => { const r = mem.run(s); r.hits = [{ ...r.hits[0], claimId: "ghost", cite: { episode: "ep-00000000", seq: 1, quote: "x" } }]; return r; } };
  assert.ok((await checkMemoryConformance(badCite, memSample())).errors.some((e) => e.code === "conformance/cite-unknown"));
});

test("第三个算法可按同一契约注册并被用户选中（机制存在，默认不变）", () => {
  const reg = createRegistry(BUILTIN);
  reg.register("compression", {
    id: "keep-first-line",
    version: 1,
    title: "只留最近一条 user 的压缩",
    deterministic: true,
    usesModel: false,
    lossless: false,
    run: (sample) => {
      const full = compressSession(sample);
      const user = full.items.find((i) => i.role === "user");
      return { ...full, items: user ? [user] : [], dropped: { failures: full.items.filter((i) => i.role === "failure").map((i) => i.seq), users: [] }, tokensEstimate: 1 };
    },
  });
  assert.deepEqual(reg.ids("compression").sort(), [
    "failure-first-extractive",
    "goal-and-recent-decisions",
    "goal-failure-constraint",
    "hierarchical-summary",
    "keep-first-line",
    "observation-masking",
    "structured-handoff",
    "tool-output-compact",
    "user-constraint-first",
  ]);
  assert.deepEqual({ ...defaultSelection(reg) }, { ...DEFAULT_SELECTION }, "加了一个也不改默认");
  const chosen = resolveSelection({ compression: "keep-first-line", memory: "lexical-claim-recall" }, reg);
  assert.equal(chosen.compression.id, "keep-first-line");
  const out = chosen.compression.run(compSample());
  assert.equal(out.items.length, 1);
  assert.equal(out.items[0].role, "user");
});
test("provider：压缩算法可带 autoTrigger；非法阀位 → provider/invalid + autoTrigger.pressureThreshold", () => {
  const base = { id: "valve-x", version: 1, title: "阀位测试", run: () => ({}), deterministic: true, usesModel: false };
  assert.equal(defineCompressionAlgorithm({ ...base, autoTrigger: { pressureThreshold: 0.4, growthFloorTokens: 1000 } }).autoTrigger.pressureThreshold, 0.4);
  for (const bad of [1.5, 0, -0.1, "0.4"]) {
    assert.throws(
      () => defineCompressionAlgorithm({ ...base, autoTrigger: { pressureThreshold: bad } }),
      (e) => e.code === "provider/invalid" && e.path === "autoTrigger.pressureThreshold",
      `bad pressureThreshold ${JSON.stringify(bad)}`,
    );
  }
  assert.throws(() => defineCompressionAlgorithm({ ...base, autoTrigger: { growthFloorTokens: -5 } }), (e) => e.path === "autoTrigger.growthFloorTokens");
  assert.throws(() => defineCompressionAlgorithm({ ...base, autoTrigger: "0.4" }), (e) => e.path === "autoTrigger");
});

test("一致性 v1.6：内置 digest 的 covers 落在 sample.events 内；covers 超出事件 seq 范围 → conformance/covers-out-of-range", async () => {
  const base = REGISTRY.select("compression", "failure-first-extractive");
  const sample = compSample();
  const good = base.run(sample);
  assert.deepEqual(good.covers, { startSeq: 1, endSeq: 2 }, "内置 FFE 给 covers");
  const ok = await checkCompressionConformance(base, sample);
  assert.equal(ok.ok, true, JSON.stringify(ok.errors));

  const outOfRange = { ...base, run: (s) => ({ ...base.run(s), covers: { startSeq: 0, endSeq: 99999 } }) };
  const r = await checkCompressionConformance(outOfRange, sample);
  assert.ok(r.errors.some((e) => e.code === "conformance/covers-out-of-range"), JSON.stringify(r.errors));

  const wrongItem = { ...base, run: (s) => { const d = structuredClone(base.run(s)); d.covers = { startSeq: 1, endSeq: 1 }; return d; } };
  assert.ok((await checkCompressionConformance(wrongItem, sample)).errors.some((e) => e.code === "digest/coverage"), "item.seq=2 不在 covers [1,1] 里");
});

test("provider v1.6-b：guarantees 必须是 DIGEST_ROLES 的互异子集（仅压缩）", () => {
  const base = { id: "g-test", version: 1, title: "x", run: () => ({}), deterministic: true, usesModel: false };
  assert.equal(validateAlgorithmDescriptor("compression", { ...base, guarantees: ["failure", "user"] }).ok, true);
  assert.equal(validateAlgorithmDescriptor("compression", { ...base, guarantees: [] }).ok, true);
  for (const bad of [["nope"], ["failure", "failure"], "failure", [1]]) {
    const r = validateAlgorithmDescriptor("compression", { ...base, guarantees: bad });
    assert.equal(r.ok, false, JSON.stringify(bad));
    assert.ok(r.errors.some((e) => e.path === "guarantees"), JSON.stringify(r.errors));
  }
});

test("保真一致性 v1.6-b：声明的 guarantees 在样本存在时必须至少有一条对应 role 的项；缺失 → conformance/retention-missing", async () => {
  const ffe = REGISTRY.select("compression", "failure-first-extractive");
  const sample = compSample();
  const ok = await checkRetentionConformance(ffe, sample, { failure: 1, user: 1 });
  assert.equal(ok.ok, true, JSON.stringify(ok.errors));
  const ucf = REGISTRY.select("compression", "user-constraint-first");
  assert.equal((await checkRetentionConformance(ucf, sample, { user: 1 })).ok, true);
  const liar = { ...ffe, guarantees: ["constraint"], run: (s) => ffe.run(s) };
  const r = await checkRetentionConformance(liar, sample, { constraint: 2 });
  assert.equal(r.ok, false);
  assert.deepEqual(r.missing, ["constraint"]);
  assert.equal(r.errors[0].code, "conformance/retention-missing");
  assert.equal((await checkRetentionConformance(liar, sample, { constraint: 0 })).ok, true, "期望为 0（样本没有该类）不红");
  assert.equal((await checkRetentionConformance(liar, sample)).ok, false, "不传 expectations → 每个 guarantee 当作存在");
  const thrower = { ...ffe, guarantees: ["user"], run: () => { throw new Error("boom"); } };
  assert.ok((await checkRetentionConformance(thrower, sample, { user: 1 })).errors.some((e) => e.code === "conformance/throw"));
});

test("provider v1.6-c：mode 只能是 extractive|generative（缺省 extractive）", () => {
  const base = { id: "m-test", version: 1, title: "x", run: () => ({}), deterministic: true, usesModel: false };
  assert.equal(validateAlgorithmDescriptor("compression", { ...base, mode: "extractive" }).ok, true);
  assert.equal(validateAlgorithmDescriptor("compression", { ...base, mode: "generative" }).ok, true);
  const r = validateAlgorithmDescriptor("compression", { ...base, mode: "hybrid" });
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.path === "mode"), JSON.stringify(r.errors));
});

test("一致性 v1.6-c：generative（async、可非确定、概括句不查逐字）双轨过检；extractive 异步 → async-unsupported；mode 不一致 → mode-mismatch", async () => {
  const base = REGISTRY.select("compression", "failure-first-extractive");
  const sample = compSample();

  const asyncExtractive = { ...base, run: async (s) => base.run(s) };
  const rAsync = await checkCompressionConformance(asyncExtractive, sample);
  assert.ok(rAsync.errors.some((e) => e.code === "conformance/async-unsupported"), JSON.stringify(rAsync.errors));

  let n = 0;
  const gen = {
    ...base, mode: "generative", deterministic: false, usesModel: true, guarantees: ["user"],
    run: async (s) => {
      n += 1;
      return {
        algorithm: "m-gen", version: 1, episode: s.episode, budgetTokens: s.budgetTokens, tokensEstimate: 30, mode: "generative",
        covers: { startSeq: 1, endSeq: 2 },
        items: [
          { seq: 1, role: "user", text: "用户要求不要动 app 目录（n=" + n + "）", reason: "paraphrase" },
          { seq: 1, role: "user", text: "真实用户目标", reason: "quoted", quoted: true },
        ],
        dropped: { failures: [], users: [], count: 0 },
      };
    },
  };
  const rGen = await checkCompressionConformance(gen, sample);
  assert.equal(rGen.ok, true, JSON.stringify(rGen.errors));

  const genBadQuote = { ...gen, run: async (s) => { const d = await gen.run(s); d.items[1].text = "捏造的逐字"; return d; } };
  assert.ok((await checkCompressionConformance(genBadQuote, sample)).errors.some((e) => e.code === "digest/quote"));

  const genNoMode = { ...gen, run: async (s) => { const d = await gen.run(s); delete d.mode; return d; } };
  assert.ok((await checkCompressionConformance(genNoMode, sample)).errors.some((e) => e.code === "conformance/mode-mismatch"));

  const extGen = { ...base, run: (s) => ({ ...base.run(s), mode: "generative" }) };
  assert.ok((await checkCompressionConformance(extGen, sample)).errors.some((e) => e.code === "conformance/mode-mismatch"));
});

const extractEvents = () => [
  realUser(1, "提交前必须跑测试，真实用户目标：不要动 app/"),
  toolResult(2, "boom\nerror: real failure\n[exit code: 1]"),
];
const extractionClaims = () => [
  { id: "x1", kind: "rule", scopeKey: "w:e:/a", state: "observed", text: "提交前必须跑测试", support: [{ episode: "ep-abcdefgh", seq: 1, quote: "提交前必须跑测试" }] },
  { id: "x2", kind: "antipattern", scopeKey: "w:e:/a", state: "observed", text: "error: real failure", support: [{ episode: "ep-abcdefgh", seq: 2, quote: "error: real failure" }] },
];

test("写侧 v1.7：checkExtractionConformance 过（同步 / async 都行）；claim 形状 + support 逐字 + scope + limit", async () => {
  const sample = { events: extractEvents(), episode: "ep-abcdefgh", scopeKey: "w:e:/a", limit: 5 };
  const good = { id: "x-good", version: 1, title: "x", deterministic: true, usesModel: false, run: () => extractionClaims() };
  const r = await checkExtractionConformance(good, sample);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  const asyncGood = { ...good, run: async () => extractionClaims() };
  assert.equal((await checkExtractionConformance(asyncGood, sample)).ok, true, "async run 也能被 await");
});

test("写侧 v1.7：逐字/来源/scope/重复 id/limit/形状/确定性 都能红", async () => {
  const sample = { events: extractEvents(), episode: "ep-abcdefgh", scopeKey: "w:e:/a", limit: 2 };
  const base = { id: "x-bad", version: 1, title: "x", deterministic: true, usesModel: false, run: () => extractionClaims() };
  const clone = () => structuredClone(extractionClaims());
  const codes = async (run, s = sample) => (await checkExtractionConformance({ ...base, run }, s)).errors.map((e) => e.code);

  const badQuote = clone(); badQuote[0].support[0].quote = "改过的引文";
  assert.ok((await codes(() => badQuote)).includes("extract/quote"));

  const badSeq = clone(); badSeq[0].support[0].seq = 999;
  assert.ok((await codes(() => badSeq)).includes("extract/source"));

  const badEp = clone(); badEp[0].support[0].episode = "ep-ffffffff";
  assert.ok((await codes(() => badEp)).includes("extract/source"));

  const leak = clone(); leak[0].scopeKey = "w:e:/b";
  assert.ok((await codes(() => leak)).includes("extract/scope-leak"));

  const dup = clone(); dup[1].id = dup[0].id;
  assert.ok((await codes(() => dup)).includes("extract/duplicate-id"));

  assert.ok((await codes(() => extractionClaims(), { ...sample, limit: 1 })).includes("extract/limit"));

  assert.ok((await codes(() => ({ not: "an array" }))).includes("extract/claims"));

  const badClaim = clone(); badClaim[0].kind = "nonsense";
  assert.ok((await codes(() => badClaim)).includes("claim/kind"), "claim 自身的形状错误原样带出");

  let n = 0;
  assert.ok((await codes(() => { n += 1; const c = clone(); c[0].id = "x1-" + n; return c; })).includes("conformance/nondeterministic"));
  assert.equal((await checkExtractionConformance({ ...base, run: () => { n += 1; const c = clone(); c[0].id = "x1-" + n; return c; } }, sample)).ok, false);

  const nondet = { ...base, deterministic: false, run: () => { n += 1; const c = clone(); c[0].id = "x1-" + n; return c; } };
  assert.equal((await checkExtractionConformance(nondet, sample)).ok, true, "deterministic:false 不要求两次一致");

  const thrower = { ...base, run: () => { throw new Error("boom"); } };
  assert.ok((await checkExtractionConformance(thrower, sample)).errors.some((e) => e.code === "conformance/throw"));
});

test("写侧 v1.7：defineExtractionAlgorithm / registry 支持第三类 kind（extraction）", () => {
  const def = { id: "x-good", version: 1, title: "x", deterministic: true, usesModel: false, run: () => [] };
  assert.equal(validateAlgorithmDescriptor("extraction", def).ok, true);
  const reg = createRegistry({ extraction: [def] });
  assert.deepEqual(reg.ids("extraction"), ["x-good"]);
  assert.equal(reg.select("extraction", "x-good").id, "x-good");
  assert.equal(reg.list("compression").length, 0);
  assert.throws(() => reg.register("extraction", def), (e) => e.code === "provider/duplicate");
  assert.equal(defineExtractionAlgorithm(def).id, "x-good");
  assert.throws(() => defineExtractionAlgorithm({ ...def, id: "Bad ID" }), (e) => e.code === "provider/invalid");
});

test("v1.7-b selection：extraction 可选（缺省/null/空串 = 不提取）；坏 id → selection/extraction；未知 id → selection/unknown", () => {
  const two = { compression: "failure-first-extractive", memory: "lexical-claim-recall" };
  assert.equal(validate("selection", two).ok, true, "旧两字段对象仍合法");
  assert.equal(validate("selection", { ...two, extraction: null }).ok, true);
  assert.equal(validate("selection", { ...two, extraction: "" }).ok, true);
  const bad = validate("selection", { ...two, extraction: "Bad ID" });
  assert.equal(bad.ok, false);
  assert.equal(bad.errors[0].code, "selection/extraction");
  assert.equal(bad.errors[0].path, "extraction");
  assert.equal(validate("selection", { ...two, extraction: "some-extractor" }).ok, true);
  assert.throws(() => resolveSelection({ ...two, extraction: "nope" }, REGISTRY), (e) => e.code === "selection/unknown");
});
