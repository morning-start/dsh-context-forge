# Caption: 项目结构调整 — pnpm workspace 拆包（v1.9.2，纯结构）

- Task: 用户 2026-12-24「调整一下整体项目结构 参考 @初始化 dsh-factory 插件项目 用pnpm workplace」→ 参考 dsh-factory 初始化会话定的方向（pnpm workspace、主包在根、子包在 `packages/`、契约单独成包），把本仓拆成根主包 + `packages/contract` + `packages/core`；只改结构与引用，不改运行时行为。设计 `docs/design/13-项目结构workspace.md`。
- Criteria:
  - C1 workspace：`pnpm-workspace.yaml`（`packages/*`）+ `pnpm install` 成功、`pnpm-lock.yaml` 入库、`pnpm -r list --depth -1` 三个包。
  - C2 拆包：`contract/` → `packages/contract`（包名 `@morning-start/dsh-context-forge-contract`，0.1.0，零依赖）；`algorithms/` → `packages/core`（包名 `@morning-start/dsh-context-forge-core`，0.1.0，依赖 contract）；根 `package.json` `dependencies` 两个 `workspace:*`、`files` 去掉旧目录、加 `contract-shim.mjs`；`exports["./contract"]` → shim。
  - C3 引用：根 `index.js`/`plugin`/`scripts`/`test` 与 `packages/core` 全部改为裸包名（无跨包相对路径）；`contract-shim.mjs` 兼容旧出口（`claims-gate.test` 自引用 `@morning-start/dsh-context-forge/contract` 通过；longmemory 仍按旧出口解析）。
  - C4 门禁：`scripts/wiring.mjs` 解析 workspace 裸包名可达、生产目录含两子包、wiring.json keep / closed-set 路径更新；`pnpm test` → 198 pass / 0 fail；`pnpm run gate` PASS（unsettled=9 max 9 todo=3）。
  - C5 打包：`pnpm pack` 到临时目录 → root/core 的 `workspace:*` 被改写为 `0.1.0`；root tarball 含 `contract-shim.mjs`、不含 `contract/` `algorithms/` `packages/`。
  - C6 文档：README 加「项目结构（pnpm workspace）」并更新路径；design 13 + 本台账 + Close；提交。
- Gate: `pnpm install`；`pnpm test`；`pnpm run gate`；`node scripts/wiring.mjs --check --root packages/contract/fixtures`；`pnpm pack --dry-run`。
- Flow: changing code
- Approved: 用户 2026-12-24 指令；参照 dsh-factory 初始化会话的 workspace 方向。

## Plan

- [x] 1. `git mv contract → packages/contract`、`algorithms → packages/core`；新增两个子包 `package.json`、`packages/contract/index.mjs`、根 `contract-shim.mjs`、`pnpm-workspace.yaml`
- [x] 2. 脚本重写 43 个文件的 import 为裸包名；根 `package.json` dependencies/exports/files；`pnpm install`
- [x] 3. 适配门禁与路径：`scripts/wiring.mjs`（workspace 解析 + 生产目录 + 路径）、`scripts/gen-closed-set.mjs`、`packages/contract/wiring.json` keep、7 个测试 literal 路径
- [x] 4. `pnpm test` / `pnpm run gate` 绿；`pnpm pack` 校验 workspace 版本改写与 tarball 内容
- [x] 5. README 结构段与路径、design 13、台账 + Close；提交

## Entries

## 1. 拆包与 import 重写

- Saw: 参考仓 `dsh-factory` 目前仍是单包骨架（`b7bd0b3`，无 `pnpm-workspace.yaml`）；其初始化会话里定的方向是「单仓多包（pnpm workspace）、主包仍在根、子包放 `packages/`、contract 单独成包、命名 `@morning-start/<name>-contract` / `-core`」。本仓 `contract/` 28 文件、`algorithms/` 6 文件；`../contract/` 被 39 个文件 import、`../algorithms/` 被 15 个文件 import（index.js / scripts / test）；`package.json` 的 `exports["./contract"]` 指向 `./contract/conformance.mjs`，longmemory `extraction-gate.mjs` 依赖 `@morning-start/dsh-context-forge/contract`。
- Did: `git mv contract packages/contract`、`git mv algorithms packages/core`；新增 `pnpm-workspace.yaml`（`packages: ["packages/*"]`）；`packages/contract/package.json`（name `@morning-start/dsh-context-forge-contract` v0.1.0，零依赖，exports `.`→`index.mjs`、`./*.mjs`、`./*.json`）；`packages/contract/index.mjs`（`export * from "./conformance.mjs"`）；`packages/core/package.json`（name `@morning-start/dsh-context-forge-core` v0.1.0，dep contract `workspace:*`，exports `.`→`index.mjs`、`./*.mjs`）；根 `contract-shim.mjs`（`export * from "@morning-start/dsh-context-forge-contract"`）；根 package.json：`exports["./contract"]`→`./contract-shim.mjs`、`files` 去 `algorithms`/`contract` 加 `contract-shim.mjs`、`dependencies` 两个 `workspace:*`。脚本把 packages/core 与根 index.js/plugin/scripts/test 中的 `../contract/` → `@morning-start/dsh-context-forge-contract/`、`../algorithms/`（及 index.js 的 `./algorithms/`）→ `@morning-start/dsh-context-forge-core/`（共 43 个文件改动）。
- Evidence: `pnpm install`（pnpm 12.11.2）→ Scope all 3 workspace projects、+ contract ← packages/contract、+ core ← packages/core、Done 107ms；`pnpm-lock.yaml`（lockfileVersion 9.0，importers . / packages/contract / packages/core）；`pnpm -r list --depth -1` → 三个包（root 0.1.2、contract 0.1.0、core 0.1.0）；`Test-Path node_modules/@morning-start/...` 链接在；`dsh-gokifu-longmemory` junction 被 pnpm 保留（可选交叉验证仍可跑）。
- Outcome: done

## 2. 门禁/路径适配

- Saw: 首次跑门禁报 `ReferenceError: Cannot access 'WORKSPACE_PACKAGES' before initialization`（常量声明在 `scanWiring()` 调用之后）→ 把 `WORKSPACE_PACKAGES`/`ROOT_PACKAGE` 移到 `repoRoot` 之后；随后 D 段只剩 `packages/contract/index.mjs` 不可达（没人 import 包根）；把 `contract-shim.mjs` 改为 `export * from "@morning-start/dsh-context-forge-contract"`（走包根 `index.mjs`）→ 可达。
- Did: `scripts/wiring.mjs`：imports 改裸包名；`wiringPath`→`packages/contract/wiring.json`；closed-set 漂移比对→`packages/contract/closed-set.json`；production 列表加 `packages/contract`、`packages/core`；新增 `WORKSPACE_PACKAGES`、`ROOT_PACKAGE`、`resolveImport()`（相对路径 + workspace 裸包名 + root 自引用 `@morning-start/dsh-context-forge/contract` → `contract-shim.mjs`），`relativeImports` 用 `resolveImport` 取全部 import 说明符。`scripts/gen-closed-set.mjs` target→`packages/contract/closed-set.json`。`packages/contract/wiring.json` keep：`contract/fixtures/**`→`packages/contract/fixtures/**`、`contract/classify.mjs`→`packages/contract/classify.mjs`。测试 literal 路径：claims.test（fixtures）、fixtures.test（fx）、reconcile.test（fixtureGraph 多行）、rename.test（read("packages","contract","schema.json")）、session-log.test、validate.test（validate.mjs/schema.json/closed-set.json）、wiring.test（fixtures、"contract/fixtures" CLI 参数 ×3、wiring.json 读取）。
- Evidence: `node scripts/wiring.mjs --check --root packages/contract/fixtures` → PASS · unsettled=4 (max 9) · todo=3，D 段「73 个可达 / keep 放行 0 个」，E 段 compression providers=2 callers=1、memory 2/1、extraction 1/1；`pnpm test` → tests 198 · pass 198 · fail 0；`pnpm run gate` → PASS · unsettled=9 (max 9) · todo=3。
- Outcome: done

## 3. 打包校验

- Evidence: `pnpm pack --dry-run` root 列 `contract-shim.mjs`、`index.js`、`client.js`、`LICENSE`（无 contract/、algorithms/、packages/）；`pnpm pack` 到 `tmp/packs`（后删）解包 package.json：root = `@morning-start/dsh-context-forge@0.1.2` deps `{"…-contract":"0.1.0","…-core":"0.1.0"}`；contract = `…-contract@0.1.0` deps {} files 3；core = `…-core@0.1.0` deps `{"…-contract":"0.1.0"}` files 1。tarball 大小：root 248518、contract 49774、core 12037。
- Outcome: done。**未发布**（本轮只调结构；新结构发布要用 `pnpm publish` 且先发 contract、core 再发 root）。

## 4. 文档

- Did: README 顶部新增「项目结构（pnpm workspace）」段（目录树 / 依赖方向 / 发布顺序 / 常用 pnpm 命令），并把正文中的 `contract/…`、`algorithms/…` 路径改成 `packages/contract/…`、`packages/core/…`（`@morning-start/dsh-context-forge/contract` 旧出口不动）；design 13；本台账。
- Outcome: done。

## Close

**Gate**（2026-12-24）：

```
pnpm install                                → 3 workspace projects；lockfile 入库
pnpm test                                   → tests 198 · pass 198 · fail 0
pnpm run gate                               → PASS · unsettled=9 (max 9) · todo=3
node scripts/wiring.mjs --check --root packages/contract/fixtures → PASS · unsettled=4 · todo=3
                                               D 段 73 个可达 / keep 放行 0；E 段 compression 2/1、memory 2/1、extraction 1/1
pnpm pack（root + contract + core）          → workspace:* 改写为 0.1.0；root tarball 含 contract-shim.mjs，无 packages/contract / algorithms
```

**结构**：

```
@morning-start/dsh-context-forge@0.1.2        根（DSH 插件：index.js / client.js / plugin / scripts / test / docs / contract-shim.mjs）
@morning-start/dsh-context-forge-contract@0.1.0  packages/contract（零依赖，原 contract/）
@morning-start/dsh-context-forge-core@0.1.0      packages/core（依赖 contract，原 algorithms/）
```

**未做 / 边界**：未发布新版（npm latest 仍将是拆包前的 0.1.2 单包；新 root 依赖两个未发布子包，发布需 `pnpm publish` 且顺序 contract → core → root）；未把测试迁入各子包（仍在根 test/，用 workspace 包名导入）；未做 TypeScript / turborepo / changesets；未改任何运行时行为/存储路径/契约版本（仍 1.8）；历史 docs/caption 里的旧路径保留原样。
