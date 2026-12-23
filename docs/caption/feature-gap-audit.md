# caption · 功能缺口审计与下一批（v1.9.3 之后）

- 用户原话：「现在架构调整好了，那就继续看一下当前这些插件，它的功能还有哪些没有做的，要准备做一下了」。
- 结论落盘：`docs/design/15-功能缺口审计与下一批.md`（目标树 / 资源 / 角色 / 能力五态 / 场景卡 / 排序 / 批次 / 不做 / 待确认）。
- 本轮**只做审计与计划**，未改运行时代码。

## Plan

- [x] C1 读仓：README、design 03/06/10/12/14、`docs/contract.md`、全部 `plugin/*.mjs` / `packages/sdk/**` / `client.js` / 测试
- [x] C2 能力五态表（通 / 半 / 假 / 断 / 无）带 file:line 证据
- [x] C3 场景清单 S01–S12 + 3 张 P0 场景卡（S-记忆-05 / S-诊断-07 / S-开发者-09）
- [x] C4 多维排序 + 批次表 A–E + 明确不做 + 待确认
- [x] C5 写 design 15 + 本台账 + README 入口
- [x] C6 基线重跑（测试 + 门禁）+ 提交
- [ ] A1 reset 只清 selection（待用户点头后开工）
- [ ] A2 策略设置 API + 设置页「运行策略」区
- [ ] A3 每会话决策落盘 + 诊断 CLI
- [ ] B1 记忆管理面（memory_search / memory_mark）
- [ ] B2 validity / preconditions + 写库锁
- [ ] C1 生成式压缩通路（手动触发 / modelAlgorithmsAllowed / timeout）
- [ ] C2 conformance CLI + 示例插件
- [ ] D1 共存实测；D2 更强提取器；E 发布 + 真机

## Entries

### 1. 审计（只读）

- Did：逐文件读 `index.js`（82 行）、`plugin/api.mjs`、`plugin/auto-hook.mjs`、`plugin/auto-state.mjs`、`plugin/memory-auto.mjs`、`plugin/recall-inject.mjs`、`plugin/claim-store.mjs`、`plugin/memory-store.mjs`、`client.js`、`packages/sdk/contract/{provider,catalog,auto,conformance,names}.mjs`、`packages/sdk/algorithms/extraction-constraint.mjs`；对照 README 与 design 03/06/10/12/14、`docs/contract.md`。
- Saw（关键证据）：
  - `plugin/api.mjs:113-119` reset 删除整份 `context-forge.json`（`fs.rmSync(selectionPath(home))`），而 save（`:80-86`）会保留其它顶层字段 → 手改的 `memoryAuto` / `recall` / `autoPolicy` 会被「恢复默认」抹掉。
  - `plugin/auto-hook.mjs:117` 是**唯一**生产压缩调用点；`contract/auto.mjs:153` 对 `usesModel:true` 默认拒；`auto-hook.mjs:235` 传 `elapsedMs: 0`、`auto.mjs:47` 的 `timeoutMs` 没有执行点；契约/一致性/UI 却都支持 `mode:"generative"`。
  - `plugin/claim-store.mjs:371` 返回 `{root,user,ensureDirs,putMany,writeManifest,verify,list,get}` —— 无 delete / update；`validity` / `preconditions` 在 `names.mjs:44-50` / `validate.mjs` 有形状，但无运行时消费者，`state` 过滤在 `algorithms/memory-lexical.mjs:62`、`memory-rule-recency.mjs:45`。
  - 三处钩子异常被吞：`auto-hook.mjs:250`、`recall-inject.mjs:309`、`memory-auto.mjs:231`；`last*.json` 全局 last-writer-wins（`memory-auto.mjs:96-104`、`recall-inject.mjs:108-116`）；每会话状态无「没跑的理由」。
  - `plugin/claim-store.mjs:142-198` manifest 重扫目录写；`memory-store.mjs:74-93` putMany → writeManifest → verify；无锁。
  - `validate.mjs:243-311` 的 roots / settled / budget 校验器只在 `test/validate.test.mjs` 被引用（grep 生产零调用）；`docs/contract.md:168` 自承未落地。
  - `client.js:220-227` 只有 保存 / 恢复默认；没有策略控件。
- 判定：通 = 自动压缩 / 自动召回 / 自动提取（逻辑）/ 选择保存 / SDK 注册面（单测）；半 = 生成式压缩、UCE、记忆管理基础设施、第三方验收工具、并发写库；断 = 恢复默认、模型压缩器「选了不跑」；假 = 记忆失效（validity / preconditions 无消费者）、roots / settled / budget（契约有、零调用）；无 = 记忆管理入口、策略设置、诊断、手动压缩、发布真机。

### 2. 计划落盘

- Decided：先 A（可控：A1 reset → A2 策略设置 → A3 每会话诊断）→ B（记忆管理 → validity/锁）→ C（生成式通路 → conformance CLI + 示例）→ D（共存 / 提取器）→ E（发布，需用户点头）。
- Did：新增 `docs/design/15-功能缺口审计与下一批.md`（含 3 张 P0 场景卡）；README「边界」前加一行指向；本台账。
- 未改任何运行时代码；未提交用户库/真实 profile。

## Close

- Outcome：计划已落盘并提交（见下一个 commit）；**未开工**，等待用户确认先做哪批（建议 A1 + A2 + A3 作为第一批）。
- 基线：`node --test test/` → tests 206 · pass 206 · fail 0；`node scripts/wiring.mjs --check` → PASS · unsettled=9 (max 9) · todo=3（exit 0）。
- 未验证 / 边界：本文所有能力态来自代码阅读 + 既有测试/真机读数；没有新跑真机；`client.js` 未在沙盒重新验证；`dsh-gokifu-compact` / longmemory 仅作对照（compact README 标题、longmemory 的删除/失效机制查过，未改那两仓）。
- 下一步入口：`docs/design/15-功能缺口审计与下一批.md` §4 批次表 A1。
