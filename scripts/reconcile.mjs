#!/usr/bin/env node
/**
 * scripts/reconcile.mjs —— Batch 6 的只读对账探针。
 *
 * 它回答三个问题，且**不许把"不知道"写成 0**：
 *   1. 压缩侧实际写在哪、记忆侧实际扫哪 → MATCH / MISMATCH / UNKNOWN
 *   2. 图侧现在有多少局、多少悬空边（与门禁同源，数字必须一致）
 *   3. 记忆存储（store）在不在；不在就写 absent，claims 写 null
 *
 * 注意两个不同的路径，混起来就会得出假的 MISMATCH：
 *   · 记忆侧**扫图**的根 = `DSH_HOME/chess-context`（`longmemory:src/rooms/cli.mjs:142-158` 硬编码，不可配）
 *   · 记忆侧**存记忆**的根 = `DSH_HOME/memory-context`（`longmemory:src/lifecycle.mjs:305-306`）
 *
 * 用法：node scripts/reconcile.mjs [--json]
 * 只读：不建库、不写配置、不改棋谱。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { scanGraphRoot } from "@morning-start/dsh-context-forge-core/contract/scan-graphs.mjs";

/**
 * @param {{dshHome?: string, now?: number}} [opts]
 * @returns {any}
 */
export function reconcile({ dshHome = process.env.DSH_HOME || path.join(os.homedir(), ".dsh"), now = Date.now() } = {}) {
  const home = path.resolve(dshHome);
  const defaultCompactRoot = path.join(home, "chess-context");
  const memoryScanRoot = path.join(home, "chess-context"); // 硬编码：不读 graphDir
  const defaultStoreRoot = path.join(home, "memory-context");

  const graphDirHits = findGraphDirOverrides(path.join(home, "profiles"));
  const compactRoot = graphDirHits[0]?.value ? path.resolve(graphDirHits[0].value) : defaultCompactRoot;

  const memoryConfig = readJson(path.join(home, "kifu-longmemory.json"));
  const configuredStore = typeof memoryConfig?.storeRoot === "string" ? memoryConfig.storeRoot.trim() : "";
  const storeRoot = configuredStore ? path.resolve(configuredStore) : defaultStoreRoot;

  const scan = scanGraphRoot(compactRoot, { now, violationsPerGraph: 0, validate: false });
  const installedIn = findInstalledProfiles(path.join(home, "profiles"), "gokifu-longmemory");
  const storePresent = isDir(storeRoot);

  let rootsVerdict = "UNKNOWN";
  if (isDir(home)) rootsVerdict = samePath(compactRoot, memoryScanRoot) ? "MATCH" : "MISMATCH";

  const counts = {
    sessions: scan.sessions,
    nodes: scan.nodes,
    edges: scan.edges,
    residue: scan.kinds.residue,
    candidate: scan.kinds.candidate,
    liveUnsettled: scan.kinds["live-unsettled"],
    fromBroken: scan.kinds["from-broken"],
    parseErrors: scan.parseErrors,
    rootMissing: scan.rootMissing,
  };

  const memory = {
    scanRoot: memoryScanRoot,
    root: storeRoot,
    source: configuredStore ? "kifu-longmemory.json" : "default",
    storePresent,
    installedIn,
    claims: null,
    claimsNote: storePresent
      ? "claim 级计数未实现（需要记忆库 schema，属下一 run 的 B3/B6）"
      : "记忆侧不存在，claims 不可数；写 null 而不是 0",
  };

  return {
    dshHome: home,
    roots: {
      compact: { path: compactRoot, source: graphDirHits.length > 0 ? `profile graphDir (${graphDirHits[0].from})` : "default" },
      memory: { path: memoryScanRoot, source: "hardcoded (cli.mjs listGraphs)" },
      verdict: rootsVerdict,
      graphDirHits,
    },
    counts,
    memory,
    verdict: verdictText(rootsVerdict, counts, memory),
  };
}

/**
 * @param {string} rootsVerdict
 * @param {any} counts
 * @param {any} memory
 */
function verdictText(rootsVerdict, counts, memory) {
  if (rootsVerdict === "UNKNOWN") return "无法对账：DSH_HOME 不存在或不可读";
  if (rootsVerdict === "MISMATCH") {
    return "根不一致：记忆侧会扫到一个没有棋谱的目录，表现为静默空库（S02 的失败形态）";
  }
  if (!memory.storePresent) {
    return `不可对账：记忆侧未安装（${memory.installedIn.length} 个 profile 声明），图侧 ${counts.sessions} 局可信，claim 侧为 null`;
  }
  if (counts.residue + counts.candidate === 0) {
    return `根一致且无悬空边：${counts.sessions} 局里没有待搬运的失败边，搬运链路收益为 0（应按频率改排 S05）`;
  }
  return `根一致，有 ${counts.residue + counts.candidate} 条待搬运边（residue ${counts.residue} / candidate ${counts.candidate}）`;
}

/**
 * @param {any} result
 * @returns {string}
 */
export function render(result) {
  const lines = [];
  lines.push(`reconcile · DSH_HOME=${result.dshHome}`);
  lines.push("");
  lines.push("roots（扫图）");
  lines.push(`  compact: ${result.roots.compact.path}  (来源: ${result.roots.compact.source})`);
  lines.push(`  memory : ${result.roots.memory.path}  (来源: ${result.roots.memory.source})`);
  lines.push(`  判定   : ${result.roots.verdict}`);
  lines.push("");
  lines.push("图侧");
  lines.push(`  ${result.counts.sessions} 局 / ${result.counts.nodes} 节点 / ${result.counts.edges} 边`);
  lines.push(
    `  residue ${result.counts.residue} · candidate ${result.counts.candidate} · live-unsettled ${result.counts.liveUnsettled} · from-broken ${result.counts.fromBroken}` +
      (result.counts.parseErrors ? ` · parseErrors ${result.counts.parseErrors}` : ""),
  );
  lines.push("");
  lines.push("记忆侧");
  lines.push(`  store  : ${result.memory.storePresent ? "present" : "absent"}  (${result.memory.root}，来源: ${result.memory.source})`);
  lines.push(
    `  安装   : ${
      result.memory.installedIn.length > 0 ? result.memory.installedIn.join(", ") : "没有 profile 声明 dsh-gokifu-longmemory"
    }`,
  );
  lines.push(`  claims : ${result.memory.claims === null ? "null" : result.memory.claims}  —— ${result.memory.claimsNote}`);
  lines.push("");
  lines.push("结论");
  lines.push(`  ${result.verdict}`);
  return `${lines.join("\n")}\n`;
}

/**
 * 找 profile 里对 graphDir 的覆盖。只认 `graphDir: <值>` 这一种写法（YAML 标量）。
 * @param {string} profilesDir
 * @returns {{from:string, value:string}[]}
 */
function findGraphDirOverrides(profilesDir) {
  /** @type {{from:string, value:string}[]} */
  const hits = [];
  if (!isDir(profilesDir)) return hits;
  for (const profile of fs.readdirSync(profilesDir)) {
    const dir = path.join(profilesDir, profile);
    if (!isDir(dir)) continue;
    for (const name of ["cordis.yml", "cordis.patch.yml"]) {
      const file = path.join(dir, name);
      if (!fs.existsSync(file)) continue;
      let text = "";
      try {
        text = fs.readFileSync(file, "utf8");
      } catch {
        continue;
      }
      for (const match of text.matchAll(/^\s*graphDir:\s*(.+?)\s*$/gm)) {
        const value = match[1].replace(/^['"]|['"]$/g, "").trim();
        if (value && value !== "''" && value !== '""') hits.push({ from: `${profile}/${name}`, value });
      }
    }
  }
  return hits;
}

/** @param {string} profilesDir @param {string} needle @returns {string[]} */
function findInstalledProfiles(profilesDir, needle) {
  if (!isDir(profilesDir)) return [];
  /** @type {string[]} */
  const out = [];
  for (const profile of fs.readdirSync(profilesDir)) {
    const pkg = readJson(path.join(profilesDir, profile, "package.json"));
    const deps = { ...(pkg?.dependencies ?? {}), ...(pkg?.devDependencies ?? {}) };
    if (Object.keys(deps).some((name) => name.includes(needle))) out.push(profile);
  }
  return out;
}

/** @param {string} target */
function isDir(target) {
  try {
    return fs.statSync(target).isDirectory();
  } catch {
    return false;
  }
}

/** Windows 路径大小写不敏感；统一成正斜杠小写比较。 */
function samePath(a, b) {
  const norm = (p) => path.resolve(p).replaceAll("\\", "/").toLowerCase().replace(/\/$/, "");
  return norm(a) === norm(b);
}

/** @param {string} file */
function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

// ── CLI ────────────────────────────────────────────────────────────────────
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = reconcile({});
  process.stdout.write(process.argv.includes("--json") ? `${JSON.stringify(result, null, 2)}\n` : render(result));
  process.exit(0);
}