import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (...p) => fs.readFileSync(path.join(root, ...p), "utf8");

/** 提取一个 .mjs 的 import 说明符（静态 + 动态 + 副作用 import）。 */
function importsOf(file) {
  const src = fs.readFileSync(file, "utf8");
  const out = [];
  // 只认真正的 import 语句（同行的 from "…" / 裸副作用 import "…" / 动态 import("…")），避免注释里的 from 误匹配
  for (const m of src.matchAll(/^\s*import\b[^\n]*?\bfrom\s*["']([^"']+)["']/gm)) out.push(m[1]);
  for (const m of src.matchAll(/^\s*import\s+["']([^"']+)["']/gm)) out.push(m[1]);
  for (const m of src.matchAll(/\bimport\s*\(\s*["']([^"']+)["']\s*\)/g)) out.push(m[1]);
  return out;
}

function walk(dir, filter, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, filter, out);
    else if (filter(entry.name)) out.push(full);
  }
  return out;
}

test("workspace 结构：一个 SDK 包 packages/sdk（contract/ + algorithms/ + service/authoring）；根主包只依赖它", () => {
  const ws = read("pnpm-workspace.yaml");
  assert.match(ws, /packages:\s*\n\s*-\s*["']?packages\/\*["']?/);
  assert.equal(fs.existsSync(path.join(root, "packages", "contract")), false, "packages/contract 已合并进 packages/sdk/contract");
  const pkgDirs = fs.readdirSync(path.join(root, "packages"), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  assert.deepEqual(pkgDirs, ["sdk"]);

  const rootPkg = JSON.parse(read("package.json"));
  assert.deepEqual(rootPkg.dependencies, { "@morning-start/dsh-context-forge-sdk": "workspace:*" });
  assert.equal(rootPkg.name, "@morning-start/dsh-context-forge");
  assert.equal(rootPkg.exports["./contract"], "./contract-shim.mjs");
  assert.ok(rootPkg.files.includes("contract-shim.mjs"));
  assert.equal(rootPkg.files.includes("contract"), false, "根 package 不再带旧的 contract/ 目录");
  assert.equal(rootPkg.files.includes("algorithms"), false, "根 package 不再带旧的 algorithms/ 目录");

  const corePkg = JSON.parse(read("packages", "sdk", "package.json"));
  assert.equal(corePkg.name, "@morning-start/dsh-context-forge-sdk");
  assert.equal(corePkg.dependencies, undefined, "SDK 一个包自含两层，不再依赖其它包");
  assert.equal(corePkg.exports["."], "./index.mjs");
  assert.equal(corePkg.exports["./contract"], "./contract/index.mjs");
  assert.equal(corePkg.exports["./algorithms"], "./algorithms/index.mjs");
  assert.equal(corePkg.exports["./contract/*"], "./contract/*");
  assert.equal(corePkg.exports["./algorithms/*"], "./algorithms/*");
  assert.equal(corePkg.exports["./service.mjs"], "./service.mjs");
  assert.equal(corePkg.exports["./authoring.mjs"], "./authoring.mjs");
  assert.deepEqual(corePkg.files, ["*.mjs", "contract", "algorithms"]);
  assert.equal(fs.existsSync(path.join(root, "packages", "sdk", "contract", "names.mjs")), true);
  assert.equal(fs.existsSync(path.join(root, "packages", "sdk", "algorithms", "memory-lexical.mjs")), true);
  assert.equal(fs.existsSync(path.join(root, "packages", "sdk", "service.mjs")), true);
  assert.equal(fs.existsSync(path.join(root, "packages", "sdk", "authoring.mjs")), true);
  const indexSrc = read("packages", "sdk", "index.mjs");
  for (const line of ['export * from "./contract/index.mjs"', 'export * from "./algorithms/index.mjs"', 'export * from "./service.mjs"', 'export * from "./authoring.mjs"']) {
    assert.ok(indexSrc.includes(line), `SDK 入口缺 ${line}`);
  }
});

test("边界：contract 层零跨层依赖（只 import node: 或 contract 内的相对模块）；algorithms 层只 import ../contract/ 或 node:", () => {
  const contractDir = path.join(root, "packages", "sdk", "contract");
  const contractFiles = walk(contractDir, (n) => n.endsWith(".mjs"));
  assert.ok(contractFiles.length >= 18, `expected many contract modules, got ${contractFiles.length}`);
  for (const file of contractFiles) {
    for (const spec of importsOf(file)) {
      const rel = path.relative(contractDir, file).replaceAll("\\", "/");
      assert.equal(spec.startsWith("node:") || spec.startsWith("./"), true, `contract/${rel} 只能 import node: 或 contract 内的 ./…，却 import 了 ${spec}`);
    }
  }

  const algDir = path.join(root, "packages", "sdk", "algorithms");
  const algFiles = walk(algDir, (n) => n.endsWith(".mjs"));
  assert.ok(algFiles.length >= 6, `expected builtin algorithms, got ${algFiles.length}`);
  for (const file of algFiles) {
    for (const spec of importsOf(file)) {
      const ok = spec.startsWith("node:") || spec.startsWith("../contract/") || spec.startsWith("./");
      assert.equal(ok, true, `algorithms/${path.basename(file)} 只能 import ../contract/ 或 node:，却 import 了 ${spec}`);
    }
  }
});

test("引用：根与子包不再引用已删除的 -contract 包名或跨包相对路径；旧 ./contract 出口仍经 shim 转发到 core/contract", () => {
  const files = [
    path.join(root, "index.js"),
    path.join(root, "contract-shim.mjs"),
    ...walk(path.join(root, "plugin"), (n) => n.endsWith(".mjs")),
    ...walk(path.join(root, "scripts"), (n) => n.endsWith(".mjs")),
    ...walk(path.join(root, "test"), (n) => n.endsWith(".mjs")),
    ...walk(path.join(root, "packages", "sdk"), (n) => n.endsWith(".mjs")),
  ];
  const OLD_PKG = "@morning-start/dsh-context-forge-" + "contract";
  for (const file of files) {
    const src = fs.readFileSync(file, "utf8");
    assert.equal(src.includes(OLD_PKG), false, `${path.relative(root, file)} 还引用已合并掉的 -contract 包名`);
    // 测试可自由用 ../ 相对导入；algorithms/ 在本包内用 ../contract/ 是合法形态（上面单独守它的边界）
    if (file.includes(`${path.sep}test${path.sep}`)) continue;
    if (file.startsWith(path.join(root, "packages", "sdk", "algorithms"))) continue;
    assert.equal(/from\s+["']\.\.\/contract\//.test(src), false, `${path.relative(root, file)} 还有跨包相对 ../contract/ import`);
    assert.equal(/from\s+["']\.\.\/algorithms\//.test(src), false, `${path.relative(root, file)} 还有跨包相对 ../algorithms/ import`);
  }
  const shim = read("contract-shim.mjs");
  assert.match(shim, /export \* from "@morning-start\/dsh-context-forge-sdk\/contract\/index\.mjs"/);
  // 根脚本/插件里的裸包名只应指向 -core 的 contract/ 或 algorithms/ 子路径
  const coreSpecs = new Set();
  for (const file of [...walk(path.join(root, "plugin"), (n) => n.endsWith(".mjs")), ...walk(path.join(root, "scripts"), (n) => n.endsWith(".mjs")), path.join(root, "index.js")]) {
    for (const spec of importsOf(file)) if (spec.startsWith("@morning-start/dsh-context-forge-sdk")) coreSpecs.add(spec);
  }
  assert.ok(coreSpecs.size > 0);
  for (const spec of coreSpecs) {
    const rest = spec.slice("@morning-start/dsh-context-forge-sdk".length);
    const ok = rest === "" || rest === "/index.mjs" || rest === "/contract" || rest.startsWith("/contract/") || rest.startsWith("/algorithms/");
    assert.equal(ok, true, `非法的 core 子路径: ${spec}`);
  }
});
