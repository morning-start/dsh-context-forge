# caption · 会话视图「压缩与记忆」（v1.9.5）

- 用户截图：会话顶部标签栏（对话 / 轨迹 / 上下文 / 编队 / 统计 / …）红框 ——「除了全局级，UI 都可以放在我红框这个位置，可以在这里设计一个」。
- 结论：新增 `conversation.view` 页签 `context-forge`（label「压缩与记忆」，order 50）；只放**会话级 + 工作区级**信息；全局仍在设置页。
- 设计：`docs/design/16-会话视图.md`。

## Plan

- [x] 核对宿主槽位：`cordis_inspect`（client / Slots / root=conversation.view）→ list 槽、scope=session、注册字段 `id/order/label`、standardProps 含 `sessionId`；对照 `dsh-context` 的 context/fleet 注册写法
- [x] host API：`sessionStatus` / `memorySearch` / `memoryMark`（`plugin/api.mjs`）
- [x] `plugin/session-meta.mjs`：`readSessionHeader`（只解头部）/ `resolveSessionScopeKey`（状态 scopeKey 优先 → header.cwd）
- [x] `plugin/status.mjs`：`readSessionReportForId`（无状态文件也返回空 last*）+ `counters`
- [x] `client.js`：`ForgeSessionView`（三张状态卡 + 工作区记忆列表/搜索/state 过滤/停用·恢复）+ 注册 `conversation.view`
- [x] 测试：`test/session-view-api.test.mjs`、`test/client-smoke.test.mjs` 更新；`test/scope.test.mjs` 86 码
- [x] 契约 1.9：+`session/not-found` → **86 码**；root 0.1.4 / SDK 0.1.2
- [x] 沙盒真机（`verify` · port 3100 · 本地 link）跑一遍：tab 出现 → 渲染 → 停用/恢复
- [x] doc + README + design 16 + 本台账；最终测试 / 门禁 / 提交

## Entries

### 1. 设计（层级 / 数据放置）

- 设置页（settings.section）只放**全局**：算法选择 + 运行策略（`context-forge.json`）。
- 新增的会话视图页只放**会话级**（`auto/<sid>.json`、`recall/<sid>.json`、`memory-auto/<sid>.json` 的 `lastDecision` / `last` / `lastResult` / counters）+ **工作区级**（`memory-context` 按 `w:<cwd>` 可见性过滤的 claims；可搜索/改 state）。
- 全局 `extract-last.json` / `recall-last.json` 仍只作调试副产品，**不读**。
- 服务端解析 scope（不信任前端）：`resolveSessionScopeKey` 先看状态里 `last.scopeKey`/`lastResult.scopeKey`，否则 `readSessionHeader`（按帧解，只到 `type:"session"` 行）→ `workspaceScopeKey(header.cwd)`。

### 2. 代码

- `plugin/session-meta.mjs`（新）：`readSessionHeader(file)`、`resolveSessionScopeKey(home, sid)`、`safeSessionName`。
- `plugin/status.mjs`：抽 `readSessionReportForId({home, sessionId, registry})`；`buildSessionStatus` 复用；compression 增 `counters {autoRuns, stepsSinceLast, tokensGrownSinceLast, consecutiveNoBenefit, windowTokens}`。
- `plugin/api.mjs`：`sessionStatus`（返回 `{...report, scopeKey}`）、`memorySearch`（→ `searchClaims`）、`memoryMark`（→ `markClaimState`，Promise `.then`——`handleApi` 保持非 async，遗留同步调用方不受影响）；缺 sessionId → `session/not-found`；无 scope → `memory/no-scope`。
- `packages/sdk/contract/names.mjs`：ERROR_CODES + `session/not-found` → 86；`closed-set.json` 重新生成。
- `client.js`：
  - `ForgeSessionView(props)`：`sessionId = props.sessionId`；挂载/切换会话拉 `sessionStatus` + `memorySearch`，4s 轮询 `sessionStatus`；手动刷新；
  - 三张卡：自动压缩（算法 / 开关·压力阀·超时 / 最近判定中文原因 + `model-algorithm-not-allowed` 提示 / 上次执行净省 / 上次手动压缩 / 计数 / 错误）、自动召回（算法 / 开关·预算·条数 / 最近召回命中或跳过原因 / 命中 claimIds / 上次 query / 已注入条数）、记忆写入（提取器 / 开关·阈值 / 最近判定（`not-due` 带 turns/steps/compressions）/ 上次结果 / sinceLast）；
  - 工作区记忆：搜索框、state 下拉、列表（state 徽标 / kind / id / 文本 / scope / 出处 / 更新时间）、每行「停用」(→ invalidated) /「恢复」(→ observed)；`notice` 提示；空态文案；
  - 样式：复用 `forge-*` 前缀与继承色；CSS 数组增 view 区（`forge-view*` / `forge-kv` / `forge-badge` / `forge-mem-*`…）；
  - `apply`：除 `settings.section` 外新增 `ctx.slots.inject("conversation.view", () => ctx.slots.register({name:"conversation.view", id:"context-forge", order:50, label:() => "压缩与记忆"}, ForgeSessionView))`。
- 版本：root 0.1.3 → **0.1.4**；SDK 0.1.1 → **0.1.2**。

### 3. 沙盒真机读数（2026-12-24，`verify` · port 3100 · profile link 本仓）

- `dsh_sandbox start verify` → running；打开既存会话「提交前必须运行测试」→ 标签栏：对话 / 轨迹 / **压缩与记忆** / …（新页签可见）。
- 点「压缩与记忆」→ 页面渲染：头（会话 `session-7fcf40…` · 工作区 `w:c:/Users/Hanes/AppData/Local/Temp/dsh-sandboxes/verify/workspace`）；
  - 自动压缩卡：开 · 压力阀 35% · 超时 80ms；算法 `failure-first-extractive`；「本会话还没有压缩判定记录」；计数 自动 0 次 · 冷却 2 步 · 连续无收益 0；
  - 自动召回卡：开 · 300 tokens / 5 条；`lexical-claim-recall`；「本会话还没有召回记录」；已注入 0 条；
  - 记忆写入卡：开 · 每 1 轮 / 0 步 / 0 次压缩；`user-constraint-extractive`；「本会话还没有提取判定记录」；
  - 工作区记忆：`2 条匹配`（含 `u:*` 可见范围说明）；两条 claim 渲染（observed / rule / id / 文本 / scope / 出处 / 更新时间 /「停用」）；
  - 点第一条「停用」→ 状态变 `invalidated`、按钮变「恢复」、提示「已停用这条记忆（不再召回）。」；点「恢复」→ 回 `observed`、按钮变「停用」、提示「已恢复为可召回。」；页面数据即时刷新；`memory-context` verify 通过（同一 `markClaimState` 路径，单测覆盖）。
  - 既存会话没有 `lastDecision`/`last`/`lastResult`（v1.9.4 之前写的状态）→ 空态提示符合预期。
- 截图：`C:\Users\Hanes\.dsh\profiles\desktop\tmp\ui\sandbox-view.png`（未入库）。

### 4. 文档

- `docs/design/16-会话视图.md`（新）；README 增「v1.9.5 · 会话视图」节与边界更新；`docs/contract.md` v1.9 → 86 码 + §8 会话视图/API；`docs/caption/session-view.md`（本文件）。
- `docs/design/15` 是 v1.9.4 的审计/计划，保持原样（它的下一次入口在 §8 / D、E）。

## 校验读数

- `node --test test/` → **tests 230 · pass 230 · fail 0**（新增 `session-view-api` 3 条；client-smoke 更新）。
- `node scripts/wiring.mjs --check` → **PASS · unsettled=9 (max 9) · todo=3**。
- 基线（本改动前）：227 pass（v1.9.4）。

## Close

- Outcome：会话视图页签「压缩与记忆」已实现并在沙盒真机点通（渲染、停用、恢复）；`conversation.view` 注册、API、scope 解析、测试、文档齐；已提交。
- **未验证 / 边界**：设置页「运行策略」区仍未在沙盒里点开（只经 API 单测）；`context_compress_now` 仍为工具（不在此页面）；该页面只提供 invalidated/observed 切换，其他 state 走 `memory_mark` / CLI；4s 轮询无性能实测；组件文案仅中文，未接 locale；未发布；desktop 仍装旧 0.1.2。
- 下一步可选：设置页「运行策略」区沙盒实机点一遍；在会话视图里加「手动压缩」按钮（需要从宿主拿 agent/session 对象的桥，非本轮）；或继续 design 15 的 D / E。
