# 13 · 项目结构调整：pnpm workspace 拆包（v1.9.2）

> **结构已被 [22-SDK边界修正-算法移出SDK.md](22-SDK边界修正-算法移出SDK.md)（v1.9.11）部分取代**：现在唯一子包 SDK 只含通用层（contract + service/authoring）；内置算法在根主包 `algorithms/`。本文保留为当时记录。
>
> 2026-12-23。用户：「调整一下整体项目结构 参考 @初始化 dsh-factory 插件项目 用pnpm workplace」。
> 参照 dsh-factory 初始化会话里定的方向：单仓多包（pnpm workspace）、主包仍在根目录、子包放 `packages/`、契约单独成包；
> **只调结构，不改行为**（契约版本仍 1.8、运行逻辑/状态路径/设置页均不变）。

## 1 · 目标结构

```
dsh-context-forge/                    [根] @morning-start/dsh-context-forge 0.1.2（DSH 插件，私有? 否，继续可发布）
├─ pnpm-workspace.yaml                packages: ["packages/*"]
├─ pnpm-lock.yaml                     importers: ., packages/contract, packages/sdk
├─ index.js / client.js / cordis.patch.yml / contract-shim.mjs
├─ plugin/  scripts/  test/  docs/
└─ packages/
   ├─ contract/                       @morning-start/dsh-context-forge-contract 0.1.0（零依赖）
   │   ├─ package.json  index.mjs（重导出 conformance）
   │   ├─ *.mjs（原 contract/：names/validate/schema/scope/conformance/provider/registry/selection/catalog/
   │   │          memory-auto/digest-message/auto/auto-range/tokens/claims/classify/session-log/scan-graphs …）
   │   ├─ closed-set.json  schema.json  wiring.json
   │   └─ fixtures/（原 contract/fixtures）
   └─ core/                           @morning-start/dsh-context-forge-sdk 0.1.0（依赖 contract；原 algorithms/）
       ├─ package.json  index.mjs（REGISTRY / BUILTIN / DEFAULT_*）
       └─ compression-*.mjs  memory-*.mjs  extraction-constraint.mjs
```

依赖方向：`core → contract`；root → contract + core；contract 零依赖（只有 node: 内置模块）。

## 2 · 决策

- **D-130 主包在根、子包在 packages/**：沿用 dsh-factory 会话里「主包仍在根目录，子包放 packages/」的结论；不把插件挪进 `packages/context-forge`
  （避免动 47 个文件里 `../contract/` 之外的更多路径、`cordis.patch.yml`、发布入口和 README 的命令面）。根包同时是 workspace root 与主包。
- **D-131 拆两层：contract（契约）+ core（内置算法）**：
  - contract = 纯规则/形状/端口/校验/策略：第三方的算法作者只依赖它（对应 dsh-factory 的 `-contract` 包）；
  - core = 内置算法 + REGISTRY（原 `algorithms/`）：只依赖 contract，不依赖 DSH —— 对应 dsh-factory 计划里的 `-core`；
  - DSH 适配、状态、claim store、CLI、测试留在根主包。**不做** TypeScript 迁移、不引入 turborepo、不拆 claim-store。
- **D-132 子包导出**：`@morning-start/dsh-context-forge-contract` → `.` 指向 `index.mjs`（`export * from "./conformance.mjs"`，与旧 `./contract` 出口等面），
  `./*.mjs` / `./*.json` 子路径直通；`-core` → `.` = `index.mjs`，`./*.mjs` 子路径直通。所有外部/内部 import 用**裸包名**（不用相对路径跨包）：
  例 `import { isScopeVisible } from "@morning-start/dsh-context-forge-contract/scope.mjs"`。
- **D-133 兼容出口 `./contract`**：根 `package.json` 的 `exports["./contract"]` → `contract-shim.mjs`，它 `export * from "@morning-start/dsh-context-forge-contract"`。
  longmemory 等外部消费者继续 `import("@morning-start/dsh-context-forge/contract")` 拿到 `claimsGate` 等；shim 只是转发，不是第二份实现。
- **D-134 根依赖写法**：根 `dependencies` 用 `workspace:*` 引用两个子包；`pnpm pack` / `pnpm publish` 会把它们改写成实际版本（实测 root tarball → `contract:"0.1.0"`, `core:"0.1.0"`；core tarball → `contract:"0.1.0"`）。
  `npm pack` 不会改写 workspace 协议 ⇒ 发版用 `pnpm publish`（顺序：contract → core → root）。**本轮没有发新版 / 没有重新发布**；npm 上 0.1.2 是拆包前单包版。
- **D-135 门禁适配 workspace**：`scripts/wiring.mjs` 原来只沿相对 import 做可达性扫描、生产目录写死 `contract/`；改为：
  - `WORKSPACE_PACKAGES` 把 `@morning-start/dsh-context-forge-contract` → `packages/contract`、`-core` → `packages/sdk`；`resolveImport` 同时解析相对路径与 workspace 裸包名（含 root 自身 `@morning-start/dsh-context-forge/contract` → `contract-shim.mjs`）；
  - 生产目录 = `packages/contract/**/*.mjs` + `packages/sdk/**/*.mjs` + `scripts/**/*.mjs`；
  - `wiring.json`（已随 contract 移到 `packages/contract/wiring.json`）的 `keep` 路径：`contract/fixtures/**` → `packages/contract/fixtures/**`、`contract/classify.mjs` → `packages/contract/classify.mjs`；
  - `gen-closed-set.mjs` 目标改 `packages/contract/closed-set.json`；测试里 literal `contract/...` 路径与 `--root contract/fixtures` 改 `packages/contract/...`。
- **D-136 版本**：根 0.1.2 不动；两个子包各自 0.1.0（新的独立包）。契约版本 `CONTRACT_VERSION` 仍 1.8（不是契约变更）。
- **不改**：`context-forge.json` / `<home>/context-forge/**` / `<home>/memory-context/**` 落盘路径；插件安装名 `@morning-start/dsh-context-forge` 与 `cordis.patch.yml` 行 id。

## 3 · 变更清单（前 → 后）

| 之前 | 之后 |
|---|---|
| `contract/*.mjs` `/contract/*.json` `/contract/fixtures` | `packages/contract/*.mjs` `*.json` `fixtures`（`git mv`，内部相对 import 不变） |
| `algorithms/*.mjs` | `packages/sdk/*.mjs`（`git mv`；`../contract/` → `@morning-start/dsh-context-forge-contract/`） |
| 根 `contract-shim.mjs` | 新增：`export * from "@morning-start/dsh-context-forge-contract"` |
| 根 `package.json`：`files` 含 `algorithms`,`contract`；`exports["./contract"]` → `./contract/conformance.mjs`；无 dependencies | `files` 移除二者、加 `contract-shim.mjs`；`exports["./contract"]` → `./contract-shim.mjs`；`dependencies` 加两个 `workspace:*` |
| 39 个文件 `from "../contract/..."` / `../algorithms/...` | 改成裸包名 `@morning-start/dsh-context-forge-contract/...` / `@morning-start/dsh-context-forge-sdk/...`（43 个文件被脚本重写） |
| 无 `pnpm-workspace.yaml` / 无 lockfile | 新增 `pnpm-workspace.yaml` + `pnpm-lock.yaml`（pnpm 12.11.2；importers 3 个） |

## 4 · 验证（读数见台账）

- `pnpm install` → 3 个 workspace project；node_modules 有 `@morning-start/dsh-context-forge-contract`、`-core` 链接。
- `pnpm test` → **198 pass / 0 fail**；`pnpm run gate` → **PASS · unsettled=9 (max 9) · todo=3**（`wiring --root packages/contract/fixtures` → PASS · unsettled=4）；`pnpm -r list --depth -1` 三个包。
- `pnpm pack`（到临时目录）→ 解包 package.json：root deps `contract:"0.1.0", core:"0.1.0"`；core deps `contract:"0.1.0"`；root tarball 含 `contract-shim.mjs`、无 `contract/`、`algorithms/`、`packages/`。

## 5 · 明确不做 / 留给下一批

- 不发 0.1.3 / 不发布子包（用户没让发；`pnpm publish` 前需先发 contract、core）。
- 不把测试按包拆进 `packages/*/test`（仍在根 test/，通过 workspace 包名导入被测代码；`pnpm -r test` 目前只有根有 test 脚本）。
- 不引入 TypeScript / turborepo / changesets。
- 不迁 docs 里的历史路径（旧台账保留当时记录；README 已更新为新路径）。
- 不改任何运行时行为（契约版本、状态/存储路径、设置页文案都不动）。

## 6 · 修订（2026-12-23 晚）：合并为一个共享核心子包 `-core`（D-137）

用户问「有必要去分开这个契约和核心，分成两个子包吗？还是说一个包就够了？」——结论：**一个包就够**（现阶段）。

- **为什么不拆两个**：
  1. 没有真实消费者「只用 contract、不用 builtins」：我们自己的根主包两者都用；longmemory 只用 `claimsGate`（经根 `./contract` 旧出口，不直接依赖子包）；
  2. 拆两个的代价是实的：两次 `pnpm publish`（contract → core → root）、两个版本要与 `CONTRACT_VERSION`/根版本对齐、workspace 依赖链两跳；而收益只是 contract 包小 ~12KB；
  3. 分层仍然要，但可以是**包内目录 + 边界测试**：`packages/sdk/contract/`（零跨层依赖）、`packages/sdk/algorithms/`（只 import `../contract/…`），
     `test/workspace-structure.test.mjs` 把「contract 只 import node:/./…；algorithms 只 import ../contract/ 或 node:；根不引用旧包名」变成可红的断言；
  4. 以后真有第三方只依赖契约：`contract/` 已自包含（零外层 import），原样 `git mv` 成 `packages/contract` 即可（exports 已经按 `./contract/*`、`./algorithms/*` 分开）。
- **合并后布局**：

```
packages/sdk/                     @morning-start/dsh-context-forge-sdk 0.1.0（唯一子包，无 dependencies）
├─ index.mjs                       export * from "./algorithms/index.mjs"
├─ contract/                       原 packages/contract/*（含 index.mjs、closed-set.json、schema.json、wiring.json、fixtures/）
└─ algorithms/                     原 packages/sdk/*.mjs（FFE/UCF/LCR/RPR/UCE + index.mjs）
```

- **包名/版本**：保留 `@morning-start/dsh-context-forge-sdk`（0.1.0）；`@morning-start/dsh-context-forge-contract` 这个包名**取消未发布**（从未上 npm；只存在了 1 个提交）。
  根 `dependencies` 只剩 `"@morning-start/dsh-context-forge-sdk": "workspace:*"`。
- **core exports**：`"."`→`./index.mjs`、`"./index.mjs"`→`./index.mjs`、`"./contract"`→`./contract/index.mjs`、`"./contract/*"`→`./contract/*`、`"./algorithms"`→`./algorithms/index.mjs`、`"./algorithms/*"`→`./algorithms/*`、`"./package.json"`。
- **import 改写**（31 个文件）：根 `…-contract/x.mjs` → `…-core/contract/x.mjs`；根 `…-core/<alg>.mjs` → `…-core/algorithms/<alg>.mjs`；`packages/sdk/algorithms/*` 的 `…-contract/x` → `../contract/x`；`packages/sdk/index.mjs` 只重导出 algorithms（根 index.js 的 `@…-core/index.mjs` 不变）；root `contract-shim.mjs` → `export * from "@morning-start/dsh-context-forge-sdk/contract/index.mjs"`。
- **门禁**：`scripts/wiring.mjs` 的 `WORKSPACE_PACKAGES` 只留 core 一项（`-core/contract/...`、`-core/algorithms/...` 无需单独映射，按 core + 剩余路径解析）；生产目录 `packages/sdk/**/*.mjs`（递归已覆盖新 contract/algorithms）；`wiring.json` keep 路径 → `packages/sdk/contract/...`；`gen-closed-set.mjs` 目标 → `packages/sdk/contract/closed-set.json`；测试 literal 路径 → `packages/sdk/contract/...`。
- **验证**：`pnpm install`（2 workspace projects）→ `pnpm test` **201 pass / 0 fail**（原 198 + workspace-structure 3 条新断言）；`pnpm run gate` PASS · unsettled=9 · todo=3；`wiring --root packages/sdk/contract/fixtures` PASS · unsettled=4（D 段 75 可达 / keep 0；E 段同前）；`pnpm pack`：root deps 只有 `core: "0.1.0"`（68 项），core 包 38 项含 contract/names.mjs 与 algorithms/index.mjs。
- **未发布**：用户明确「暂时不发布契约和核心」；npm 上 latest 仍 0.1.2（拆包前单包）。`-contract` 包名从未发布。
- **仍然不做**：TypeScript / turborepo / changesets；按包拆 test 目录；发布。

> **后续（v1.9.3，设计 14）**：用户参照 dsh-factory 的 SDK 方向，把 `@morning-start/dsh-context-forge-core` 更名为 `@morning-start/dsh-context-forge-sdk`（`packages/sdk`），并在包内加 `service.mjs` / `authoring.mjs` 作为第三方算法插件的接入面。目录结构（`packages/sdk/{contract,algorithms}`）与本文的层级结论不变，见 `docs/design/14-SDK与第三方接入.md`。
