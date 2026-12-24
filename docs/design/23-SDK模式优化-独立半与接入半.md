# 23 · SDK 模式优化：独立半（kit）+ 接入半（integration）

> 2026-12-24。承接 [22](22-SDK边界修正-算法移出SDK.md)：算法移出 SDK 之后，SDK 只剩契约 + 注册接入面，
> 「编排 / 流程 / 生命周期 / 基础设施」几乎都在 `plugin/`，且绑着 DSH 的 `ctx` / `agent/pre-step` / `session`。
> 用户要求：SDK 给「契约、编排、流程、生命周期、基础设施」，并且有两个目标——
> A 第三方独立插件快速接入 context-enhance；B 不接入系统也能用 SDK 的基础流程。

## 1 · 分层结果

```
packages/sdk/
├─ contract/   契约（原有；新增 recall.mjs）
├─ infra/      基础设施：paths / atomic / state-store / auto-state / algorithm-settings / claim-store /
│              memory-store / claim-validity / claim-store-port
├─ engine/     一次动作：surface-range / compress（attemptCompression）/ extract（runExtraction）/ recall（runRecall）
├─ ports/      Clock / Logger / State / ClaimStore / HostPorts 形状 + 默认实现
├─ flows/      createContextForgeEngine：beforeModelStep / compressNow / recall / extract / resetSession
├─ testing/    conformance 重导出、fake session、fake host、内存 store/state
├─ service.mjs / authoring.mjs / index.mjs   接入半（注册、卸载、apiVersion）
```

依赖方向（`test/workspace-structure.test.mjs` 守）：

- `contract` → 只 `./`；
- `infra` / `engine` / `ports` / `flows` / `testing` → 只 `node:` 或包内相对路径；**不得 import service/authoring/index**；
- 宿主 `plugin/` / 根包 → 通过公开子路径引用 SDK（`/contract/*`、`/infra/*`、`/engine/*`、`/flows` 等）；
- 根 `algorithms/` → 只用 `contract/*`；SDK 内无 `algorithms/`。

## 2 · 两个目标怎么落地

**目标 A（接入）**：`defineAlgorithmPlugin` + `ctx.provide("contextForge", service)` 不变（`sdk-authoring.test.mjs` 值守）。
第三方 `providers` 走同一个 `createRegistry`、同一套 conformance、同一套宿主流程。

**目标 B（独立使用）**：

- 端口全部可注入：`ports: { clock, logger, state, store, session? }`；默认内存实现、import 无副作用；
- `createContextForgeEngine({ registry, config, ports })` 提供命名流程；
- `examples/standalone-kit/run.mjs` 在普通 Node 跑通「自动压缩判定 → 召回 → 提取写库」，输出 `dshLoaded:false`；
- `test/sdk-kit.test.mjs` 覆盖 flows / ports / state-store / engine 注入。

## 3 · 官方实现吃自己的狗粮

- 内置算法只 import `sdk/contract/*`（22 已做）；
- `plugin/compress-core.mjs` → 调 `sdk/engine/compress.mjs`（注入 graph / settings / plan / apply）；
- `plugin/extract-core.mjs` → 调 `sdk/engine/extract.mjs`；
- `plugin/recall-inject.mjs#recallOnce` → 调 `sdk/engine/recall.mjs`；
- `plugin/auto-hook.mjs` → DSH 适配器，自动压缩一步与手动压缩走 `sdk/flows` 的 `beforeModelStep` / `compressNow`，
  状态端口映射回 `<home>/context-forge/auto/<sid>.json` 布局；
- `plugin/{paths,auto-state,algorithm-settings,claim-store,claim-validity,memory-store,surface-range}.mjs` 保留为兼容 shim；
- `plugin/auto-hook.mjs` 的旧导出 `readAutoPolicy` / `readSelection` 保留（内部改用 SDK 的 resolveAutoPolicy / effectiveSelection）。

## 4 · 测试与版本

- `node --test test/`：原 261 + `sdk-kit.test.mjs` 新增 → 全绿（见提交信息）；
- `node scripts/wiring.mjs --check`：新 SDK 文件从测试可达；
- 版本：SDK `0.3.0 → 0.4.0`；根 `0.1.10 → 0.1.11`；契约 `CONTRACT_VERSION` 不变（2.0，仅新增 `concept/recall.mjs` 形状，无破坏性变更）。

## 5 · v1.9.13 追加：memory-auto flow 下沉

- 新增 `packages/sdk/flows/memory-auto.mjs`：`createMemoryAutoFlow({ registry, config, ports, limit, writeClaims, storeRoot, onResult })`
  —— `preStep` / `compression` / `turnStopping` / `sessionEnd` / `agentCall` / `runOnce`；计数、`memoryDue`、游标、
  分批提取（limit 打满按 seq 往前扫 + 跨批按文本去重）、写库、`lastResult` / `lastDecision` 记账全部在 SDK；
  状态走 `StatePort` 的 `memory:<sessionId>`。
- `plugin/memory-auto.mjs` 变薄适配器：payload → flow、`memory:<sid>` ↔ `<home>/context-forge/memory-auto/<sid>.json`、
  `extract-last.json` 走 `onResult`、`memory_extract_now` 工具走 `flow.agentCall`；旧导出与状态文件布局不变。
- `test/sdk-kit.test.mjs` +1 条独立用例（计数 / 到点 / 增量游标 / 写库 / 无新事件不重复写）→ 全量 269 pass（含 lifecycle 用例）。
- `plugin/recall-inject.mjs#createRecallInjector`：选算法 / 读库 / 已注入去重走 `sdk/flows` 的 `engine.recall`；
  适配器只留 payload query/scope 提取、消息插进 `decision.messages`、`recall-last.json` 与每会话 `last` 诊断。
- 新增 `packages/sdk/flows/lifecycle.mjs`：`STATE_KINDS` / `sessionStateFiles` / `resetSessionState` / `pruneSessionStates`；
  `plugin/lifecycle.mjs` 对应函数改为转发，DSH `probeHost` / `probeStore` / `/forge` 命令壳留在宿主。

## 6 · 明确还在宿主的（不是漏下沉）

- `recall-inject` 的 recall 消息渲染/插入位置、`recall-last.json` / 每会话 `last` 诊断（选算法/读库/去重已走 `sdk/flows`）；
- `lifecycle.mjs` 的 DSH probeHost/probeStore 与 `/forge` 命令壳；
- `api.mjs` / `route.mjs` / `commands.mjs` / `status.mjs` / `session-meta.mjs` / tools / `client.js`。
