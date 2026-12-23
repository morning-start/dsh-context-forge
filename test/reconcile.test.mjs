import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { reconcile, render } from "../scripts/reconcile.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");
const fixtureGraph = path.join(
  repoRoot,
  "packages",
  "core",
  "contract",
  "fixtures",
  "sessions",
  "session-cfaf2ba1-034c-44e0-9e14-5e723c6c13cd",
  "graph.json",
);

/**
 * 造一个只含说明性数据的 DSH_HOME。
 * @param {{installMemory?: boolean, graphDir?: string, storeRoot?: string, withSession?: boolean}} [opts]
 */
function fakeHome({ installMemory = false, graphDir = "", storeRoot = "", withSession = true } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "reconcile-test-"));
  if (withSession) {
    const dir = path.join(home, "chess-context", "sessions", "s1");
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(fixtureGraph, path.join(dir, "graph.json"));
  }
  if (installMemory || graphDir) {
    const profile = path.join(home, "profiles", "desktop");
    fs.mkdirSync(profile, { recursive: true });
    fs.writeFileSync(
      path.join(profile, "package.json"),
      JSON.stringify(
        {
          name: "p",
          dependencies: installMemory ? { "dsh-gokifu-longmemory": "0.8.165", "dsh-gokifu-compact": "1.20.1" } : { "dsh-gokifu-compact": "1.20.1" },
        },
        null,
        2,
      ),
    );
    if (graphDir) fs.writeFileSync(path.join(profile, "cordis.yml"), `plugins:\n  gokifu:\n    graphDir: ${graphDir}\n`);
  }
  if (storeRoot) fs.writeFileSync(path.join(home, "kifu-longmemory.json"), JSON.stringify({ storeRoot }, null, 2));
  return home;
}

test("默认根：判 MATCH，store absent，claims 为 null 而不是 0", () => {
  const home = fakeHome();
  const res = reconcile({ dshHome: home });
  assert.equal(res.roots.verdict, "MATCH");
  assert.equal(res.memory.storePresent, false);
  assert.equal(res.memory.claims, null);
  assert.equal(res.counts.sessions, 1);
  const text = render(res);
  assert.match(text, /判定   : MATCH/);
  assert.match(text, /store  : absent/);
  assert.match(text, /claims : null/);
  assert.match(text, /不可对账/);
});

test("profile 声明了记忆插件：安装列表要点名", () => {
  const res = reconcile({ dshHome: fakeHome({ installMemory: true }) });
  assert.deepEqual(res.memory.installedIn, ["desktop"]);
});

test("graphDir 覆盖到别处：判 MISMATCH，并说出后果是静默空库", () => {
  const other = path.join(os.tmpdir(), "elsewhere-chess");
  const res = reconcile({ dshHome: fakeHome({ graphDir: other }) });
  assert.equal(res.roots.verdict, "MISMATCH");
  assert.equal(res.roots.compact.source.includes("graphDir"), true);
  assert.match(res.verdict, /静默空库/);
});

test("store 存在但没装插件：present=true 且 claims 仍是 null（不假装有数）", () => {
  const home = fakeHome();
  fs.mkdirSync(path.join(home, "memory-context"), { recursive: true });
  const res = reconcile({ dshHome: home });
  assert.equal(res.memory.storePresent, true);
  assert.equal(res.memory.claims, null);
  assert.match(res.memory.claimsNote, /未实现/);
});

test("kifu-longmemory.json 的 storeRoot 会被采纳，并标出来源", () => {
  const custom = path.join(os.tmpdir(), "custom-store");
  const home = fakeHome({ storeRoot: custom });
  const res = reconcile({ dshHome: home });
  assert.equal(res.memory.source, "kifu-longmemory.json");
  assert.equal(res.memory.root.toLowerCase(), path.resolve(custom).toLowerCase());
});

test("DSH_HOME 不存在：判 UNKNOWN，不抛异常", () => {
  const res = reconcile({ dshHome: path.join(os.tmpdir(), "no-such-home-reconcile") });
  assert.equal(res.roots.verdict, "UNKNOWN");
  assert.match(res.verdict, /无法对账/);
  assert.doesNotThrow(() => render(res));
});

test("图侧数字与门禁同源：用同一张图算出 0 悬空（这张夹具没有未闭合失败边）", () => {
  const res = reconcile({ dshHome: fakeHome() });
  assert.equal(res.counts.residue, 0);
  assert.equal(res.counts.candidate, 0);
  assert.equal(res.counts.edges, 6);
});
