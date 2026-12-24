# 22 · SDK 边界修正：算法移出 SDK（v1.9.11）

> 2026-12-24。用户：SDK 应该给「契约、编排、生命周期等通用能力，方便第三方接入用」——「怎么把算法也放进去了……为什么你这里把算法也放进去了？」

## 1 · 结论

- **SDK** `@morning-start/dsh-context-forge-sdk` 0.3.0 = **通用层**，不含任何算法实现：
  - `contract/`：封闭集/校验/schema/作用域/端口/注册表工厂/选择/一致性/自动策略纯函数/每算法 settings schema；
  - `service.mjs`：宿主暴露给第三方的 `contextForge` 服务形状；
  - `authoring.mjs`：`defineAlgorithmPlugin`（第三方插件的注册、清理/热重载生命周期）。
- **内置算法**（FFE / UCF / LCR / RPR / UCE + `REGISTRY` / `BUILTIN` / `DEFAULT_*`）归根主包 `algorithms/`，是插件自己的内置 provider，**不属于 SDK 发布物**；只依赖 SDK 的 `contract/*` 子路径。
- 根包 `@morning-start/dsh-context-forge` 0.1.10：`files` 加 `algorithms`，`exports` 加 `./algorithms`、`./algorithms/*`。

## 2 · 为什么之前放进了 SDK

v1.9.3 的输入是「把契约和核心合成一个 SDK」（见 [14-SDK与第三方接入.md](14-SDK与第三方接入.md) 开头）。当时把仓库里的 `packages/core`（内置算法）整个并进 `packages/sdk/algorithms/`，并让 `sdk/index.mjs` 重导出 `REGISTRY` —— 等于把「核心（内置实现）」与「SDK（通用能力）」混成了一件事。这是对那句指令的字面执行，但包边界划错了：SDK 只是通用层，内置算法是插件自己的 provider。

造成的实际后果：
- 第三方只依赖 SDK 时，会连带拿到内置算法与默认 `REGISTRY`/`DEFAULT_SELECTION`（默认选择还会受内置 id 排序影响）；
- 「SDK 给编排」的边界被算法实现稀释，想替换内置实现只能 fork SDK。

## 3 · 改动

- `git mv packages/sdk/algorithms algorithms`（6 个文件：FFE / UCF / LCR / RPR / UCE + `index.mjs`）。
- `algorithms/*.mjs` 的契约导入改走 `@morning-start/dsh-context-forge-sdk/contract/*`（不再用 `../contract/…`）。
- `packages/sdk/index.mjs`：只 `export *` `contract/index.mjs` + `service.mjs` + `authoring.mjs`，不再导出算法。
- `packages/sdk/package.json`：0.2.0 → **0.3.0**；去掉 `./algorithms`、`./algorithms/*` 出口与 `files: algorithms`；description 写明不含算法实现。
- 根 `package.json`：0.1.9 → **0.1.10**；`files` 加 `algorithms`；`exports` 加 `./algorithms` → `algorithms/index.mjs`、`./algorithms/*`。
- `index.js`：`REGISTRY` 从 `./algorithms/index.mjs` 导入；`createProviderService` / `CONTEXT_FORGE_SERVICE` 仍来自 SDK。
- `test/` 与 `scripts/` 中从 `…-sdk/algorithms/…` 或 `…-sdk/index.mjs` 取 `REGISTRY`/`BUILTIN`/`DEFAULT_*`/算法函数的导入，全部改到根包 `../algorithms/…`；25 个文件。
- `test/workspace-structure.test.mjs` 改写边界断言：
  - SDK 目录只有 `sdk`、无 `algorithms/`，入口不得重导出算法；
  - SDK 顶层与 `contract/` 只 import `node:`、`./…` 或 `…-sdk/contract/*`；
  - 根 `algorithms/` 只 import `node:`、`./…` 或 `…-sdk/contract/*`；
  - 宿主/脚本/测试不得再出现 `…-sdk/algorithms`；宿主侧 SDK 裸包名只允许 `/index.mjs`、`/contract`、`/contract/*`。
- `scripts/wiring.mjs`：D 段「生产文件可达」的扫描集合补上根 `algorithms/`（仍要求被入口/测试/脚本 import 到）；能力扫描数法不变（`BUILTIN` 已从根 algorithms 导入）。

## 4 · 边界与后续

- 当前 SDK 里的「通用编排」是**纯策略**（`contract/auto.mjs` 的 `shouldAutoCompress`/`recordAutoRun` 等、`contract/memory-auto.mjs`），以及注册/注销的第三方插件生命周期（`service.mjs` + `authoring.mjs`）。
- 真正驱动 DSH 的自动压缩/召回/提取编排仍在 `plugin/`（`auto-hook.mjs` / `recall-inject.mjs` / `memory-auto.mjs` / `compress-core.mjs` …），因为它们依赖 DSH 的 `ctx`、`agent/pre-step`、`session` API。若要让「编排」也成为 SDK 的对外能力，需要把 host 无关的核心（`attemptCompression`、`runExtractionCore` 等）抽到 SDK、DSH 适配层留在 `plugin/` —— 这次没有动，等确认。

> 2026-12-24 后续：这一步已在 [23-SDK模式优化-独立半与接入半.md](23-SDK模式优化-独立半与接入半.md) 完成——SDK 增加 ports / infra / engine / flows / testing；`attemptCompression`、`runExtraction`、`runRecall` 等已下沉，宿主适配层保留在 `plugin/`。
- npm 上仍是 0.1.2 旧版；本轮未发布。

## 5 · 验证

- `node --test test/` → **261 pass / 0 fail**；
- `node scripts/wiring.mjs --check` → PASS · unsettled=9 · todo=3。
