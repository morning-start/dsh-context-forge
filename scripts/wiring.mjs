#!/usr/bin/env node
/**
 * scripts/wiring.mjs —— Batch 0 的闸门：四件事，缺一件都会让"做完了"变成假象。
 *
 *   A 数据扫描   遍历真实棋谱，按 classifyDangling 四态计数，比对棘轮 maxUnsettled
 *   B 规则扫描   逐图跑契约校验；任何一条边/节点不合封闭集就红
 *   C 名字扫描   closed-set.json 必须等于 names.mjs 的投影（漂移即红）
 *   D 接线扫描   生产文件必须有入口（import 可达），否则进 allowlist 或红
 *
 * 用法：
 *   node scripts/wiring.mjs [--check] [--root <dir>] [--now <ms>] [--json]
 *
 * 只读：不写任何插件数据，不改契约文件。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { closedSet } from "@morning-start/dsh-context-forge-sdk/contract/names.mjs";
import { validateGraph } from "@morning-start/dsh-context-forge-sdk/contract/validate.mjs";
import { scanGraphRoot } from "@morning-start/dsh-context-forge-sdk/contract/scan-graphs.mjs";
import { PROVIDER_KINDS } from "@morning-start/dsh-context-forge-sdk/contract/provider.mjs";
import { BUILTIN } from "../algorithms/index.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");

/** workspace 包名 → 目录（唯一子包 SDK 只含通用层 contract/；裸包名 import 也要算可达）。 */
const WORKSPACE_PACKAGES = {
  "@morning-start/dsh-context-forge-sdk": path.join(repoRoot, "packages", "sdk"),
};
const ROOT_PACKAGE = "@morning-start/dsh-context-forge";

const args = parseArgs(process.argv.slice(2));
const now = Number(args.now) || Date.now();
const dshHome = process.env.DSH_HOME || path.join(os.homedir(), ".dsh");
const graphRoot = path.resolve(args.root || path.join(dshHome, "chess-context"));

const report = {
  ok: true,
  root: graphRoot,
  scannedAt: new Date(now).toISOString(),
  sections: /** @type {any[]} */ ([]),
  counts: /** @type {any} */ ({}),
  ratchet: /** @type {any} */ ({}),
};

// ── A 数据扫描 ─────────────────────────────────────────────────────────────
const scan = scanGraphRoot(graphRoot, { now });
const data = {
  sessions: scan.sessions,
  parseErrors: scan.parseErrors,
  unknownVersions: scan.unknownVersions,
  nodes: scan.nodes,
  edges: scan.edges,
};
const kinds = scan.kinds;
const violations = scan.violations;

const wiringPath = args.wiring ? path.resolve(String(args.wiring)) : path.join(repoRoot, "packages", "sdk", "contract", "wiring.json");
const wiringCfg = readJson(wiringPath);
const ratchet = wiringCfg?.ratchet ?? {};
const unsettled = kinds.residue + kinds.candidate;

report.counts = {
  sessions: data.sessions,
  nodes: data.nodes,
  edges: data.edges,
  ...kinds,
  unsettled,
  parseErrors: data.parseErrors,
  unknownVersions: data.unknownVersions,
};

pushSection("A. 数据扫描", [
  {
    name: "真实棋谱",
    ok: data.sessions > 0,
    detail: `${data.sessions} 局 / ${data.nodes} 节点 / ${data.edges} 边`,
  },
  {
    name: "解析与版本",
    ok: data.parseErrors === 0 && data.unknownVersions === 0,
    detail: `parseErrors=${data.parseErrors} unknownVersions=${data.unknownVersions}`,
  },
  {
    name: "悬空四态",
    ok: true,
    detail: `residue=${kinds.residue} candidate=${kinds.candidate} live-unsettled=${kinds["live-unsettled"]} from-broken=${kinds["from-broken"]}`,
  },
  {
    name: `棘轮 maxUnsettled=${ratchet.maxUnsettled}`,
    ok: Number.isFinite(ratchet.maxUnsettled) ? unsettled <= ratchet.maxUnsettled : false,
    detail: `unsettled=${unsettled}（residue+candidate）${unsettled > ratchet.maxUnsettled ? " —— 超过预算：只许靠清理下降，不许改预算" : ""}`,
  },
]);

// ── B 规则扫描 ─────────────────────────────────────────────────────────────
pushSection("B. 契约校验", [
  {
    name: "逐图校验",
    ok: violations.length === 0,
    detail:
      violations.length === 0
        ? "全部通过"
        : `${violations.length} 处不合契约，前 5 条：` + violations.slice(0, 5).map((v) => `${v.path} ${v.code}`).join("；"),
  },
]);

// ── C 名字扫描 ─────────────────────────────────────────────────────────────
  const drift = diffJson(readJson(path.join(repoRoot, "packages", "sdk", "contract", "closed-set.json")), closedSet());
pushSection("C. 封闭集漂移", [
  {
    name: "closed-set.json ≡ names.mjs",
    ok: drift.length === 0,
    detail: drift.length === 0 ? "无漂移" : drift.slice(0, 5).join("；") + (drift.length > 5 ? ` …共 ${drift.length} 处` : ""),
  },
]);

// ── D 接线扫描 ─────────────────────────────────────────────────────────────
const wiring = scanWiring();
pushSection("D. 接线扫描", [
  {
    name: "生产文件可达",
    ok: wiring.unreachableNotKept.length === 0,
    detail:
      wiring.unreachableNotKept.length === 0
        ? `${wiring.reachable.length} 个可达 / keep 放行 ${wiring.keptUnreachable.length} 个`
        : `无入口且不在 allowlist：${wiring.unreachableNotKept.join(", ")}`,
  },
  {
    name: "package.json 引用的脚本都存在",
    ok: wiring.missingEntries.length === 0,
    detail: wiring.missingEntries.length === 0 ? "全部存在" : `缺失：${wiring.missingEntries.join(", ")}`,
  },
  {
    name: `棘轮 maxTodo=${ratchet.maxTodo}`,
    ok: (wiringCfg?.todo?.length ?? 0) <= (ratchet.maxTodo ?? 0),
    detail: `todo=${wiringCfg?.todo?.length ?? 0} 条（只许降）`,
  },
]);

// ── E 写侧能力（v1.7）：契约在 ≠ 有 provider / 有调用方 ─────────────────────────
const capability = scanCapability();
const declaredCap = wiringCfg?.capability ?? {};
const capItems = PROVIDER_KINDS.map((kind) => {
  const actual = capability[kind];
  const declared = declaredCap[kind];
  const ok = !!declared && declared.providers === actual.providers && declared.callers === actual.callers;
  return {
    name: `写侧能力 ${kind}：providers=${actual.providers} · callers=${actual.callers}`,
    ok,
    detail: ok
      ? "与 contract/wiring.json 的 capability 声明一致"
      : `声明 ${JSON.stringify(declared ?? null)} ≠ 实际 ${JSON.stringify(actual)} —— 能力变了就同步改声明`,
  };
});
const todoHasUnwired = (wiringCfg?.todo ?? []).some((t) => t.id === "extraction-unwired");
const extractionUnwired = capability.extraction.providers === 0 || capability.extraction.callers === 0;
capItems.push({
  name: "extraction-unwired 的 todo 与现状一致",
  ok: todoHasUnwired === extractionUnwired,
  detail:
    todoHasUnwired === extractionUnwired
      ? extractionUnwired
        ? "未接（providers 或 callers 为 0）→ todo 在册"
        : "已接 → todo 已删"
      : extractionUnwired
        ? "未接但 todo 不在册：不许悄悄删账"
        : "已接但 todo 还在：删掉它并把 maxTodo 降下来",
});
pushSection("E. 写侧能力（v1.7 · extraction）", capItems);

report.ok = report.sections.every((s) => s.items.every((i) => i.ok));
report.ratchet = ratchet;

if (args.json) {
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
} else {
  printReport(report);
}
process.exit(report.ok ? 0 : 1);

// ── 工具 ───────────────────────────────────────────────────────────────────

/** @param {string[]} argv */
function parseArgs(argv) {
  /** @type {Record<string, string|boolean>} */
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith("--")) continue;
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith("--")) {
      out[key] = next;
      i += 1;
    } else {
      out[key] = true;
    }
  }
  return out;
}

/** @param {string} file */
function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/**
 * @param {string} title
 * @param {{name:string, ok:boolean, detail:string}[]} items
 */
function pushSection(title, items) {
  report.sections.push({ title, items });
}

/**
 * 写侧能力扫描（v1.7）：每个 provider kind 的「provider 数」与「host 路径调用数」。
 * providers = BUILTIN[kind].length（algorithms/index.mjs 的内置注册）；
 * callers   = 仅 index.js / plugin/** / scripts/** 里含 select("<kind>"|register("<kind>" 的文件数
 *             （contract/ 的通用解析、algorithms/ 的默认选择不算「有人真的用了它」）。
 */
function scanCapability() {
  const files = [];
  if (fs.existsSync(path.join(repoRoot, "index.js"))) files.push(path.join(repoRoot, "index.js"));
  for (const dir of ["plugin", "scripts", "packages/sdk/flows"]) files.push(...listFiles(path.join(repoRoot, dir), (n) => n.endsWith(".mjs") || n.endsWith(".js")));
  const out = {};
  for (const kind of PROVIDER_KINDS) {
    const re = new RegExp(`(?:select|register)\\(\\s*["']${kind}["']`, "g");
    let callers = 0;
    for (const file of files) {
      const hits = fs.readFileSync(file, "utf8").match(re);
      if (hits && hits.length > 0) callers += 1;
    }
    out[kind] = { providers: BUILTIN?.[kind]?.length ?? 0, callers };
  }
  return out;
}

/**
 * 接线扫描：从 package.json 的脚本入口与测试文件出发，沿相对 import 传播可达集。
 * 生产目录里的文件（contract/*.mjs、scripts/*.mjs）如果不可达，必须在 allowlist.keep 里。
 */
function scanWiring() {
  const pkg = readJson(path.join(repoRoot, "package.json")) ?? {};
  const entries = new Set();
  /** @type {string[]} */
  const missingEntries = [];
  for (const command of Object.values(pkg.scripts ?? {})) {
    for (const match of String(command).matchAll(/node\s+([^\s&|]+)/g)) {
      const rel = match[1];
      const abs = path.resolve(repoRoot, rel);
      if (fs.existsSync(abs)) entries.add(abs);
      else if (rel.endsWith(".mjs") || rel.endsWith(".js")) missingEntries.push(rel);
    }
  }
  const testDir = path.join(repoRoot, "test");
  if (fs.existsSync(testDir)) {
    for (const name of fs.readdirSync(testDir)) {
      if (name.endsWith(".mjs")) entries.add(path.join(testDir, name));
    }
  }

  const reachable = new Set();
  /** @type {string[]} */
  const stack = [...entries];
  while (stack.length > 0) {
    const file = stack.pop();
    if (!file || reachable.has(file) || !fs.existsSync(file)) continue;
    reachable.add(file);
    for (const dep of relativeImports(file)) stack.push(dep);
  }

  const production = [
    ...listFiles(path.join(repoRoot, "algorithms"), (n) => n.endsWith(".mjs")),
    ...listFiles(path.join(repoRoot, "packages", "sdk", "contract"), (n) => n.endsWith(".mjs")),
    ...listFiles(path.join(repoRoot, "packages", "sdk"), (n) => n.endsWith(".mjs")),
    ...listFiles(path.join(repoRoot, "scripts"), (n) => n.endsWith(".mjs")),
  ];
  const keep = (wiringCfg?.keep ?? []).map((k) => k.path);
  const unreachable = production.filter((f) => !reachable.has(f));
  const keptUnreachable = unreachable.filter((f) => keep.some((pattern) => matches(rel(f), pattern)));
  const unreachableNotKept = unreachable.filter((f) => !keptUnreachable.includes(f)).map(rel);

  return { reachable: [...reachable].map(rel), unreachableNotKept, keptUnreachable: keptUnreachable.map(rel), missingEntries };
}

/** 解析一条 import 说明符到磁盘文件；解析不了（node: / 第三方包）→ null。 */
function resolveImport(file, spec) {
  if (spec.startsWith(".")) return path.resolve(path.dirname(file), spec);
  for (const [name, dir] of Object.entries(WORKSPACE_PACKAGES)) {
    if (spec === name) return path.join(dir, "index.mjs");
    if (spec.startsWith(`${name}/`)) {
      const resolved = path.join(dir, spec.slice(name.length + 1));
      // 子路径可以指向目录（例如 …-sdk/flows → flows/index.mjs）：resolver 对目录补 index.mjs，
      // 否则后面的 readFileSync 会 EISDIR。
      try {
        if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) return path.join(resolved, "index.mjs");
      } catch {
        /* 让调用方按文件处理 */
      }
      return resolved;
    }
  }
  if (spec === ROOT_PACKAGE) return path.join(repoRoot, "index.js");
  if (spec === `${ROOT_PACKAGE}/contract`) return path.join(repoRoot, "contract-shim.mjs");
  return null;
}

/** @param {string} file @returns {string[]} */
function relativeImports(file) {
  const src = fs.readFileSync(file, "utf8");
  /** @type {string[]} */
  const out = [];
  for (const match of src.matchAll(/(?:from\s*|import\s*\(\s*)["']([^"']+)["']/g)) {
    const resolved = resolveImport(file, match[1]);
    if (resolved) out.push(resolved);
  }
  return out;
}

/** @param {string} dir @param {(name:string)=>boolean} filter @returns {string[]} */
function listFiles(dir, filter) {
  if (!fs.existsSync(dir)) return [];
  /** @type {string[]} */
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full, filter));
    else if (filter(entry.name)) out.push(full);
  }
  return out;
}

/** @param {string} abs */
function rel(abs) {
  return path.relative(repoRoot, abs).replaceAll("\\", "/");
}

/** 极简 glob：只支持 `**` 结尾与精确路径。够用即可，不做通用实现。 */
function matches(relPath, pattern) {
  if (pattern.endsWith("/**")) return relPath === pattern.slice(0, -3) || relPath.startsWith(`${pattern.slice(0, -3)}/`);
  return relPath === pattern;
}

/** @param {any} a @param {any} b @param {string} [prefix] @returns {string[]} */
function diffJson(a, b, prefix = "") {
  const out = [];
  if (a === b) return out;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== "object") {
    out.push(`${prefix || "<root>"}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`);
    return out;
  }
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) out.push(...diffJson(a[key], b[key], prefix ? `${prefix}.${key}` : key));
  return out;
}

/** @param {any} rep */
function printReport(rep) {
  const lines = [`wiring gate · root=${rep.root}`, ""];
  for (const section of rep.sections) {
    lines.push(section.title);
    for (const item of section.items) {
      lines.push(`  ${item.ok ? "✓" : "✗"} ${item.name} — ${item.detail}`);
    }
    lines.push("");
  }
  lines.push(
    `result: ${rep.ok ? "PASS" : "FAIL"} · unsettled=${rep.counts.unsettled} (max ${rep.ratchet.maxUnsettled}) · todo=${rep.ratchet.maxTodo}`,
  );
  process.stdout.write(`${lines.join("\n")}\n`);
}
