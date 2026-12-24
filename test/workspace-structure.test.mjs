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
  for (const m of src.matchAll(/\bimport\s*\(\s*["']([^"']+)["']/g)) out.push(m[1]);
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

test("workspace 结构：SDK 只含通用层（契约 + kit + 接入面），内置算法在根主包 algorithms/", () => {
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
  // v1.9.11：内置算法是根主包自己的 provider，随根包发布；SDK 里不再有 algorithms/
  assert.equal(rootPkg.files.includes("algorithms"), true, "根 package 要带 algorithms/（内置算法）");
  assert.equal(rootPkg.exports["./algorithms"], "./algorithms/index.mjs");
  assert.equal(rootPkg.exports["./algorithms/*"], "./algorithms/*");

  const corePkg = JSON.parse(read("packages", "sdk", "package.json"));
  assert.equal(corePkg.name, "@morning-start/dsh-context-forge-sdk");
  assert.equal(corePkg.dependencies, undefined, "SDK 零第三方依赖（只 import node: 与自身 contract）");
  assert.equal(corePkg.exports["."], "./index.mjs");
  assert.equal(corePkg.exports["./contract"], "./contract/index.mjs");
  assert.equal(corePkg.exports["./contract/*"], "./contract/*");
  assert.equal(corePkg.exports["./service.mjs"], "./service.mjs");
  assert.equal(corePkg.exports["./authoring.mjs"], "./authoring.mjs");
  assert.equal(corePkg.exports["./algorithms"], undefined, "SDK 不再导出 algorithms");
  assert.equal(corePkg.exports["./algorithms/*"], undefined, "SDK 不再导出 algorithms/*");
  // v1.9.12：SDK 拆成独立半（kit：contract/infra/engine/ports/flows/testing）+ 接入半（service/authoring）
  for (const [sub, target] of [
    ["./infra", "./infra/index.mjs"],
    ["./engine", "./engine/index.mjs"],
    ["./ports", "./ports/index.mjs"],
    ["./flows", "./flows/index.mjs"],
    ["./testing", "./testing/index.mjs"],
  ]) {
    assert.equal(corePkg.exports[sub], target, `SDK 缺少 ${sub} 出口`);
    assert.equal(corePkg.exports[`${sub}/*`], `./${sub.slice(2)}/*`, `SDK 缺少 ${sub}/* 出口`);
  }
  assert.ok(corePkg.files.includes("contract"));
  for (const dir of ["infra", "engine", "ports", "flows", "testing"]) assert.ok(corePkg.files.includes(dir), `SDK files 缺 ${dir}`);
  assert.equal(fs.existsSync(path.join(root, "packages", "sdk", "algorithms")), false, "SDK 内不得再有 algorithms/");
  assert.equal(fs.existsSync(path.join(root, "packages", "sdk", "contract", "names.mjs")), true);
  assert.equal(fs.existsSync(path.join(root, "packages", "sdk", "service.mjs")), true);
  assert.equal(fs.existsSync(path.join(root, "packages", "sdk", "authoring.mjs")), true);
  for (const sub of ["infra", "engine", "ports", "flows", "testing"]) {
    assert.equal(fs.existsSync(path.join(root, "packages", "sdk", sub)), true, `SDK 缺 kit 目录 ${sub}/`);
  }
  assert.equal(fs.existsSync(path.join(root, "algorithms", "memory-lexical.mjs")), true);
  assert.equal(fs.existsSync(path.join(root, "algorithms", "index.mjs")), true);
  const indexSrc = read("packages", "sdk", "index.mjs");
  for (const line of ['export * from "./contract/index.mjs"', 'export * from "./service.mjs"', 'export * from "./authoring.mjs"']) {
    assert.ok(indexSrc.includes(line), `SDK 入口缺 ${line}`);
  }
  assert.equal(indexSrc.includes('export * from "./algorithms/index.mjs"'), false, "SDK 入口不得再重导出算法");
  assert.equal(/from\s+["'][^"']*algorithms/.test(indexSrc.replace(/\/\*[\s\S]*?\*\//g, "")), false);
});

test("边界：SDK 各层只 import node: / 包内相对路径；根 algorithms 只 import node: / ./ / SDK contract；SDK 不引用内置算法", () => {
  const contractDir = path.join(root, "packages", "sdk", "contract");
  const contractFiles = walk(contractDir, (n) => n.endsWith(".mjs"));
  assert.ok(contractFiles.length >= 18, `expected many contract modules, got ${contractFiles.length}`);
  for (const file of contractFiles) {
    for (const spec of importsOf(file)) {
      const rel = path.relative(contractDir, file).replaceAll("\\", "/");
      assert.equal(spec.startsWith("node:") || spec.startsWith("./"), true, `contract/${rel} 只能 import node: 或 contract 内的 ./…，却 import 了 ${spec}`);
    }
  }

  // SDK 全层（顶层 *.mjs + contract/infra/engine/ports/flows/testing）只允许 import node: 与包内相对路径；
  // 任何裸包名 / DSH / Cordis / 第三方依赖都算越界（kit 必须能单独在普通 Node 里 import）。
  const sdkFiles = [
    ...walk(path.join(root, "packages", "sdk"), (n) => n.endsWith(".mjs"), []),
  ];
  const sdkRoot = path.join(root, "packages", "sdk");
  for (const file of sdkFiles) {
    for (const spec of importsOf(file)) {
      const relativeOk = spec.startsWith(".") && path.resolve(path.dirname(file), spec).startsWith(sdkRoot + path.sep);
      const ok = spec.startsWith("node:") || relativeOk;
      assert.equal(ok, true, `${path.relative(root, file)} 只能 import node: 或包内相对路径，却 import 了 ${spec}`);
    }
  }

  // 依赖方向：独立半（contract/infra/engine/ports/flows/testing）不得 import 接入半（service/authoring/index）。
  for (const dir of ["contract", "infra", "engine", "ports", "flows", "testing"]) {
    for (const file of walk(path.join(sdkRoot, dir), (n) => n.endsWith(".mjs"))) {
      const src = fs.readFileSync(file, "utf8");
      for (const forbidden of ["service.mjs", "authoring.mjs", "../index.mjs", "../../index.mjs"]) {
        assert.equal(
          new RegExp(`from\\s+["'][^"']*${forbidden.replace(".", "\\.")}["']`).test(src),
          false,
          `${path.relative(root, file)} 越层 import 了接入半 ${forbidden}`,
        );
      }
    }
  }

  const algDir = path.join(root, "algorithms");
  const algFiles = walk(algDir, (n) => n.endsWith(".mjs"));
  assert.ok(algFiles.length >= 6, `expected builtin algorithms, got ${algFiles.length}`);
  for (const file of algFiles) {
    for (const spec of importsOf(file)) {
      const ok = spec.startsWith("node:") || spec.startsWith("./") || spec.startsWith("@morning-start/dsh-context-forge-sdk/contract/");
      assert.equal(ok, true, `algorithms/${path.basename(file)} 只能 import SDK contract / 本目录 ./ / node:，却 import 了 ${spec}`);
    }
  }
});

test("引用：根与子包不再引用已删除的 -contract 包名；旧 ./contract 出口经 shim 转发；宿主/脚本/测试不再经 SDK 拿内置算法", () => {
  const files = [
    path.join(root, "index.js"),
    path.join(root, "contract-shim.mjs"),
    ...walk(path.join(root, "plugin"), (n) => n.endsWith(".mjs")),
    ...walk(path.join(root, "scripts"), (n) => n.endsWith(".mjs")),
    ...walk(path.join(root, "test"), (n) => n.endsWith(".mjs")),
    ...walk(path.join(root, "algorithms"), (n) => n.endsWith(".mjs")),
    ...walk(path.join(root, "packages", "sdk"), (n) => n.endsWith(".mjs")),
  ];
  const OLD_PKG = "@morning-start/dsh-context-forge-" + "contract";
  const SDK_ALG = "@morning-start/dsh-context-forge-sdk/" + "algorithms";
  for (const file of files) {
    const src = fs.readFileSync(file, "utf8");
    assert.equal(src.includes(OLD_PKG), false, `${path.relative(root, file)} 还引用已合并掉的 -contract 包名`);
    assert.equal(src.includes(SDK_ALG), false, `${path.relative(root, file)} 还在经 SDK 拿内置算法`);
    // 测试与根 scripts/ 可用 ../ 相对导入本包模块（脚本本来就在根包内，直接引 ../algorithms/ 是合法消费）；
    // 其余生产文件（plugin/index.js/sdk/algorithms）不得再用跨包相对 ../contract/ 或 ../algorithms/
    if (file.includes(`${path.sep}test${path.sep}`)) continue;
    // SDK 包内 kit 层之间用 ../contract/ 这类包内相对路径是合法依赖（见上面的依赖方向断言）；
    // 「跨包相对」只针对宿主/根模块引用 SDK 的写法。
    const isSdkFile = file.startsWith(path.join(root, "packages", "sdk") + path.sep);
    if (!isSdkFile) {
      assert.equal(/from\s+["']\.\.\/contract\//.test(src), false, `${path.relative(root, file)} 还有跨包相对 ../contract/ import`);
    }
    if (!file.startsWith(path.join(root, "scripts") + path.sep)) {
      assert.equal(/from\s+["']\.\.\/algorithms\//.test(src), false, `${path.relative(root, file)} 还有跨包相对 ../algorithms/ import`);
    }
  }
  const shim = read("contract-shim.mjs");
  assert.match(shim, /export \* from "@morning-start\/dsh-context-forge-sdk\/contract\/index\.mjs"/);
  // 根脚本/插件里的 SDK 裸包名只应指向公开面：入口、contract/*、kit 子路径、service/authoring
  const sdkSpecs = new Set();
  for (const file of [...walk(path.join(root, "plugin"), (n) => n.endsWith(".mjs")), ...walk(path.join(root, "scripts"), (n) => n.endsWith(".mjs")), path.join(root, "index.js")]) {
    for (const spec of importsOf(file)) if (spec.startsWith("@morning-start/dsh-context-forge-sdk")) sdkSpecs.add(spec);
  }
  assert.ok(sdkSpecs.size > 0);
  for (const spec of sdkSpecs) {
    const rest = spec.slice("@morning-start/dsh-context-forge-sdk".length);
    const ok = rest === "" || rest === "/index.mjs" || rest === "/contract" || rest.startsWith("/contract/")
      || rest === "/service.mjs" || rest === "/authoring.mjs"
      || ["/infra", "/engine", "/ports", "/flows", "/testing"].some((p) => rest === p || rest.startsWith(`${p}/`));
    assert.equal(ok, true, `非法的 SDK 子路径: ${spec}`);
  }
});
