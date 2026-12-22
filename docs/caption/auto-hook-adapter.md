# Caption: 真宿主适配器 —— agent/pre-step 自动压缩（第十一轮）

- Task: 按 05 设计的时序写出**真实**的 `agent/pre-step` 适配器并挂进 bundle：每一步用宿主 `tokenMeter.contextPressure` 的真实
  usage 判 `shouldAutoCompress`，命中就把历史中段换成一条 digest 清单消息并记 sidecar；任何异常/不净省/不命中 → 原样透传。
- Criteria:
  - C1 宿主契约已核对（`cordis_inspect`）：事件 `agent/pre-step` 的 waterfall 签名与 `PreStepDecision` 形状；`tokenMeter.contextPressure(session) → {pressureTokens?, contextWindow?}`；
    `session.snapshotEvents()`；消息 role 集合（system/developer/user/assistant/tool）。（结论写进 05 §6.5）
  - C2 `plugin/auto-hook.mjs`：策略关 → 原样返回同一个 messages 数组、不写状态；usage 读不到 → 不压不写；命中 → H + digest + T（H/T 原对象）、digest 过 validateDigest + verifyDigest；
    幂等（同 digestHash 不重复替换）；净省才替换；不净省/校验失败 → 原样 + 计一次无收益；`usesModel=true` 的算法默认不进自动通道；reject 决策原样返回。
  - C3 `index.js`：保留 webServer 路由注册，另经 `ctx.effect(() => ctx.on("agent/pre-step", autoPreStep))` 注册钩子（`ctx.on` 缺失时跳过、不抛）。
  - C4 用例：`test/auto-hook.test.mjs` 8 条 + host-entry 补一条钩子注册断言；`npm test` 全绿（105 → 114）；`npm run gate` PASS。
  - C5 文档（05 §6.5 + README）与台账同步；**未在真实 DSH 实例里跑过**如实写明。
- Gate: `npm test && npm run gate`
- Flow: changing code
- Approved: 「可以，继续」（上一轮"下一轮入口"就是写适配器 + 回放 + 沙盒验证）

## 方案

1. **先探宿主，不猜**：`cordis_inspect(Event, agent/pre-step)` → 签名、payload、PreStepDecision；`cordis_inspect(Service, tokenMeter)` → usage 字段。
2. **`plugin/auto-hook.mjs`**：`createAutoPreStep({home, registry, ctx, readUsage?, now?})` 返回 `(payload, next) => decision`；`readUsage` 可注入（测试），默认读 `ctx.get("tokenMeter").contextPressure(payload.agent.session)`。
   事件取 `session.snapshotEvents()`；棋谱取 `<home>/chess-context/sessions/<safeSid>/graph.json`（没有→null）；episode = `ep-<sid8>`。
3. **`index.js`** 注册：在 `ctx.effect` 里 `ctx.on("agent/pre-step", autoPreStep)`（`ctx.on` 不存在就不注册——测试假 ctx 仍工作）。
4. 策略/选择从 `<home>/compress-memory-container.json` 读（`autoPolicy` 字段；缺/坏 → 默认关）。

## Plan

- [x] 1. cordis_inspect 探 `agent/pre-step` 与 `tokenMeter` 契约 | check: 条目 1 | deps: 0
- [x] 2. `plugin/auto-hook.mjs` 全套时序 | check: `test/auto-hook.test.mjs` | deps: 1
- [x] 3. `index.js` 注册钩子（保留路由）；更新 host-entry 相关测试 | check: `npm test` | deps: 2
- [x] 4. 全量回归 + 文档（05 §6.5、README）+ 台账 + 提交 | check: 条目 4 | deps: 3

## Entries

## 1. 探宿主契约（cordis_inspect，运行时）

- Saw:
  - Event `agent/pre-step`：waterfall；
    `(payload: { agent, messages, turn, step, signal, modelSelection }, next: () => Promise<PreStepDecision>) => Promise<PreStepDecision>`；
    `PreStepDecision = {kind:'reject'} | {kind:'enter', messages: UserMessage[], startsRequestSeries?: true}`；描述："Reject a proposed step or replace the messages that enter it. Calling next() preserves the current messages."
  - Service `tokenMeter`：`contextPressure(session) → Pick<ContextPressureProjection,'pressureTokens'|'contextWindow'>`（"Read the latest logged provider prompt size and route capacity"，没记录时字段 absent）；
    `measure(session, requestHeader?) → TokenMeasurement { totalTokens, surfaceTokens, baseline{kind:'none'|'estimated'|'usage'} … }`；`estimateMessage(message)`。
    可选访问：`ctx.get("tokenMeter")`（requiresUndefinedCheck）、或硬注入 `tokenMeter`。
  - Session 类型：`id`、`snapshotEvents()`、`surface`、`deriveMessages()`、`append()`…；消息 role ∈ system/developer/user/assistant/tool；tool 结果是 role='tool' 的消息，tool-call 是 assistant 的 content block。
  - compact 的 `engine.mjs:1494` 就是 `ctx.on("agent/pre-step", async (payload, next) => …)`；payload.agent.session 可用。
- Decided: usage 走 `contextPressure`（"latest logged provider prompt size" 最贴近"这一步真实用量"）；读不到 → 不压（不估）。
  事件走 `session.snapshotEvents()`（不读正在写的 zstd 文件，避免撕裂/滞后）。
- Outcome: done

## 2. 适配器 `plugin/auto-hook.mjs`

- Did: `createAutoPreStep({home, registry, ctx, readUsage, now})` →
  `next()` → 只处理 enter → `sessionId = payload.agent.id ?? session.id` → 真实 usage（缺→原样）→ `tickStep(loadAutoState)` + `observeUsage` →
  `policy.enabled` 才继续（关着连状态都不写）→ `registry.select("compression", selection.compression)` →
  `shouldAutoCompress`（失败→persist+原样）→ `session.snapshotEvents()`（空→原样）→ 读图 → `algorithm.run({events, graph, episode, budgetTokens})` →
  `validateDigest` + `verifyDigest`（不过 → 记一次 no-benefit）→ `selectReplaceRange` → `renderDigestMessage` → `hasDigestMessage` 幂等 →
  `netSaving`（不够 → 记 no-benefit）→ `recordAutoRun` → `applyRunOutcome` → `saveAutoState` → `{...decision, messages: applyReplacement(range, digestMsg)}`；最外层 catch → 原样返回。
- Dead end 1: 最初 import 里写了不存在的 `digestBudgetTokens`（从 auto.mjs）→ SyntaxError 前就 node --check 抓到；改从 auto-range.mjs 取。
- Dead end 2（真 bug）: `recordAutoRun` 的 `compressibleTokens` 我传的是 `removedTokens`（中段估算）→ 替换整段中段时 dropped/compressible ≈ 95% > maxDropRatio 0.5
  → 每次都被判 `drop-cap-exceeded`、`consecutiveNoBenefit` 涨到 1，happy path 用例红。改成传 `usage.promptTokens`（"可压区" = 本次真实上下文）：
  丢 1614 / 7000 ≈ 23% ≤ 50%、保留 ≥40%、resulting (7000−1614)/20000 ≈ 0.269 ≤ 0.30 → benefit true。
- Outcome: done

## 3. index.js 注册 + 用例

- Did: `index.js` 加 `createAutoPreStep` + `ctx.effect(() => ctx.on("agent/pre-step", autoPreStep), label)`（`ctx.on` 不存在时返回空 disposer）；保留 `webServer` 路由。
- Evidence: `test/auto-hook.test.mjs` 8 条全过：配置缺省→默认关；关→同一数组、不写文件；usage {}→不压不写；happy path（0.35 → 丢中段 → 0.27，H/T 原对象，digest 头/来源/shape，sidecar：autoRuns 1、baseline 7000、benefit true、dropped>1000）；
  增长闸（8100 时 grown 100<1000 不压、steps 累计到 5、10000 时压、autoRuns 2）；幂等（带 digest 的 messages 再进 → 同一数组、autoRuns 仍 1）；
  reject 原样、净省不够原样并记 no-benefit 1；usesModel=true 算法默认通道不调用（called 0）。
- Outcome: done

## 4. 全量回归与收口

- Evidence: `npm test` → `tests 114 · pass 114 · fail 0`（105 → 114：+8 适配器 +1 host-entry 钩子断言）；`npm run gate` → `PASS · unsettled=9 (max 9) · todo=3`、`48 个可达`。
- Did: 05 §6.5（已核对宿主事实表）+ 状态行、§7 标题；README 把"还没接宿主适配器"改成"已接 agent/pre-step，未在真实实例跑过"。
- Outcome: done

## Close

**Gate**（2026-12-22 深夜，本机）：

```
npm test      exit 0 · tests 114 · pass 114 · fail 0
npm run gate  exit 0 · PASS · unsettled=9 (max 9) · todo=3 · 48 可达
```

**Criteria**

| # | 判据 | 结果 | 证据 |
|---|---|---|---|
| C1 | 宿主契约核对（事件/usage/session/role） | ✅ | 条目 1；05 §6.5 |
| C2 | 适配器全时序 + 各失败分支透传 | ✅ | 条目 2；auto-hook 8 条用例 |
| C3 | index.js 注册钩子且保留路由 | ✅ | 条目 3；host-entry 用例仍绿 |
| C4 | 用例 8 条 + 全量 114 + gate | ✅ | 114 通过；gate PASS；48 可达 |
| C5 | 文档同步 + 未在真机验证写明 | ✅ | 05 §6.5/§7；README；本文件 |

**死路 / 我犯的错**

1. 不存在的 `digestBudgetTokens` 从 `auto.mjs` 导入（它导出在 `auto-range.mjs`）→ `node --check` 当场红。
2. `recordAutoRun(compressibleTokens = removedTokens)` → 全量替换中段时比例恒 ≈95% 撞 `maxDropRatio`，每步判无收益 → `consecutiveNoBenefit=1`，happy path 红；改成 `usage.promptTokens` 当"可压区"分母。
3. 用例 ① happy path 起初用 0.40 水位 → 丢 1614 后 resulting 0.32 > 0.30（`above-target`）→ 不算收益；改 0.35（7000/20000）→ 0.269。
4. `makeHandler` 起初把 registry 写死成内置 `REGISTRY`，`usesModel=true` 的假算法没被选上 → 改传参。

**未验证（不写成结论）**

- **没在真实 DSH 实例里跑过**：`ctx.on("agent/pre-step")` 的注册在真宿主是否如此生效、`payload.agent.session` 是否真的在 payload 上（类型声明里 `Agent` 只写了 `id`，`session` 来自 compact 的用法与 Session 接口）、
  **返回替换后的 `decision.messages` 宿主是否持久化进 surface**（若不持久化，下一步的 `decision.messages` 又会是原始历史 → `hasDigestMessage` 检查不到上次 digest → 每步都会重压，直到撞 autoRuns 上限）。
- **`contextPressure` 在本机真实会话上的值未观测**：`pressureTokens/contextWindow` 何时有值、是否与 `measure().totalTokens` 一致、是否跨路由变化 —— 还没打日志看过。
- **和 compact 的冲突**：本机 desktop profile 装着 `dsh-gokifu-compact`，它自己的阈值是 `thresholdRatio 0.35`（`config-schema.mjs:46-53`）——我们的缺省阀位也是 35%，两者会同时触发；
  `yieldWatermark 0.80` 原本是给官方 compaction-basic 让路的，没考虑 compact 的低阈值。装上之后谁先谁后、要不要把自家阀位调高或检测对端阈值，未处理。
- 拿真实会话 usage 序列回放 `shouldAutoCompress` 没做；设置页没在真 GUI 看过；沙盒/真机安装没做。

**Plan 怎么结束的**：4 条全 `[x]`，无 `[~]`。

**下一轮入口**：① 装进一个沙盒 DSH（或用隔离 profile）把插件加载起来，开 autoPolicy，看日志确认 `agent/pre-step` 被调用、`contextPressure` 有值、digest 是否出现在下一轮 `decision.messages`/surface；
② 若不持久化 → 把 digest 写进会话（如 `session.append("user/message", …, surfaceOp replace)` 的方式，参考 compact 的 `session.append`），或改用 surface 级替换；
③ 处理与 compact 的 35% 冲突（调阀位/让路检测）。
