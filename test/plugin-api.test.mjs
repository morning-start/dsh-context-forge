import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";

import { handleApi, selectionPath, readSavedSelection } from "../plugin/api.mjs";
import { createRoute, API_PATH } from "../plugin/route.mjs";
import { REGISTRY, DEFAULT_SELECTION } from "../algorithms/index.mjs";
import { DEFAULT_AUTO_POLICY } from "@morning-start/dsh-context-forge-sdk/contract/auto.mjs";

const tmpHome = () => fs.mkdtempSync(path.join(os.tmpdir(), "cmc-home-"));

/** 调一次 route.handler，返回 {status, body}。 */
async function callRoute(route, { method = "POST", contentType = "application/json", body } = {}) {
  const chunks = body === undefined ? [] : [Buffer.from(typeof body === "string" ? body : JSON.stringify(body))];
  const req = Readable.from(chunks);
  req.method = method;
  req.headers = contentType === null ? {} : { "content-type": contentType };
  const res = {
    statusCode: 0,
    headers: {},
    setHeader(k, v) {
      this.headers[k] = v;
    },
    end(text) {
      this.text = text;
      this.done();
    },
  };
  const done = new Promise((resolve) => {
    res.done = resolve;
  });
  await route.handler(req, res);
  return { status: res.statusCode, json: JSON.parse(res.text), headers: res.headers };
}

test("state：没保存过 → selection 是默认，saved:false；目录带 4 个算法与推荐", () => {
  const home = tmpHome();
  const out = handleApi({ action: "state" }, { home, registry: REGISTRY });
  assert.equal(out.status, 200);
  assert.equal(out.body.ok, true);
  assert.equal(out.body.saved, false);
  assert.deepEqual(out.body.selection, { ...DEFAULT_SELECTION });
  const cat = out.body.catalog;
  assert.deepEqual(cat.sections.map((s) => s.kind), ["compression", "memory", "extraction"]);
  const gfc = cat.sections[0].algorithms.find((a) => a.id === "goal-failure-constraint");
  assert.equal(gfc.lifecycle.stage, "recommended");
  assert.ok(gfc.recommendation && gfc.recommendation.id === "semantic-hybrid-recall");
  const ucf = cat.sections[0].algorithms.find((a) => a.id === "user-constraint-first");
  assert.equal(ucf.recommendation, null);
});

test("save：合法的非默认组合写入 <home>/context-forge.json，再读回就是它；默认不受影响", () => {
  const home = tmpHome();
  const out = handleApi({ action: "save", selection: { compression: "user-constraint-first", memory: "rule-recency-recall" } }, { home, registry: REGISTRY });
  assert.equal(out.status, 200);
  assert.equal(out.body.saved, true);
  assert.deepEqual(out.body.selection, { compression: "user-constraint-first", memory: "rule-recency-recall", extraction: "user-constraint-extractive" });
  assert.ok(fs.existsSync(selectionPath(home)));
  const onDisk = readSavedSelection(home);
  assert.deepEqual(onDisk, { compression: "user-constraint-first", memory: "rule-recency-recall" });
  assert.deepEqual({ ...DEFAULT_SELECTION }, { compression: "goal-failure-constraint", memory: "semantic-hybrid-recall", extraction: "user-constraint-extractive" }, "保存不改默认");

  const again = handleApi({ action: "state" }, { home, registry: REGISTRY });
  assert.equal(again.body.saved, true);
  assert.deepEqual(again.body.selection, { compression: "user-constraint-first", memory: "rule-recency-recall", extraction: "user-constraint-extractive" });
});

test("save：未知 id / 坏形状 → 400 报错码且不落盘", () => {
  const home = tmpHome();
  const ghost = handleApi({ action: "save", selection: { compression: "ghost", memory: "lexical-claim-recall" } }, { home, registry: REGISTRY });
  assert.equal(ghost.status, 400);
  assert.equal(ghost.body.error.code, "selection/unknown");
  const badShape = handleApi({ action: "save", selection: { compression: "Bad Id", memory: "lexical-claim-recall" } }, { home, registry: REGISTRY });
  assert.equal(badShape.status, 400);
  assert.equal(badShape.body.error.code, "selection/compression");
  assert.equal(fs.existsSync(selectionPath(home)), false, "坏请求不许写盘");
});

test("reset：删掉保存的选择，回到默认；未知动作 400", () => {
  const home = tmpHome();
  handleApi({ action: "save", selection: { compression: "user-constraint-first", memory: "rule-recency-recall" } }, { home, registry: REGISTRY });
  const reset = handleApi({ action: "reset" }, { home, registry: REGISTRY });
  assert.equal(reset.status, 200);
  assert.equal(reset.body.saved, false);
  assert.deepEqual(reset.body.selection, { ...DEFAULT_SELECTION });
  assert.equal(fs.existsSync(selectionPath(home)), false);
  const unknown = handleApi({ action: "nope" }, { home, registry: REGISTRY });
  assert.equal(unknown.status, 400);
  assert.equal(unknown.body.error.code, "api/unknown-action");
});

test("路由：POST + JSON 正常往返；非 POST 405、非 JSON 415、坏 JSON 400", async () => {
  const home = tmpHome();
  const route = createRoute({ home, registry: REGISTRY });
  assert.equal(route.path, API_PATH);
  assert.equal(route.kind, "prefix");

  const ok = await callRoute(route, { body: { action: "save", selection: { compression: "user-constraint-first", memory: "lexical-claim-recall" } } });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.ok, true);
  assert.equal(ok.json.selection.compression, "user-constraint-first");
  assert.match(ok.headers["content-type"], /application\/json/);

  const get = await callRoute(route, { method: "GET" });
  assert.equal(get.status, 405);
  assert.equal(get.json.error.code, "api/method-not-allowed");

  const html = await callRoute(route, { contentType: "text/plain", body: "{}" });
  assert.equal(html.status, 415);
  assert.equal(html.json.error.code, "api/bad-content-type");

  const broken = await callRoute(route, { body: "{not json" });
  assert.equal(broken.status, 400);
  assert.equal(broken.json.error.code, "api/bad-json");
});
test("save v1.7-b：带 extraction 的选择写入/读回；state 带回；不写 extraction 时落盘仍两字段", () => {
  const home = tmpHome();
  const out = handleApi({ action: "save", selection: { compression: "failure-first-extractive", memory: "lexical-claim-recall", extraction: "user-constraint-extractive" } }, { home, registry: REGISTRY });
  assert.equal(out.status, 200);
  assert.equal(out.body.selection.extraction, "user-constraint-extractive");
  assert.equal(readSavedSelection(home).extraction, "user-constraint-extractive");
  const st = handleApi({ action: "state" }, { home, registry: REGISTRY });
  assert.equal(st.body.selection.extraction, "user-constraint-extractive");
  assert.deepEqual(st.body.catalog.sections[2].algorithms.map((a) => a.id), ["user-constraint-extractive", "user-model-evidence-extraction"]);
  const home2 = tmpHome();
  handleApi({ action: "save", selection: { compression: "user-constraint-first", memory: "rule-recency-recall" } }, { home: home2, registry: REGISTRY });
  assert.equal("extraction" in readSavedSelection(home2), false);
});

test("save v1.8：保留 autoPolicy/memoryAuto；extraction:null 显式关闭；老配置（缺字段）→ 默认 UCE；state 带 memoryAuto", () => {
  const home = tmpHome();
  fs.writeFileSync(path.join(home, "context-forge.json"), JSON.stringify({
    version: 1,
    selection: { compression: "user-constraint-first", memory: "rule-recency-recall" },
    autoPolicy: { enabled: false },
    memoryAuto: { afterTurns: 3 },
  }));
  const st = handleApi({ action: "state" }, { home, registry: REGISTRY });
  assert.equal(st.body.selection.extraction, "user-constraint-extractive", "老配置缺 extraction 字段 → 补默认 UCE");
  assert.equal(st.body.memoryAuto.afterTurns, 3, "state 带 memoryAuto（partial 与默认合并）");
  assert.equal(st.body.memoryAuto.afterSteps, 100);
  const off = handleApi({ action: "save", selection: { compression: "user-constraint-first", memory: "rule-recency-recall", extraction: null } }, { home, registry: REGISTRY });
  assert.equal(off.status, 200);
  assert.equal("extraction" in off.body.selection, false, "显式 null → selection 里没有 extraction");
  const disk = JSON.parse(fs.readFileSync(selectionPath(home), "utf8"));
  assert.equal(disk.selection.extraction, null, "磁盘保留显式 extraction:null");
  assert.deepEqual(disk.autoPolicy, { enabled: false }, "save 不清掉 autoPolicy");
  assert.deepEqual(disk.memoryAuto, { afterTurns: 3 }, "save 不清掉 memoryAuto");
  const st2 = handleApi({ action: "state" }, { home, registry: REGISTRY });
  assert.equal("extraction" in st2.body.selection, false, "关闭后 state 不再补默认");
});

test("A1 reset：只清 selection，memoryAuto / recall / autoPolicy 保留；partial autoPolicy 被接受；state 带 autoPolicy", () => {
  const home = tmpHome();
  fs.writeFileSync(path.join(home, "context-forge.json"), JSON.stringify({
    version: 1,
    selection: { compression: "user-constraint-first", memory: "rule-recency-recall" },
    autoPolicy: { enabled: false },
    memoryAuto: { afterTurns: 3 },
    recall: { limit: 2 },
  }));
  const st = handleApi({ action: "state" }, { home, registry: REGISTRY });
  assert.equal(st.body.autoPolicy.enabled, false, "partial autoPolicy 与默认合并");
  assert.equal(st.body.autoPolicy.defaultPressureThreshold, DEFAULT_AUTO_POLICY.defaultPressureThreshold);
  const reset = handleApi({ action: "reset" }, { home, registry: REGISTRY });
  assert.equal(reset.status, 200);
  assert.equal(reset.body.saved, false);
  assert.deepEqual(reset.body.selection, { ...DEFAULT_SELECTION });
  const disk = JSON.parse(fs.readFileSync(selectionPath(home), "utf8"));
  assert.equal("selection" in disk, false, "reset 清掉 selection");
  assert.deepEqual(disk.autoPolicy, { enabled: false }, "reset 保留 autoPolicy 原样");
  assert.deepEqual(disk.memoryAuto, { afterTurns: 3 }, "reset 保留 memoryAuto");
  assert.deepEqual(disk.recall, { limit: 2 }, "reset 保留 recall");
  assert.equal(reset.body.memoryAuto.afterTurns, 3);
  assert.equal(reset.body.recall.limit, 2);
});

test("A2 savePolicy：部分 patch 合并默认并落盘，保留 selection 与其它字段；非法值 400 且不落盘；未知字段拒绝", () => {
  const home = tmpHome();
  handleApi({ action: "save", selection: { compression: "user-constraint-first", memory: "rule-recency-recall" } }, { home, registry: REGISTRY });
  const ok = handleApi({ action: "savePolicy", policy: { autoPolicy: { enabled: false, timeoutMs: 15000, modelAlgorithmsAllowed: true }, memoryAuto: { afterTurns: 4 }, recall: { budgetTokens: 120, limit: 2 } } }, { home, registry: REGISTRY });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.autoPolicy.enabled, false);
  assert.equal(ok.body.autoPolicy.timeoutMs, 15000);
  assert.equal(ok.body.autoPolicy.keepRecentTurns, DEFAULT_AUTO_POLICY.keepRecentTurns, "缺的字段与默认合并");
  assert.equal(ok.body.memoryAuto.afterTurns, 4);
  assert.equal(ok.body.memoryAuto.afterSteps, 100);
  assert.equal(ok.body.recall.budgetTokens, 120);
  const disk = JSON.parse(fs.readFileSync(selectionPath(home), "utf8"));
  assert.equal(disk.selection.compression, "user-constraint-first", "savePolicy 不动 selection");
  assert.equal(disk.autoPolicy.timeoutMs, 15000);
  assert.equal(disk.memoryAuto.afterTurns, 4);

  const bad = handleApi({ action: "savePolicy", policy: { autoPolicy: { timeoutMs: -1 } } }, { home, registry: REGISTRY });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error.code, "auto/policy");
  assert.equal(bad.body.error.path, "timeoutMs");
  const badRecall = handleApi({ action: "savePolicy", policy: { recall: { budgetTokens: 0 } } }, { home, registry: REGISTRY });
  assert.equal(badRecall.status, 400);
  assert.equal(badRecall.body.error.code, "recall/policy");
  const unknown = handleApi({ action: "savePolicy", policy: { nope: true } }, { home, registry: REGISTRY });
  assert.equal(unknown.status, 400);
  assert.equal(unknown.body.error.code, "policy/unknown");
  const notObject = handleApi({ action: "savePolicy" }, { home, registry: REGISTRY });
  assert.equal(notObject.status, 400);
  const disk2 = JSON.parse(fs.readFileSync(selectionPath(home), "utf8"));
  assert.equal(disk2.autoPolicy.timeoutMs, 15000, "坏请求不改盘");
  assert.equal(disk2.recall.budgetTokens, 120);
});

test("saveModel：模型配置独立落盘、保留 selection/策略；坏配置 400；state 返回模型与默认模型信息", () => {
  const home = tmpHome();
  handleApi({ action: "save", selection: { compression: "user-constraint-first", memory: "rule-recency-recall" } }, { home, registry: REGISTRY });
  const initial = handleApi({ action: "state" }, { home, registry: REGISTRY });
  assert.equal(initial.body.model.compression.mode, "follow");
  assert.equal(initial.body.model.memory.mode, "follow");
  assert.deepEqual(initial.body.modelInfo, { providers: [], default: null });

  const bad = handleApi({ action: "saveModel", model: { mode: "fixed", provider: "", model: "", maxTokens: 1024, temperature: 0 } }, { home, registry: REGISTRY });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error.code, "model/config");
  assert.equal(fs.existsSync(selectionPath(home)), true, "已有配置不被坏请求破坏");

  const ok = handleApi({
    action: "saveModel",
    model: {
      compression: { mode: "fixed", provider: "deepseek", model: "deepseek-chat", maxTokens: 2048, temperature: 0.3 },
      memory: { mode: "fixed", provider: "deepseek", model: "deepseek-reasoner", maxTokens: 4096, temperature: 0 },
    },
  }, { home, registry: REGISTRY });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body.model.compression, { mode: "fixed", provider: "deepseek", model: "deepseek-chat", maxTokens: 2048, temperature: 0.3 });
  assert.deepEqual(ok.body.model.memory, { mode: "fixed", provider: "deepseek", model: "deepseek-reasoner", maxTokens: 4096, temperature: 0 });
  assert.equal(ok.body.selection.compression, "user-constraint-first", "saveModel 不动 selection");
  const disk = JSON.parse(fs.readFileSync(selectionPath(home), "utf8"));
  assert.equal(disk.model.compression.model, "deepseek-chat");
  assert.equal(disk.model.memory.model, "deepseek-reasoner");
  assert.equal(disk.selection.memory, "rule-recency-recall");
  // 只改一个角色时，另一个角色保持当前值
  const partial = handleApi({
    action: "saveModel",
    model: { memory: { mode: "follow", provider: "", model: "", maxTokens: 1024, temperature: 0 } },
  }, { home, registry: REGISTRY });
  assert.equal(partial.status, 200);
  assert.equal(partial.body.model.compression.model, "deepseek-chat");
  assert.equal(partial.body.model.memory.mode, "follow");

  const ctx = {
    get(key) {
      if (key === "llm") return { listProviders: () => [{ id: "dsh", name: "DSH" }] };
      if (key === "agentDefaultModel") return { currentSelection: () => ({ provider: "dsh", model: "current" }) };
      return null;
    },
  };
  const withCtx = handleApi({ action: "state" }, { home, registry: REGISTRY, ctx });
  assert.deepEqual(withCtx.body.modelInfo.providers, [{ id: "dsh", name: "DSH" }]);
  assert.deepEqual(withCtx.body.modelInfo.default, { provider: "dsh", model: "current" });
});
