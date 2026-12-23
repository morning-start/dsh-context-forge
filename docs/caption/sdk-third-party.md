# Caption: v1.9.3 — 契约 + 核心合为一个 SDK，并给第三方算法插件一个接入面

- Task: 用户 2026-12-23「@初始化 dsh-factory 插件项目 参考一下，把契约和 核心 变成一个 SDK了」+「这个 SDK 主要是为第三方插件服务…让他们快速改造，统一接入到同一个契约和编排流程，构建一个能把所有压缩和记忆插件都接入进来的生态」。→ 把 `@morning-start/dsh-context-forge-core` 改为 **`@morning-start/dsh-context-forge-sdk`**（`packages/sdk`，一包两层 contract/algorithms），并新增第三方接入面：宿主的 `contextForge` 服务 + SDK 的 `defineAlgorithmPlugin`。设计 `docs/design/14-SDK与第三方接入.md`。**不发布**。
- Criteria:
  - C1 **SDK 身份**：`packages/sdk` = `@morning-start/dsh-context-forge-sdk@0.1.0`（无第三方依赖，不 import DSH）；根 `dependencies` 只有它（`workspace:*`）；`contract-shim.mjs` 旧 `./contract` 出口 → `…-sdk/contract/index.mjs`；旧包名 `…-core` 在代码/README/设计中已清除（历史台账不改）。
  - C2 **SDK 入口/子路径**：exports `.` / `./index.mjs` / `./service.mjs` / `./authoring.mjs` / `./contract` / `./contract/*` / `./algorithms` / `./algorithms/*` / `./package.json`；`index.mjs` 重导出 `contract/index` + `algorithms/index` + `service` + `authoring`。
  - C3 **宿主服务**：`createProviderService({registry})` → `{apiVersion:1, contractVersion:1.8, pluginVersion, register(kind,def)→{kind,id,version,unregister()}, unregister, list, get, ids}`；根 `index.js` 在 effect 里 `ctx.provide("contextForge", service)`（失败只跳该项）；registry 增 `unregister(kind,id)`。
  - C4 **第三方接入**：`defineAlgorithmPlugin({name, compression?, memory?, extraction?})` → `{name(s), apply(ctx)}`；创建期过 `define*`（invalid 早抛）；apply：有服务立即 register；无服务用 `ctx.inject(["contextForge"], cb)` 等宿主后加载；没装宿主静默；注册失败逆序回滚并抛；成功 `ctx.effect(() => off, …)` 清理时逐个 `handle.unregister()`。
  - C5 **接进同一编排**：注册进宿主同一个 REGISTRY → `buildCatalog` 实时列出第三方算法（设置页可选中）；`effectiveSelection` 认可第三方 selection（saved:true）、`resolveSelection` 取到第三方 provider；自动压缩/自动召回/自动提取运行时都从同一 registry.select 取（无需改宿主）。
  - C6 **验证**：`test/sdk-authoring.test.mjs` 4 条 + `test/host-entry.test.mjs` 新增 1 条 + `test/workspace-structure.test.mjs` 更新；`node --test test/` → **206 pass / 0 fail**；`node scripts/wiring.mjs --check` → **PASS · unsettled=9 (max 9) · todo=3**；`pnpm pack`：root 70 项 deps 只 `sdk:"0.1.0"`；sdk 40 项无 deps，含 service/authoring/contract/algorithms。
  - C7 文档：README「项目结构」更新 SDK + 新增「SDK：第三方算法插件快速接入」段（用法/流程/边界）；design 14；design 13 追加后续注；本台账 + Close；提交。
- Gate: `node --test test/`；`node scripts/wiring.mjs --check`；`pnpm pack`（临时目录）；`pnpm install`。
- Flow: changing code
- Approved: 用户 2026-12-23 两条消息；参照 dsh-factory SDK 方向（其 SDK 也是 contract+core 合一）。
- 不发布（用户：暂时不发布契约和核心）。

## Plan

- [x] 1. 更名：`git mv packages/core packages/sdk`；sdk 包名/描述/exports/files → `…-sdk`；根依赖与 `contract-shim.mjs`；全仓 code/README/设计替换 `…-core`→`…-sdk`、`packages/core`→`packages/sdk`；`pnpm install`（lock 只 . 与 packages/sdk）
- [x] 2. registry 增 `unregister`；新增 `packages/sdk/service.mjs`（createProviderService）与 `authoring.mjs`（defineAlgorithmPlugin）；SDK `index.mjs` 四段重导出；根 `index.js` `ctx.provide("contextForge", service)`
- [x] 3. 测试：`test/sdk-authoring.test.mjs`（4 条）+ `host-entry.test.mjs` 增 provide/cleanup 断言 + `workspace-structure.test.mjs` 适配 SDK（导出/文件/重导出）
- [x] 4. 全量测试 / gate / `pnpm pack` 校验
- [x] 5. README SDK 段 + design 14 + design 13 注 + 本台账 + Close；提交

## Entries

## 1. 更名 core → SDK

- Saw: dsh-factory 会话里用户确认「把契约和 core 合成一个 SDK 包发布（`@morning-start/dsh-factory-sdk`），保留 `./contract` 子路径；外部不确定装没装宿主的事由 SDK 的 `defineCreatorPlugin` 统一降级」→ dsh-factory 仓库已有 `packages/sdk/`（src/contract、src/core）在迁。用户对本案同样要求「把契约和核心变成一个 SDK」并说明 SDK 为第三方插件服务、要能快速改造统一接入同一契约和编排流程。
- Did: `git mv packages/core packages/sdk`；`packages/sdk/package.json`：name `@morning-start/dsh-context-forge-sdk`、描述、repository.directory `packages/sdk`、exports 见 C2、files `["*.mjs","contract","algorithms"]`；根 `package.json` 依赖 → `@morning-start/dsh-context-forge-sdk: workspace:*`；`contract-shim.mjs` → `export * from "@morning-start/dsh-context-forge-sdk/contract/index.mjs";`；脚本全仓（除 docs/caption、node_modules、tmp）替换 `dsh-context-forge-core` → `dsh-context-forge-sdk`、`packages/core` → `packages/sdk`（44 文件）；`test/reconcile.test.mjs` 多行路径 `"core"` → `"sdk"`（之前同类的单行没覆盖到）；`workspace-structure.test.mjs` 适配 `["sdk"]`。
- Evidence: `pnpm install` → `- …-core link:packages/core` / `+ …-sdk <- packages/sdk`，lock importers `.` / `packages/sdk`；`node_modules/@morning-start` 只有 `dsh-context-forge-sdk → packages/sdk`。
- Outcome: done

## 2. SDK 第三方接入面

- Saw: 契约 `createRegistry` 只有 register/list/get/ids/select，无 unregister（第三方卸载/热重载无法撤注册）；根 index.js 只在 apply 内自用 REGISTRY，没有对第三方暴露的接口；provider 描述符无 kind 字段（需要按 kind 组装）。Cordis 4 类型确认：`ctx.get(name, strict?) / ctx.provide(name, value?): () => void / ctx.inject(deps, callback)`。
- Did: `packages/sdk/contract/registry.mjs` 增 `unregister(kind,id)`（kind 非法抛 `provider/unknown-kind`；返回 boolean）并纳入返回对象。新 `packages/sdk/service.mjs`：`CONTEXT_FORGE_SERVICE="contextForge"`、`PROVIDER_SERVICE_API_VERSION=1`、`createProviderService({registry, pluginVersion})` → 冻结服务对象（apiVersion/contractVersion/pluginVersion/register→handle{kind,id,version,unregister()}/unregister/list/get/ids）。新 `packages/sdk/authoring.mjs`：`defineAlgorithmPlugin({name, compression?, memory?, extraction?})` → 冻结 `{name, apply}`：创建期按 kind `defineCompressionAlgorithm`/`defineMemoryAlgorithm`/`defineExtractionAlgorithm`；apply 先试 `ctx.get("contextForge")` 立即激活，否则 `ctx.inject(["contextForge"], cb)`；activate 逐个 `svc.register`，失败逆序回滚已注册并重抛；成功用 `ctx.effect(() => off, "context-forge-sdk:<name>")`，off 逆序 `handle.unregister()`。`packages/sdk/index.mjs` 增 `export * from "./service.mjs"; export * from "./authoring.mjs";`（SDK 默认面 = contract 一致性 + algorithms + authoring/service）。根 `index.js`：import `createProviderService, CONTEXT_FORGE_SERVICE`；`const providerService = createProviderService({ registry: REGISTRY })`；在 registerHook 中 `ctx.provide(CONTEXT_FORGE_SERVICE, providerService)`（函数 disposer 收进 offs 清理，异常只跳过这一项）。
- Evidence: `test/sdk-authoring.test.mjs` 4 条全过；`test/host-entry.test.mjs` 新增「ctx.provide('contextForge', service)…effect 清理调用 disposer」通过。
- Outcome: done

## 3. 测试与打包

- Evidence: `node --test test/` → **tests 206 · pass 206 · fail 0**（原 201 + sdk-authoring 4 + host-entry 1）。`node scripts/wiring.mjs --check` → **PASS · unsettled=9 (max 9) · todo=3**，exit 0。`pnpm pack` 到 tmp/packs（后删）：root `morning-start-dsh-context-forge-0.1.2.tgz` 70 项、deps `{"@morning-start/dsh-context-forge-sdk":"0.1.0"}`（无 service/authoring，按 files 规则只在 SDK 包）；SDK `morning-start-dsh-context-forge-sdk-0.1.0.tgz` 40 项、无 deps、含 `service.mjs`、`authoring.mjs`、`contract/names.mjs`、`algorithms/index.mjs`。
- Outcome: done

## 4. 文档

- Did: README 结构段改为 SDK（packages/sdk + service/authoring 树），新增「SDK：第三方算法插件快速接入」段（用法示例 + apply 流程 + 注册后的编排效果 + 边界），路径/计数 206；新增 `docs/design/14-SDK与第三方接入.md`（结论/结构/exports/registry.unregister/服务形状/defineAlgorithmPlugin 流程/编排一致性/边界/未做）；design 13 追加后续注；本台账。
- Outcome: done

## Close

**Gate**（2026-12-23）：

```
node --test test/                     → tests 206 · pass 206 · fail 0
node scripts/wiring.mjs --check       → PASS · unsettled=9 (max 9) · todo=3（exit 0）
pnpm install                          → 2 workspace projects：. 与 packages/sdk
pnpm pack（临时）                     → root 70 项，deps 仅 sdk:"0.1.0"；sdk 40 项无 deps（含 service/authoring/contract/algorithms）
```

**第三方接入流程（单测证明）**：`defineAlgorithmPlugin({name, compression, memory, extraction})` → `apply(ctx)`：`ctx.get("contextForge")`（或 `ctx.inject` 等待）→ `service.register(kind, def)` → 宿主同一 `REGISTRY` → `buildCatalog` 出现（设置页可选）→ `effectiveSelection` saved:true → `resolveSelection` 取到第三方 provider；`ctx.effect` 清理时 `handle.unregister()` 移除；撞 id 回滚并抛 `provider/duplicate`；没装宿主静默。

**未做 / 边界**：
- **未发布**（用户明确先不发）；npm latest 仍是 0.1.2 旧单包；`…-sdk`、`…-core`、`…-contract` 都未发布过。
- 没有真实第三方 DSH 实机验证（只有假 ctx 单测；需发布 SDK + 示例第三方插件）。
- 没有 per-provider 配置/设置页扩展；第三方 `run` 在宿主机进程内执行、无沙箱；默认选择若用户从未保存会受第三方 id 排序影响。
- `defineAlgorithmPlugin` 只做「接入」，不做「没装宿主时独立运行」；第三方自身功能是否仍工作由第三方决定。
