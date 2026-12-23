# caption · 可控 / 记忆管理 / 第三方可用（v1.9.4，design 15 的 A–C）

- 用户：「A,B C都是可以做的，你来做吧」（接 design 15 的 A 可控 / B 记忆可管 / C 第三方可用）。
- 范围：只改本仓；未发布；未动 desktop profile；未动 `dsh-gokifu-compact` / longmemory 两个仓。
- 结果：A1/A2/A3/B1/B2/C1/C2 全部落地；D（共存/提取器）/ E（发布）未做。

## Plan

- [x] A1 reset 只清 `selection`（保留 `memoryAuto` / `recall` / `autoPolicy`）+ 测试
- [x] A2 `savePolicy` API + `state.autoPolicy` + 设置页「运行策略」区（只放设置）
- [x] A3 每会话决策落盘（auto `lastDecision` / recall `last` / memory-auto `lastDecision`+`lastResult`）+ `npm run status` 只读诊断
- [x] B1 `memory_search` / `memory_mark` 工具 + `memory.mjs` CLI（只改 state，不物理删除）
- [x] B2 `file-exists` 适用条件召回前核验 + store 写锁（`withStoreLock`）
- [x] C1 生成式 / `usesModel` 压缩通路：`timeoutMs` 真执行、真实 `elapsedMs`、`modelAlgorithmsAllowed`、`context_compress_now`
- [x] C2 `defineAlgorithmPlugin` 增 `providers` + `scripts/conformance.mjs` + `examples/acme-context-algos` + `contract.md` v1.9
- [x] 契约 1.9（85 码；`checkMemoryConformance` 改 async / `deterministic:false`）；SDK 0.1.1；根 0.1.3
- [x] 测试 / 门禁 / 文档 / 提交

## Entries

### 1. A 可控

- A1：`plugin/api.mjs` `reset` 改为读旧配置、去掉 `selection`、其余字段原样写回（`version:1`）；没有其它字段时才删文件。旧测试 `rename.test.mjs` 的「reset 删新配置」断言按新语义改写（保留 autoPolicy / memoryAuto / recall）。
- A2：`plugin/api.mjs` 增 `savePolicy`：`policy: {autoPolicy?, memoryAuto?, recall?}` 的 partial patch，与**当前有效值**合并后用 `validateAutoPolicy` / `validateMemoryPolicy` / `validateRecallPolicy` 校验；未知字段/非对象 → 400 `policy/unknown`；其它字段（含 `selection`）保留；原子写。
  `stateResponse` 增 `autoPolicy`；`readAutoPolicy` 改为 partial 与 `DEFAULT_AUTO_POLICY` 合并后校验（此前 `{autoPolicy:{enabled:false}}` 整份校验失败 → 回默认开启；现在生效）。
  `client.js`：末尾「运行策略」section（`data-forge-policy`），压缩：自动压缩 / 压力阀%（→ ratio）/ 超时 ms / 模型算法开关；召回：开关 / 预算 tokens / 条数；写入：开关 / 每 N 轮；「保存策略」→ `savePolicy`。不动 D-123（不是状态面板）。
- A3：`auto-hook.mjs` 每次判定写每会话 `lastDecision {at, reason, …}`（`below-pressure-threshold` / `model-algorithm-not-allowed` / `min-steps-cooldown` / `growth-floor-not-met` / `yield-to-native-compaction` / `compressed` / `timeout` / `algorithm-error` / `no-events` / `duplicate-digest` …）；保持两个既有约定：策略显式关 / usage 不可得 / 非 enter 不写状态。`recall-inject.mjs` 每会话 `recall/<sid>.json` 增 `last`（load/save 保留字段）。`memory-auto.mjs` `onTurnStopping` 写 `lastDecision`（`not-due` / `no-extraction-provider` / `due`），`runOnce` 写 `lastResult`（ok/claims/accepted/written/errors 数/error）。
  `plugin/status.mjs`（`buildSessionStatus` / `formatSessionStatus` / `listSessionStates` / `findSessionStates`）+ `scripts/context-forge-status.mjs`（`npm run status -- --session <前缀> [--home] [--json]`）。只读；不读全局 `extract-last.json` / `recall-last.json`。

### 2. B 记忆管理

- B1：`plugin/memory-tools.mjs`
  · `searchClaims({home, scopeKey, query, limit, state, kind})`：`isScopeVisible` 过滤（含 invalidated 等，管理面要看得到）；query 对 text+support.quote 不区分大小写子串；按 `_store.updatedAt` 倒序、id 次序；`limit` 1..100 默认 20；返回 `{id, kind, state, text, scopeKey, cite, updatedAt}`。
  · `markClaimState({home, scopeKey, id, state, reason, now})`：state ∈ `CLAIM_STATES`；不存在 → `memory/not-found`；不可见 → `memory/not-visible`；同 state 幂等 `changed:false`；否则 `withStoreLock` 内 `putMany`（`state` 改；可选 `_store.stateReason`）→ `writeManifest` → `verify`；`verify` 失败 → `memory/write-failed`。
  · 工具 `memory_search` / `memory_mark`：scope 来自 `exec.agent.session.header.cwd`（`workspaceScopeKey`）；无 cwd → `memory/no-scope`。
  · `scripts/memory.mjs`：`search|mark`，必须 `--scope` 或 `--cwd`；`--json`；退出码 0/1。
  · `index.js` 注册 `[...memoryTools, memoryAuto.tool, compressTool]`。
- B2：`plugin/claim-validity.mjs` `fileExistsPreconditionOk`（与 longmemory `inject-gate.fileExistsPreconditionOk` 同口径：只认 `file-exists`；`validity.expect` missing/exists 方向；旧记录 `validity.value === precondition.value` 推断 missing，否则 exists；空 value / 无 baseDir → 放行）；`baseDirFromScope` 从 `w:` 取根。
  `recall-inject.mjs` `recallOnce`：loader 后过滤 `fileExistsPreconditionOk`；全被挡 → `{ok:true, skipped:"no-usable-claims", hits:[], ...}`。
  `plugin/memory-store.mjs` `withStoreLock(storeRoot, fn, {timeoutMs=3000, staleMs=30000})`：`<storeRoot>/.write.lock` 用 `wx` 原子创建；EEXIST → 陈旧（mtime > staleMs）删除重试；超时 → `code:"store/busy"`；finally 关 fd + 删锁。`writeClaimsToStore` 的 putMany→writeManifest→verify 整体在锁内；`memory_mark` 同样。
  边界：仅本包写入者之间串行；longmemory 自己的写入不经过此锁；双时态失效 / supersedes / 跨工作区晋升未做。

### 3. C 第三方可用

- C1：新 `plugin/compress-core.mjs`：`runWithTimeout`（AbortSignal 传进 `run({..., signal})`；超时 → `code:"context-forge/timeout"`；同步算法阻塞到超过上限也在返回后按超时处理）；`attemptCompression`（plan → 中段事件 → run → covers/validate/verify → 空摘要不换 → 幂等 → 净省 → `session.append(replace)`；失败返回具体 `reason`）。
  `auto-hook.mjs` 改用 `attemptCompression`；`recordAutoRun` 传真实 `elapsedMs`；不再 import 校验/区间细节。既有行为保持：`duplicate-digest` / `plan-unavailable` / `no-scoped-events` 只记步数（`autoRuns` 不变）；其余失败照旧 `applyRunOutcome(benefit:false)`。
  `autoPreStep.compressNow(payload)`：手动触发不看 `enabled` / 阈值 / `modelAlgorithmsAllowed`；仍需 usage（`usage-unknown`）；失败不改 surface；写 `lastManualOutcome`。`plugin/compress-tool.mjs` → `context_compress_now`。
  设置页策略区新增「允许调用模型的压缩算法自动运行」+「单次压缩超时（ms）」。默认 `timeoutMs=80` 仍适合确定性算法；调模型需调大（示例/文档提示 15000）。
- C2：`packages/sdk/authoring.mjs` 返回值增 `providers`（三类数组，已过 define*）。`scripts/conformance.mjs`（`conformanceSamples` / `runProviderConformance` / `conformanceFromModule` / `renderConformance`；`npm run conformance -- <模块>`）：三端口一致性强校验；`checkMemoryConformance` 改 **async**（await run；`deterministic:false` 只跑一次）。`examples/acme-context-algos/index.mjs`（压缩 `acme-first-verbatim` / 记忆 `acme-lexical-recall` / 提取 `acme-constraint-extractive`）+ `examples/README.md`。
  `docs/contract.md`：标题/版本 → 1.9；85 码；`checkMemoryConformance` async；§7 v1.9；§8 宿主侧清单；§9 第 4 步兜底。`test/scope.test.mjs` 等更新版本/码数断言；`test/contract/catalog/scope-conformance` 的 memory conformance 调用全部 `await`。
  契约版本 1.9；根包 0.1.2 → **0.1.3**；SDK 0.1.0 → **0.1.1**；`packages/sdk/contract/closed-set.json` 重新生成。

## 校验读数（2026-12-23）

- `node --test test/` → **tests 227 · pass 227 · fail 0**（新增：`status`、`memory-tools`、`claim-validity`、`conformance-cli`；`auto-hook` +3（C1）；`plugin-api` +2（A1/A2）；`host-entry` +1 工具注册；`client-smoke` 文案增补）。
- `node scripts/wiring.mjs --check` → **PASS · unsettled=9 (max 9) · todo=3**；D 段 91 个可达 / keep 0。
- `node scripts/conformance.mjs ./examples/acme-context-algos/index.mjs` → **3/3 PASS**（compression / memory / extraction）。
- 基线（改动前）：206 pass；契约 1.8 / 75 码。
- `pnpm pack`（临时 `tmp/packs2`）：root `morning-start-dsh-context-forge-0.1.3.tgz`（84 项；deps `sdk:"0.1.1"`；含 `examples/` 与新增 plugin/scripts）；SDK `…-sdk-0.1.1.tgz`（40 项）。**未发布**。

## Close

- Outcome：A / B / C 全部落地并提交（本文件提交见 git log 顶部 `v1.9.4` 提交）。未发布；未改真实 desktop profile；未改那两个 sibling 仓。
- **未验证（不写成结论）**：所有新 UI（策略区）/ `status` / `memory_search` / `memory_mark` / `context_compress_now` / 第三方示例注册 → **只有单测 + CLI / 假 ctx**，未在沙盒真机里点过；真实模型调用未测；写锁只有本进程 + 文件锁单测（无跨进程实测）；真正跨插件共存（`dsh-gokifu-compact` 同开自动压缩、与 longmemory 共用库）未实测；desktop 仍装旧 0.1.2（新结构未发）。
- **未做**：D1 共存实测、D2 更强提取器、E 发布；`validity` 的双时态失效 / supersedes；记忆管理图形界面；`remember` 自由文本工具；per-provider 配置 / 沙箱。
- 下一步入口：`docs/design/15-功能缺口审计与下一批.md` §8 / §6（待确认项：是否发布、是否做 D1/D2）。
