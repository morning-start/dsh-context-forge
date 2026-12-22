# Caption: 自动压缩生效设计 D-101/D-102（第十轮）

- Task: 按用户「你自己设计一下吧」，把上一轮留的两个待拍问题自己定下来并落成可执行代码：
  **D-101 生效方式 = 替换式**（历史中段 → 一条 digest 清单消息；否掉插入式）；**D-102 每会话状态 = 会话 sidecar**。
  产出：设计文档 05；digest 消息渲染、可压区间选择、预算/净省判定、sidecar 状态四块纯函数 + 用例。
- Criteria:
  - C1 `docs/design/05-自动压缩生效设计.md`：D-101/D-102 与理由（插入式为何不成立）、替换规则、消息格式、sidecar 形状、时序、适配层要的四个数、未验证清单。
  - C2 `contract/digest-message.mjs`：`renderDigestText` / `renderDigestMessage`（role/user、source.kind/form/algorithm/episode/digestHash/kept/dropped）/`digestHash`/`hasDigestMessage`；
    文本头尾标签 + 逐字行。
  - C3 `contract/auto-range.mjs`：`selectReplaceRange`（头保护 system/developer、尾保护最近 keepRecentTurns 个 user 轮、工具结果往前挪整对进尾、空中段 `nothing-to-compress`）、
    `middleTokens`、`digestBudgetTokens`（clamp(5%窗口, 200, 2000)）、`netSaving`（≥ max(1000, 2%窗口)）、`applyReplacement`（H/T 引用不变）。
  - C4 `plugin/auto-state.mjs`：`initialState/loadAutoState/saveAutoState/autoStatePath`（原子写、坏文件回全新）、`tickStep`、`observeUsage`、`applyRunOutcome`、`pruneAutoStates`（14 天按 mtime）。
  - C5 `npm test` 全绿、`npm run gate` PASS。
  - C6 台账 + 提交；未接宿主适配器如实写明。
- Gate: `npm test && npm run gate`
- Flow: changing code
- Approved: 「可以，你自己设计一下吧」

## 方案（要点）

| 决定 | 内容 | 理由 |
|---|---|---|
| D-101 | **替换式**：`decision.messages = H + digest消息 + T`；H = 开头的 system/developer；T = 最近 `keepRecentTurns` 个 user 轮（工具结果开头则整对前挪）；M = 中间全部 | 插入式只增不减，usage 下不来；替换不丢原件（日志/棋谱还在，digest 每行带 (episode, seq) 可回查） |
| D-102 | sidecar：`<DSH_HOME>/compress-memory-container/auto/<safe(sessionId)>.json`，含 autoRuns / stepsSinceLast / tokensGrownSinceLast / consecutiveNoBenefit / baselinePromptTokens / windowTokens / lastRunAt / lastOutcome / lastDigestHash | 内存态重启归零会绕过 maxPerSession、丢基线；不进会话日志（未知事件类型 fail-closed） |

净省门槛：`dropped = 中段估算 tokens − digest 估算 tokens ≥ max(1000, ceil(窗口×2%))` 才算收益，否则回滚原 decision。
digest 预算：`clamp(floor(窗口×5%), 200, 2000)` 估算 tokens。幂等键：`source.digestHash`（文本 sha256 前 16 位）；messages 里已有同 hash 就不再注入。

## Plan

- [x] 1. 设计文档 05（D-101/D-102、规则、格式、sidecar、时序、适配层四个数、未验证） | check: 条目 1 | deps: 0
- [x] 2. `contract/digest-message.mjs` + 用例 | check: `test/auto-apply.test.mjs` | deps: 1
- [x] 3. `contract/auto-range.mjs` + 用例 | check: 同上 | deps: 1
- [x] 4. `plugin/auto-state.mjs` + 用例 | check: 同上 | deps: 1
- [x] 5. 全量回归 + 台账 + 提交 | check: 条目 5 | deps: 2,3,4

## Entries

## 1. 设计：自己拍板两个开放问题

- Saw: 上一轮 `docs/design/04` §6 把"digest 怎么生效（插入 vs 替换）"与"每会话状态存哪"留给用户；用户回「你自己设计一下吧」。
- Decided: **D-101 替换式**——重新想了"插入式"：插入一条清单消息只让 prompt 更长，usage 不可能从 35% 压回 30%，
  与用户"维持 30–50%"的目标直接矛盾（它适合 longmemory 的提醒卡，不适合压缩）。替换式并不丢原件：
  会话日志/棋谱 append-only 还在，digest 每行带 `(episode, seq)`，可回查。
  **D-102 会话 sidecar**——`<DSH_HOME>/compress-memory-container/auto/<safe sid>.json`，重启不清零（否则 maxPerSession 被绕过、基线丢失）。
  同时定下：digest 净省门槛、幂等 hash、任何异常原样返回 decision 的失败语义。
- Did: 写 `docs/design/05-自动压缩生效设计.md`（含 `selectReplaceRange` 规则、digest 消息格式、sidecar 形状、一轮时序、`host.readUsage` 四数、未验证的宿主细节）。
- Outcome: done

## 2. digest 消息

- Did: `contract/digest-message.mjs`（`renderDigestText` / `renderDigestMessage` / `digestHash` / `hasDigestMessage` / `DIGEST_SOURCE_KIND`），消息字段与 longmemory 的 `makeUserMessageFallback` 形状对齐（role:'user' + id + content + source）。
- Evidence: `test/auto-apply.test.mjs` 前两条：头标签 `kept="3" dropped="0" hash="…"`、行逐字、source 七字段、hash 16 hex、同 digest 不同 id 同 hash、改内容 hash 变、hasDigestMessage 命中/不命中。
- Outcome: done

## 3. 可压区间 / 预算 / 净省

- Did: `contract/auto-range.mjs`：`selectReplaceRange`（系统/开发者开头保护；从末尾数最近 keepRecentTurns 个 `role==='user'` 轮；工具结果开头往前挪到调用方；空中段 `nothing-to-compress`）、`middleTokens`、`digestBudgetTokens`、`netSaving`、`applyReplacement`。
- Dead end: 净省门槛初设"窗口 5%"（照抄上一轮文档 0.05）——但触发在 35% 想压回 30%，毛省就是 ~5% 窗口，扣掉 digest 后永远达不到 5%
  ⇒ 自相矛盾的门槛。改为 `min(1000, ceil(窗口×2%))` 并同步文档 05。
- Evidence: 用例 4 条：头/尾/中段切分与引用身份；空中段；工具配对整对进尾；估算与预算（1M→2000、20K→1000、2K→200、未知→200）；净省正反例；替换后 H/T 引用不变、middle 不在结果里。
- Outcome: done

## 4. sidecar 状态

- Did: `plugin/auto-state.mjs`：`initialState` / `autoStatePath`（sessionId 消毒）/ `loadAutoState`（缺/坏/版本不符 → 全新）/ `saveAutoState`（tmp+rename）/ `tickStep` / `observeUsage`（baseline 为空→0；倒退截 0）/ `applyRunOutcome`（autoRuns+1、步数与增长清零、baseline 更新、无收益连击/清零）/ `pruneAutoStates`（14 天按 mtime，不抛）。
- Evidence: 用例 4 条（往返、坏文件、tick/observe/run/连击、prune）。
- Outcome: done

## 5. 全量回归与收口

- Evidence: `npm test` → `tests 105 · pass 105 · fail 0`（95 → 105）；`npm run gate` → `PASS · unsettled=9 (max 9) · todo=3`，D 段 `46 个可达`。
- Outcome: done

## Close

**Gate**（2026-12-22 晚，本机）：

```
npm test      exit 0 · tests 105 · pass 105 · fail 0
npm run gate  exit 0 · PASS · unsettled=9 (max 9) · todo=3 · 46 可达
```

**Criteria**

| # | 判据 | 结果 | 证据 |
|---|---|---|---|
| C1 | 设计文档 05：D-101/D-102 与理由、规则、格式、sidecar、时序、未验证 | ✅ | `docs/design/05-自动压缩生效设计.md` |
| C2 | digest 消息渲染 + hash + 幂等 | ✅ | 条目 2 的 2 条用例 |
| C3 | 区间/估算/预算/净省/替换 | ✅ | 条目 3 的 5 条用例 |
| C4 | sidecar 状态全部函数 | ✅ | 条目 4 的 4 条用例 |
| C5 | 测试与闸门 | ✅ | 105 通过；gate PASS；46 可达 |
| C6 | 台账 + 提交；未验证写明 | ✅ | 见下 |

**死路 / 我犯的错**

1. 净省门槛照抄成"窗口 5%"→ 与 35%→30% 的毛省 5% 矛盾，永远过不了；改 2% 并改文档。
2. 用例 import 名写错（模块导出 `autoStatePath`，用例写 `statePath`）→ 模块加载失败，改别名。
3. 两条用例前提错：`keepRecentTurns=0` 时头保护之后全部可压（应 ok=true）；tool-result 的 `messageText` 在没有 text 片段时是 `""`，用例补了一个 text 片段才断言 "boom"。

**未验证（不写成结论）**

- **没写真实宿主适配器**：没有 `agent/pre-step` 的接线。以下宿主事实还没对着运行版本核过：`payload.agent.session.id` 的取法、
  **真实 usage 从哪来**（tokenMeter / request usage）、消息上有没有 turn/seq 标记（现在按 `role==='user'` 数轮）、返回的替换后 `decision.messages` 宿主是否持久化成 surface（决定会不会每步重压）。
- 没有拿真实会话的 usage 序列回放 `shouldAutoCompress`（上一轮已列）；因此 35%/30%/50%/40K·5%/净省 2% 这套数字没被实测校准。
- `selectReplaceRange` 的"轮"按 `role==='user'` 计数；若 DSH 的消息形状（例如注入卡也是 user）不同，会数错 —— 需要宿主消息形状确认后调整。
- 设置页的「自动触发阀位」与新的设计仍只在 vm 冒烟 / 文本输出里验证过，没在真实 DSH GUI 看到过（插件仍未装进 profile）。

**Plan 怎么结束的**：5 条全 `[x]`，无 `[~]`。

**下一轮入口**：① 对着运行中的 DSH 探一次 `agent/pre-step` 的 payload/decision 形状 + 真实 usage 接口（读宿主源码或加探针），写出真正的适配器（按 05 §5 的时序）；
② 拿真实会话 usage 序列回放；③ 装进沙盒 DSH 把设置页与首次自动压缩真机验一遍。
