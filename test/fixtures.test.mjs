import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { validateGraph } from "@morning-start/dsh-context-forge-core/contract/validate.mjs";
import { danglingStats, classifyDangling } from "@morning-start/dsh-context-forge-core/contract/classify.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const fx = path.join(root, "packages", "core", "contract", "fixtures");

/** @returns {any} */
function readJson(...parts) {
  return JSON.parse(fs.readFileSync(path.join(...parts), "utf8"));
}

const realFixtures = [
  ["session-95bf65d4-32fe-4d88-8c43-7d39d6b37bf4", { residue: 2, candidate: 0 }],
  ["session-6d901376-63dc-408a-8577-191e8f44707f", { residue: 1, candidate: 1 }],
  ["session-cfaf2ba1-034c-44e0-9e14-5e723c6c13cd", { residue: 0, candidate: 0 }],
];

test("三张真实夹具都存在，且都过契约校验", () => {
  for (const [sid] of realFixtures) {
    const graph = readJson(fx, "sessions", sid, "graph.json");
    const res = validateGraph(graph);
    assert.equal(res.ok, true, `${sid}: ${JSON.stringify(res.errors)}`);
  }
});

test("夹具的悬空分类与取样时一致（改动数据会让这条红）", () => {
  // now 固定为取样时刻之后，保证 residue/candidate 的判定与取样当天一致
  const now = Date.parse("2026-12-20T14:20:00Z");
  for (const [sid, expected] of realFixtures) {
    const graph = readJson(fx, "sessions", sid, "graph.json");
    const stats = danglingStats(graph, { now });
    assert.equal(stats.residue, expected.residue, `${sid} residue`);
    assert.equal(stats.candidate, expected.candidate, `${sid} candidate`);
  }
});

test("反例被拒，并给出三条独立的字段路径", () => {
  const bad = readJson(fx, "bad", "invalid-graph.json");
  const res = validateGraph(bad);
  assert.equal(res.ok, false);
  const byCode = new Map(res.errors.map((e) => [e.code, e]));
  assert.equal(byCode.has("graph/version"), true);
  assert.equal(byCode.has("edge/result"), true);
  assert.equal(byCode.get("edge/result").path, "edges.e1.result");
  assert.equal(byCode.has("edge/id"), true, "缺 ts 必须报出来");
  assert.equal(byCode.has("node/kind"), true);
  assert.ok(res.errors.length >= 4, `expected >=4 errors, got ${res.errors.length}: ${JSON.stringify(res.errors)}`);
});

test("10 分钟年龄护栏：新鲜未结算不是 residue，是 live-unsettled", () => {
  const now = 1_800_000_000_000;
  const edge = { id: "e", from: "n1", to: null, result: "untested", ts: now - 1000 };
  assert.equal(classifyDangling(edge, { graph: { nodes: { n1: {} } }, now }), "live-unsettled");
  assert.equal(classifyDangling({ ...edge, ts: now - 11 * 60 * 1000 }, { graph: { nodes: { n1: {} } }, now }), "candidate");
  assert.equal(
    classifyDangling({ ...edge, result: "failure", ts: now - 11 * 60 * 1000 }, { graph: { nodes: { n1: {} } }, now }),
    "residue",
  );
  assert.equal(classifyDangling({ ...edge, to: "n2" }, { graph: { nodes: { n1: {}, n2: {} } }, now }), "none");
  assert.equal(classifyDangling({ ...edge, from: "gone" }, { graph: { nodes: {} }, now }), "from-broken");
});
