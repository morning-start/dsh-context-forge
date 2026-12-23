# Caption: workspace 收敛 — 合并为一个共享核心包 `@morning-start/dsh-context-forge-core`

- Task: 用户 2026-12-23「继续完善代码，暂时不发布契约和核心。有必要去分开这个契约和核心，分成两个子包吗？还是说一个包就够了？」→ 结论：**一个包够**；把 `packages/contract` 合并进 `packages/core/{contract,algorithms}`，并用测试守住两层边界；不发布任何包。设计 `docs/design/13-项目结构workspace.md` §6（D-137）。
- Criteria:
  - C1 **一个共享核心子包**：`packages/` 下只剩 `core/`（`@morning-start/dsh-context-forge-core` 0.1.0，无 `dependencies`）；目录 `contract/`（原 contract 全套含 index/closed-set/schema/wiring/fixtures）+ `algorithms/`（原 algorithms 6 文件）+ `index.mjs`（重导出 algorithms index）；exports 含 `.`/`./index.mjs`/`./contract`/`./contract/*`/`./algorithms`/`./algorithms/*`；`packages/contract` 不复存在，`@morning-start/dsh-context-forge-contract` 包名取消（从未发布）。
  - C2 **根只依赖 core**：根 `package.json` `dependencies` = `{ "@morning-start/dsh-context-forge-core": "workspace:*" }`；`exports["./contract"]` 仍指 `contract-shim.mjs`；shim `export * from "@morning-start/dsh-context-forge-core/contract/index.mjs"`。
  - C3 **引用一致**：根（index.js/plugin/scripts/test）与 core 内部 import 更新；不存在对 `@morning-start/dsh-context-forge-contract` 或跨包 `../contract/`、`../algorithms/` 的引用；`pnpm install` → 2 workspace projects；`pnpm-lock.yaml` 只剩 `.` + `packages/core`。
  - C4 **边界可红**：新 `test/workspace-structure.test.mjs` 3 条 —— 结构/依赖断言；contract 只 import `node:` 或 `./…`，algorithms 只 import `../contract/…`/`./…`/`node:`；根不再引用旧包名/跨包相对路径、core 子路径合法。
  - C5 **门禁/测试/打包**：`pnpm test` → 201 pass / 0 fail；`pnpm run gate` → PASS · unsettled=9 (max 9) · todo=3；`wiring --root packages/core/contract/fixtures` → PASS · unsettled=4；`pnpm pack`：root deps `core:"0.1.0"`（68 项，含 `contract-shim.mjs`、无 packages/contract），core 0.1.0 无 deps（38 项，含 contract/names.mjs、algorithms/index.mjs）。
  - C6 **文档**：README「项目结构」段改单 core 两层的树与理由；design 13 §6；本台账 + Close；提交。
- Gate: `pnpm install`；`pnpm test`；`pnpm run gate`；`node scripts/wiring.mjs --check --root packages/core/contract/fixtures`；`pnpm pack` 校验。
- Flow: changing code
- Approved: 用户 2026-12-23「继续完善代码，暂时不发布契约和核心」+ 对两个子包的疑问。

## Plan

- [x] 1. `git mv`：`packages/core/*.mjs` → `packages/core/algorithms/`；`packages/contract/*` → `packages/core/contract/`；删 `packages/contract/package.json` 与旧目录
- [x] 2. `packages/core/package.json`（无 deps、新 exports/files）+ `packages/core/index.mjs`；根 deps 只留 core；`contract-shim.mjs` 指向 core/contract/index.mjs
- [x] 3. 改 import（33 文件）+ 字面量路径（scripts/tests/wiring.json）→ `packages/core/contract/...`；`wiring.mjs` WORKSPACE_PACKAGES 只留 core
- [x] 4. 新 `test/workspace-structure.test.mjs`（3 条边界断言）；`pnpm install`；`pnpm test` 201 pass；gate PASS；`pnpm pack` 校验
- [x] 5. README 结构段/路径/计数、design 13 §6、本台账 + Close；提交

## Entries

## 1. 合并与引用改写

- Saw: 上一轮拆出 `packages/contract`（0.1.0，零依赖）+ `packages/core`（0.1.0，依赖 contract）；根 deps 两个。用户问「有必要分开吗？一个包够吗？」→ 判断：没有消费者只用 contract（longmemory 经根 `./contract` 旧出口用 `claimsGate`，不直接依赖子包）；拆两个的代价是两次发布 + 版本对齐 + 两级 workspace 依赖，收益只是 contract 包小 ~12KB；分层可以留在包内（目录 + 可红的边界测试），将来真要拆，`contract/` 本来就自包含，机械拆出即可。→ 一个子包。
- Did: `git mv packages/core/*.mjs packages/core/algorithms/`（6 文件）；`git mv packages/contract/{index.mjs,*.mjs,*.json,fixtures} packages/core/contract/`；`git rm packages/contract/package.json`；删残留 `packages/contract/`（node_modules）。新 `packages/core/index.mjs` = `export * from "./algorithms/index.mjs";`；`packages/core/package.json`：无 dependencies，exports `{".":"./index.mjs","./index.mjs":"./index.mjs","./contract":"./contract/index.mjs","./contract/*":"./contract/*","./algorithms":"./algorithms/index.mjs","./algorithms/*":"./algorithms/*","./package.json":"./package.json"}`，files `["index.mjs","contract","algorithms"]`。根 `package.json` deps 只留 `@morning-start/dsh-context-forge-core: workspace:*`。`contract-shim.mjs` → `export * from "@morning-start/dsh-context-forge-core/contract/index.mjs";`。脚本重写 import：根 33 文件 `…-contract/x.mjs` → `…-core/contract/x.mjs`、`…-core/<alg>.mjs` → `…-core/algorithms/<alg>.mjs`；`packages/core/algorithms/*` → `../contract/...`；`packages/core/contract/index.mjs` 注释去旧包名。字面量路径：`"packages", "contract"` → `"packages", "core", "contract"`（7 个测试 + gen-closed-set + wiring.mjs）；`packages/contract/` → `packages/core/contract/`（wiring.test CLI 参数、wiring.json keep）；`wiring.mjs` WORKSPACE_PACKAGES 删 contract 项。
- Evidence: `pnpm install` → Scope all 2 workspace projects；lock importers `.` / `packages/core`；`node_modules/@morning-start` 只有 `dsh-context-forge-core → packages/core`；`pnpm -r list --depth -1` 两个包（root 0.1.2、core 0.1.0）。
- Outcome: done

## 2. 边界测试（新增 3 条）与失败修复

- Did: 新 `test/workspace-structure.test.mjs`：① 结构：workspace、packages 只有 core、无 packages/contract、root deps 只 core、exports/files、core exports/files/index 重导出；② 边界：contract/*.mjs 只 import `node:` 或 `./…`，algorithms/*.mjs 只 import `../contract/…`、`./…`、`node:`；③ 引用：所有根 + 子包 .mjs 不含 `@morning-start/dsh-context-forge-contract`（测试里以拼接串避免自触发）、非测试/非 algorithms 文件不含 `from "../contract/"`/`"../algorithms/"`、shim 指向 core/contract/index.mjs、core 子路径只允许 `/index.mjs` `/contract…` `/algorithms/…`。
- 途中修：`importsOf` 正则把注释里的 `from` 误当 import（names.mjs → 匹配到 `,`）→ 改成只认行首 import 语句/副作用 import/动态 import；旧包名断言扫到测试自身 → 用 `OLD_PKG = "...for…-" + "contract"` 拼接；algorithms 里 `../contract/` 是合法包内相对 → 相对路径检查跳过 algorithms 目录；`contract/index.mjs` 注释残留旧包名 → 更新注释。
- Evidence: `node --test test/workspace-structure.test.mjs` → 3 pass；`node --test test/` → **tests 201 · pass 201 · fail 0**；`pnpm run gate` → **PASS · unsettled=9 (max 9) · todo=3**；`node scripts/wiring.mjs --check --root packages/core/contract/fixtures` → **PASS · unsettled=4**，D 段「75 个可达 / keep 放行 0 个」，E 段 compression 2/1、memory 2/1、extraction 1/1。
- Outcome: done

## 3. 打包校验与文档

- Evidence: `pnpm pack`（tmp/packs，后删）：`morning-start-dsh-context-forge-0.1.2.tgz` 68 项、deps `{"@morning-start/dsh-context-forge-core":"0.1.0"}`、含 `contract-shim.mjs`、无 `packages/contract`；`morning-start-dsh-context-forge-core-0.1.0.tgz` 38 项、无 deps、含 `contract/names.mjs` 与 `algorithms/index.mjs`。
- Did: README「项目结构（pnpm workspace）」重写为「一个共享核心子包、内含 contract + algorithms 两层」的树 + 理由 + 边界测试 + 发布顺序（core → root）；正文 `packages/contract/…` → `packages/core/contract/…`，algorithms 指向 `packages/core/algorithms/…`，测试数 201；design 13 追加 §6（D-137）；本台账。
- Outcome: done

## Close

**Gate**（2026-12-23）：

```
pnpm install                             → 2 workspace projects（. 与 packages/core）
pnpm test                                → tests 201 · pass 201 · fail 0
pnpm run gate                            → PASS · unsettled=9 (max 9) · todo=3
wiring --root packages/core/contract/fixtures → PASS · unsettled=4（D 段 75 可达 / keep 0；E 段 2/1、2/1、1/1）
pnpm pack                                 → root deps 只 core:"0.1.0"（68 项，含 contract-shim.mjs）；core 0.1.0 无 deps（38 项，含 contract/ + algorithms/）
```

**最终结构**：

```
@morning-start/dsh-context-forge@0.1.2            根（DSH 插件）→ 依赖 @morning-start/dsh-context-forge-core
@morning-start/dsh-context-forge-core@0.1.0       packages/core（唯一子包，零第三方依赖）
   ├─ contract/     契约层（零跨层依赖；只 import node: 或 ./…）
   └─ algorithms/   内置算法（只 import ../contract/ 或 node:）
```

**未做/边界**：未发布（用户：暂时不发布契约和核心）；npm latest 仍 0.1.2 旧单包；`@morning-start/dsh-context-forge-contract` 包名从未发布、已取消；不做 TS/turborepo/changesets；测试仍在根 test/；未改运行时行为/契约版本 1.8。
