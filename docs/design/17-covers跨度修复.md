# 17 · covers 跨度修复：长会话自动压缩不再误报 `covers-mismatch`（v1.9.6）

> 2026-12-24。用户：「用长会话测一下能否自动压缩 可以把 @session-2717900c… 迁移进沙盒的数据看一下」。
> 真机第一跑：自动压缩**触发了**（`autoRuns:1`）却立刻返回 `covers-mismatch`；查下来是
> `compress-core` 拿「surface 首尾节点的 seq」当「被摘事件的 seq 跨度」比较，而 surface 的节点顺序
> 在有过一次 replace 之后就不等于 seq 数值顺序了。

## 1 · 复现（verify 沙盒真机）

- 把真实长会话 `session-2717900c-09ba-490e-82dd-9814f1f39ce0`（13.6 MB、13688 events、surface 762 节点）
  的日志复制进 `verify` 沙盒 home，改 header.cwd → 沙盒 workspace，挂进 `storages/workspace.json` 的 sessionIds。
- 打开会话（UI 显示「记忆压缩插件契约实现」）发一条 `请只回复一个字：好。` → `agent/pre-step` 的自动压缩走了全流程：
  usage 595508 / 1,000,000（59.55%）→ 过了压力阀、硬顶；算出中段 723 个节点 → 跑 FFE → **2 ms 后** `covers-mismatch`。
- 沙盒状态文件 `<home>/context-forge/auto/<sid>.json`：`autoRuns:1`、`consecutiveNoBenefit:1`、
  `lastDecision.reason:"covers-mismatch"`、`lastOutcome.benefit:false`、`lastDigestHash:null`。
- 同一时刻 `memory-auto` / `recall` 都正常写了状态（问题只在压缩这一步）。

## 2 · 根因

`planSurfaceReplacement`（`plugin/surface-range.mjs`）里：

- `startSeq = nodes[startNodeIdx]`、`endSeq = nodes[endNodeIdx]` 是给宿主的 `surfaceOp:{op:'replace',startSeq,endSeq}`
  用的**位置边界**（宿主按 `nodes.indexOf(startSeq)` / `indexOf(endSeq)` 定位）；
- `shadowedSeqs = nodes.slice(startNodeIdx, endNodeIdx + 1)` 是**按 surface 顺序**的节点 seq 列表。

平时两者一致；但这局里之前有过一次宿主原生 compaction：seq 11581 是一个 `user/message`（`source.kind:"compact-checkpoint"`）
的 **replace 节点**（删掉 9185..11570）。它落位后，surface 上它后面跟着的是更早 append、seq 更小的节点：

```
…, 11581 (replace), 11573 (append), 11588, 11589, …
```

→ 本次 plan：`startSeq=11581`、`endSeq=13581`、`shadowedSeqs` 共 723 个，但其中最小的 seq 是 **11573**。

FFE（以及按输入事件取 min/max 的算法）算出的 `covers = {min(scoped seq), max(scoped seq)} = {11573, 13581}`；
`compress-core` 原来按 `covers.startSeq === plan.startSeq && covers.endSeq === plan.endSeq` 校验 → 11573 ≠ 11581 → 拒绝。
（`covers` 语义是「被摘事件的 seq 跨度」；`surfaceOp` 的边界才是 surface 位置，两回事。）

## 3 · 修法（`plugin/compress-core.mjs`）

- 取 `shadowedSeqs` 的 **min/max** 作为期望的 `covers` 跨度 `span`；
- 算法给了 `covers`：须 === span（并保持 `shadowedSeqs` 全在 `[start,end]` 内）；不符仍 `covers-mismatch`（旧用例 `{1,99}` 仍拒绝）；
- 算法没给（旧提供方）：宿主补 `span`（而不是 surface 首尾）；digest 文本 `covers="…"` / `source.covers` 随之用 span；
- `surfaceOp:{op:'replace',startSeq:plan.startSeq,endSeq:plan.endSeq}` 与 `sourceEventSeqs:[...shadowedSeqs]` **不变**（仍是位置边界 + surface 顺序）。

## 4 · 验证

- 新增单测 `test/auto-hook.test.mjs`（v1.9.6）：假会话先做一次 compact-checkpoint 的 replace（seq 7 替换 1..2），
  再 push seq 8/9 → nodes `[0,7,3,4,5,6,8,9]`；中段 = `[7,3,4]`，`surfaceOp {startSeq:7,endSeq:4}`，
  `source.covers {startSeq:3,endSeq:7}`、文本 `covers="3-7"`；digest 落盘、`lastOutcome.benefit:true`。
  旧代码这条会挂在 `s.appends.length === before`（covers-mismatch）。
- `node --test test/` → **231 pass / 0 fail**；`node scripts/wiring.mjs --check` → PASS。
- 沙盒真机（fix 后重启 verify，重置该会话 auto 状态，再发同一条消息）：
  - `lastDecision`：`{reason:"compressed", mode:"extractive", algorithm:"failure-first-extractive", elapsedMs:1, benefit:false}`
  - `lastOutcome`：`removedTokens 393472 / digestTokens 92 / droppedTokens 393380`、`replacedSeqs` 723 个、`covers {11573,13581}`；
    `lastDigestHash: 46aff04dc2196a5c`；
  - 会话日志：seq 13699 `user/message`（`source.form:"digest"`，`surfaceOp:{op:"replace",startSeq:11581,endSeq:13581}`，723 个 `sourceEventSeqs`）→ 一步之后 `assistant/message` 回复「好」、`turn/end {kind:"completed"}`；
  - 下一请求 usage：`inputTokens 30446 / outputTokens 145 / totalTokens 38271 / cacheReadTokens 7680`（压前基线 595508）；
  - surface：762 节点 → 40（digest 后 step 又 append 8 条 → 48）；UI 会话视图卡：「已压缩 · 1 分钟前 / 上次执行 无收益 · 净省 393380 tokens / 自动 1 次 · 冷却 0 步 · 连续无收益 1」；
  - 截图：`C:\Users\Hanes\.dsh\profiles\desktop\tmp\ui\sandbox-after-compress.png`（不入库）。

## 5 · 不是 bug 但要知道：这次 `benefit:false`

`recordAutoRun`（design 04 §4）按 `droppedTokens / usage.promptTokens = 393380 / 595508 = 66%` 记账：
超过 `maxDropRatio 0.50`（`drop-cap-exceeded`）且保留 < `minRetainRatio 0.40`（`retain-floor-broken`）→ 记无收益，
`consecutiveNoBenefit` 1。压缩**照样生效**（替换已在核算之前发生），但 UI 上会同时看到「已压缩」与「无收益」。
这是抽取式 FFE 一次把 59.5% 的上下文压到 3.8% 的结果，跟策略里 50%/40% 的帽冲突。改了数字或改了判定语义是**用户的决定**
（design 04 的默认值），本次未动；连续两次无收益会 `suspended-no-benefit`，下一轮需留意。

## 6 · 沙盒侧的改动（只在 verify 沙盒 home，不入库）

- 迁移日志的 `agent-preset/selected`（seq 3）`dsh` → `standard`：该会话原来选的 `dsh` 预设在 desktop profile 里由
  `@morning-start/dsh-plugin-creator` bundle 定义（`preset-dsh`），verify 沙盒没挂这个 bundle → resume 报
  `Unknown agent preset: dsh`（`POST /api/session/prompt` 的 `gateway/internal`）。只改了沙盒副本的这一条事件。
- `verify` profile 的 `cordis.patch.yml`：给 magpie 的 `qwenwork-intl/deepseek-flash` 补了 `reasoningEfforts`（原来会话的
  `reasoningEffort:"high"` 被拒 `UNSUPPORTED_REASONING_EFFORT`，turn 还没到 model 就 end 了 —— 注意 `pre-step` 在此之前已跑过），
  并把 `contextWindow` 45000 → 1000000（与 desktop 一致）。
- 修完后重测前删掉了该会话的 `context-forge/auto/<sid>.json`（否则上一次无收益留下的冷却 1 步 / 连续无收益 1 会挡住第一次触发）。

## 7 · 边界

- 只在一局真实长会话上验过；第二次增量压缩、原生 compaction 之后的再压缩没有回放。
- 修复依赖「算法按输入事件的 min/max 声明 covers」；若第三方算法给的 covers 与 span 不同（例如只按 items 的 seq）仍会被拒绝（既有契约）。
- 沙盒 home 的 `memory-context` 这次自动提取又写了 10 条 claims（`written 10`）——沙盒副作用，不影响真实库。
