import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  validate,
  validateGraph,
  validateClaim,
  validateRoots,
  validateSettled,
  validateBudget,
} from "@morning-start/dsh-context-forge-core/contract/validate.mjs";
import { ERROR_CODES, EDGE_RESULTS, NODE_KINDS } from "@morning-start/dsh-context-forge-core/contract/names.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");

/** 一份形状与真实棋谱一致的合法图（取自真实数据的字段形态，值造小）。 */
const goodGraph = {
  version: 1,
  nodes: {
    n1: { id: "n1", kind: "user", seq: 0, ts: 1794000000000 },
    n2: { id: "n2", kind: "agent", seq: 1, ts: 1794000001000 },
  },
  edges: {
    e1: { id: "e1", from: "n1", to: "n2", result: "failure", ts: 1794000001000, verify: { kind: "exit", summary: "exit 1" } },
  },
};

const goodClaim = {
  id: "c1",
  kind: "antipattern",
  scopeKey: "w:e:/workplace/extension/dsh/dsh-compress-memory-container",
  support: [{ episode: "ep-95bf65d4", seq: 39, quote: "no exit code" }],
};

const goodRoots = { graphRoot: "C:\\Users\\x\\.dsh\\chess-context", dshHome: "C:\\Users\\x\\.dsh", writtenAt: 1794000000000, version: 1 };
const goodSettled = { edgeId: "e39", settledAt: 1794000000000, by: "turn-stopping", episode: "ep-95bf65d4" };
const goodBudget = { stepCapTokens: 1200, owner: "compact", updatedAt: 1794000000000 };

test("合法的六种形状全部通过", () => {
  for (const [kind, value] of [
    ["graph", goodGraph],
    ["claim", goodClaim],
    ["roots", goodRoots],
    ["settled", goodSettled],
    ["budget", goodBudget],
  ]) {
    const res = validate(kind, value);
    assert.equal(res.ok, true, `${kind}: ${JSON.stringify(res.errors)}`);
  }
});

test("未知 version 报 graph/version 且路径是 version", () => {
  const res = validateGraph({ ...goodGraph, version: 2 });
  assert.equal(res.ok, false);
  assert.deepEqual(
    res.errors.map((e) => [e.path, e.code]),
    [["version", "graph/version"]],
  );
});

test("未登记的 result 报 edge/result，并指出是哪条边", () => {
  const graph = structuredClone(goodGraph);
  graph.edges.e1.result = "ok";
  const res = validateGraph(graph);
  assert.equal(res.ok, false);
  const hit = res.errors.find((e) => e.code === "edge/result");
  assert.equal(hit.path, "edges.e1.result");
  assert.match(hit.message, /success\|failure\|unverified\|untested/);
});

test("节点 id 与键不一致会被抓（node/kind）", () => {
  const graph = structuredClone(goodGraph);
  graph.nodes.n1.id = "n9";
  assert.equal(validateGraph(graph).errors.some((e) => e.code === "node/kind" && e.path === "nodes.n1.id"), true);
});

test("节点 kind 不在封闭集里会被抓", () => {
  const graph = structuredClone(goodGraph);
  graph.nodes.n2.kind = "system";
  assert.equal(validateGraph(graph).errors.some((e) => e.path === "nodes.n2.kind"), true);
  assert.deepEqual(NODE_KINDS, ["user", "agent"]);
});

test("边缺 ts 报 edge/id", () => {
  const graph = structuredClone(goodGraph);
  delete graph.edges.e1.ts;
  assert.equal(validateGraph(graph).errors.some((e) => e.code === "edge/id" && e.path === "edges.e1.ts"), true);
});

test("claim 缺 support / kind 不在封闭集 / seq 非法都要报", () => {
  assert.equal(validateClaim({ ...goodClaim, support: [] }).errors.some((e) => e.code === "claim/support"), true);
  assert.equal(validateClaim({ ...goodClaim, kind: "memory" }).errors.some((e) => e.code === "claim/kind"), true);
  const badSeq = structuredClone(goodClaim);
  badSeq.support[0].seq = -1;
  assert.equal(validateClaim(badSeq).errors.some((e) => e.path === "support.0.seq"), true);
  const emptyQuote = structuredClone(goodClaim);
  emptyQuote.support[0].quote = "   ";
  assert.equal(validateClaim(emptyQuote).errors.some((e) => e.path === "support.0.quote"), true);
});

test("roots 必须是绝对路径（两个盘符/斜杠形态都收）", () => {
  assert.equal(validateRoots({ ...goodRoots, graphRoot: "chess-context" }).errors.some((e) => e.code === "roots/graphRoot"), true);
  assert.equal(validateRoots({ ...goodRoots, dshHome: "/home/x/.dsh" }).ok, true);
});

test("settled 的 by 必须在封闭集内", () => {
  assert.equal(validateSettled({ ...goodSettled, by: "archive" }).errors.some((e) => e.code === "settled/by"), true);
});

test("budget 的上限必须是正整数", () => {
  assert.equal(validateBudget({ ...goodBudget, stepCapTokens: 0 }).errors.some((e) => e.code === "budget/stepCapTokens"), true);
  assert.equal(validateBudget({ ...goodBudget, owner: "both" }).errors.some((e) => e.code === "budget/owner"), true);
});

test("可选字段（v1.1）：text/state/preconditions/validity 合形即过，越界即红", () => {
  const rich = {
    ...goodClaim,
    text: "不要动 app/ 下的业务任务",
    state: "observed",
    preconditions: [{ check: "scope", value: "w:e:/x", why: "证据只覆盖该作用域" }],
    validity: { type: "none", value: null },
  };
  const ok = validateClaim(rich);
  assert.equal(ok.ok, true, JSON.stringify(ok.errors));
  assert.equal(validateClaim({ ...rich, state: "confirmed" }).errors[0].path, "state");
  assert.equal(validateClaim({ ...rich, validity: { type: "magic" } }).errors[0].path, "validity.type");
  assert.equal(validateClaim({ ...rich, preconditions: [{ check: "unknown", value: "x" }] }).errors[0].path, "preconditions.0.check");
  assert.equal(validateClaim({ ...rich, text: "   " }).errors[0].code, "claim/text");
});

test("未知 shape 不静默通过", () => {
  const res = validate("memory", {});
  assert.equal(res.ok, false);
  assert.equal(res.errors[0].code, "contract/unknown-shape");
});

test("垃圾输入不抛异常", () => {
  for (const junk of [null, undefined, 0, "x", [], { edges: 5 }]) {
    assert.doesNotThrow(() => validate("graph", junk));
    assert.equal(validate("graph", junk).ok, false);
  }
});

test("校验器里出现的每个 code 都在封闭集里登记过", () => {
  const src = fs.readFileSync(path.join(repoRoot, "packages", "core", "contract", "validate.mjs"), "utf8");
  const codes = new Set([...src.matchAll(/code:\s*"([^"]+)"/g)].map((m) => m[1]));
  assert.ok(codes.size >= 10, `expected many codes, got ${codes.size}`);
  for (const code of codes) {
    assert.equal(ERROR_CODES.includes(code), true, `unregistered code: ${code}`);
  }
});

test("schema.json 不复制枚举，且每个 $ref 都能在 closed-set 里解析", () => {
  const schema = JSON.parse(fs.readFileSync(path.join(repoRoot, "packages", "core", "contract", "schema.json"), "utf8"));
  const closed = JSON.parse(fs.readFileSync(path.join(repoRoot, "packages", "core", "contract", "closed-set.json"), "utf8"));
  const serialized = JSON.stringify(schema);
  for (const name of EDGE_RESULTS) {
    assert.equal(serialized.includes(`"${name}"`), false, `schema.json copied enum value ${name}`);
  }
  for (const match of serialized.matchAll(/"\$ref":\s*"closed-set\.json#\/enums\/([A-Za-z]+)"/g)) {
    assert.ok(closed.enums[match[1]], `unresolved enum ref: ${match[1]}`);
  }
});
