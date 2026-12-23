# Caption: 记忆自动写入与作用域（v1.8）—— 触发器组（10 轮 / 100 步 / 5 次压缩）+ 写库路径 + scope 契约

- Task: 按用户 2026-12-23 的决定与设计 `docs/design/10-记忆自动写入与作用域.md`：记忆写侧改成**自动触发**（距上次成功记忆写入累计 10 轮 / 100 步 / 5 次压缩，任一达到；`agent/turn-stopping` 执行；手动 `extract:once [--write]` 保留），
  写入经 longmemory 的 `createStore().putMany('claims')`（一个写路径）；同时把 **scope 契约**做出来（`contract/scope.mjs`、`w:` 工作区 / `u:` 用户全局、`u:` 对所有 `w:` 可见、`w:` 祖先可见；
  `s:` 不进长期库）。工作区/全局都在同一 claim store `<DSH_HOME>/memory-context`，scope 是 claim 字段（不在工作区建 `.memory/`）。
- Criteria:
  - C1 **scope 契约**：`contract/scope.mjs`（`normalizeScopeKey` / `parseScopeKey` / `isScopeVisible`）；`SCOPE_KINDS = ["workspace","user"]` 进闭集（11 → 12 组枚举）；`scope/format` 码（74 → 75）；`CONTRACT_VERSION = 1.8`；`closed-set.json` 重生成无漂移；坏 scopeKey → `scope/format`；可见性表：同 scope ✓、`u:` 对任何 `w:` ✓、`w:` 祖先对子路径 ✓、反向 ✗、不同 `w:` ✗、未知哨兵 ✗。
  - C2 **conformance 按可见性**：`checkExtractionConformance` 接受可选 `allowedScopes`（claim.scopeKey ∈ 规范后的集合，否则 `extract/scope-leak`；只给 `scopeKey` 保持旧行为）；`checkMemoryConformance` 用 `isScopeVisible`（`u:` 命中不再被当 scope-leak；不同 `w:` 仍 `conformance/scope-leak`）；LCR/RPR 两个算法用同一可见性；旧测试不倒退。
  - C3 **触发器策略（纯函数）**：`contract/memory-auto.mjs`：`DEFAULT_MEMORY_POLICY = {enabled:true, afterTurns:10, afterSteps:100, afterCompressions:5, afterMinutes:0, onSessionEnd:true, onAgentCall:true}`；`validateMemoryPolicy`；`tickTurns/tickSteps/tickCompressions`、`shouldExtractMemory`（≥ 阈值 OR）、成功后 `resetSinceLast`、失败不重置；表驱动测试（10 轮 / 100 步 / 5 压缩 / 0=关 / 组合 / 失败不清零）。
  - C4 **自动写入运行时**：`plugin/memory-auto.mjs` + `index.js` 注册 `agent/turn-stopping`（增量 `lastSeq`、`session.header.cwd` → `w:`、`episode=ep-<sid8>`）；`agent/pre-step` 步数/压缩成功计数；`agent/disposed`（onSessionEnd）与 agent 工具 `memory_extract_now`；状态 `<home>/compress-memory-container/memory-auto/<sid>.json`；写库经 longmemory `./store`（`createStore({root}).ensureDirs() → putMany('claims', claims, {at}) → writeManifest(at) → verify()`；解析不到 → 显式 skipped）；只写新事件、同内容幂等（unchanged）、同 id 不覆盖；坏引文不写；异常不弄坏会话；成功（含 0 条）清零计数并前移游标、失败不前移。
  - C5 **默认选择 / 设置页 / 手动命令**：`defaultSelection`/`effectiveSelection` 也返回 `extraction: "user-constraint-extractive"`（默认勾 UCE，不选 = 不提取）；设置页收为「压缩」+「记忆（写入·提取器 / 读取·召回器）」两组；`extract:once -- --session <sid前缀> [--write]`：`--scope` 不给时从 header.cwd 推；`--write` 走与自动同一条「提取→过检→写库」；不写仍然只读预览。手动命令照旧一条。
  - C6 **longmemory 对齐（跨仓）**：`package.json` 加 `"./store": "./src/rooms/persist.mjs"`；`src/rooms/extraction-gate.mjs` 的 sample 传 `allowedScopes: [episode.scopeKey, "u:<user>"]`（修 `u:` 晋升 claim 被严格相等误拒）；`walk.mjs` 与 `inject-gate.mjs` 两份 `isScopeVisible` 统一到同一判据（祖先 + u:）；测试 + 提交。
  - C7 **收口/实机**：README / `docs/contract.md` / `docs/design/09` / 10 同步；沙盒实机：发一轮带约束的消息 → `agent/turn-stopping` 自动提取 → `<sandbox home>/memory-context/claims/x-…json` 出现；再发同样约束 → 不新增（幂等）；`extract:once --write` 手动也写入；容器 `npm test && npm run gate` 绿；longmemory 串行全量除既有 `contract-snapshot` 外绿；台账 entries + `## Close`。
- Gate: `npm test && npm run gate`（每批另有自己的命令，见各条）；跨仓 `node --test test/archive-claims-gate.test.mjs` + 相关 scope 测试 + 串行全量。
- Flow: changing code
- Approved: 用户 2026-12-23：「一起设计，一个一个做」；默认触发 10 轮 / 100 步 / 5 次压缩；`s:` 不进长期 claim store；工作区/全局同一 store、scope 是字段。

## Plan

- [ ] 1. Batch 0 · 设计定稿：`docs/design/10-记忆自动写入与作用域.md` + 本台账（触发器/scope/写路径/分批） | gate: 文档提交
- [ ] 2. Batch 1 · `contract/scope.mjs` + `SCOPE_KINDS` 枚举 + `scope/format` 码 + `CONTRACT_VERSION 1.8` + closed-set 重生成 + 单测 | gate: `npm test` 绿；坏 scopeKey → `scope/format`；可见性表驱动测试 | deps: 0
- [ ] 3. Batch 2 · conformance：extraction `allowedScopes`、memory 用 `isScopeVisible`；LCR/RPR 用可见性；测试 | gate: 旧 scope-leak 仍红；`u:` 在工作区可见；`w:` 祖先可见 | deps: 1
- [ ] 4. Batch 3 · `contract/memory-auto.mjs` 策略 + tick/reset/due 纯函数（默认 10/100/5）+ 表驱动测试 | gate: 阈值/OR/0=关/成功清零/失败不重置 全有红绿 | deps: 1
- [ ] 5. Batch 4 · `plugin/memory-auto.mjs` 自动钩子（turn-stopping 增量、pre-step 步数/压缩计数、session-end、agent 工具）+ 状态 + 写库（longmemory store 解析/注入）+ 测试 | gate: 新增事件才提取；10 轮/100 步/5 压缩触发；幂等；坏引文不写；异常不破坏 | deps: 2,3
- [ ] 6. Batch 5 · 默认选 extraction（UCE）；设置页「记忆」两子块；`extract:once --write` + header.cwd 推 scope + 测试 | gate: 默认选 UCE；无配置也自动提取；`--write` 写库 | deps: 4
- [ ] 7. Batch 6 · longmemory：`./store` 导出；extraction-gate `allowedScopes`（含 u:）；`isScopeVisible` 统一；测试 + 提交 | gate: longmemory 相关测试绿 + 串行全量仅既有 `contract-snapshot` | deps: 1,2
- [ ] 8. Batch 7 · 文档同步 + 沙盒实机（自动写入/幂等/手动 --write）+ 台账 entries + `## Close` | gate: 沙盒读数 + 两仓测试 + `npm run gate` PASS | deps: 5,6,7

## Entries
