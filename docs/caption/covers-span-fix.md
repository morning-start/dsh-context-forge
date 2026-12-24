# Caption: 长会话自动压缩 covers 跨度修复（v1.9.6）

- Task: 用户 2026-12-24：「用长会话测一下能否自动压缩 可以把 @session-2717900c-09ba-490e-82dd-9814f1f39ce0 迁移进沙盒的数据看一下」。
- Flow: changing code（真机发现 bug → 修 → 复验）。Gate: `node --test test/` + `node scripts/wiring.mjs --check`。

## 改了什么

| 文件 | 改动 |
|---|---|
| `plugin/compress-core.mjs` | covers 校验/补值改用 `shadowedSeqs` 的 **min/max 跨度**（`span`），不再用 surface 首尾节点 `plan.startSeq/plan.endSeq`；`surfaceOp` 与 `sourceEventSeqs` 不变。 |
| `test/auto-hook.test.mjs` | +1 条 v1.9.6 回归：先做一次 compact-checkpoint 的 replace，再做一次自动压缩（nodes `[0,7,3,4,5,6,8,9]`）→ `covers {3,7}`、文本 `covers="3-7"`、digest 落盘、benefit true。 |
| `package.json` / `README.md` | 根版本 0.1.4 → **0.1.5**；README 新增「v1.9.6」节；用例数 230 → 231。SDK 仍 0.1.2（无契约变化）。 |
| `docs/design/17-covers跨度修复.md` | 新设计/复盘：复现、根因、修法、真机读数、benefit 说明、沙盒侧改动（preset/推理档）、边界。 |

## Evidence

```
node --test test/                tests 231 · pass 231 · fail 0   （230 → 231）
node scripts/wiring.mjs --check  result: PASS · unsettled=9 (max 9) · todo=3

verify 沙盒（port 3100）真机，迁移真实长会话后发「请只回复一个字：好。」：
  fix 前：autoRuns 1 · consecutiveNoBenefit 1 · lastDecision.reason "covers-mismatch" · elapsedMs 2 · lastDigestHash null
  fix 后：autoRuns 1 · lastDecision.reason "compressed" · mode extractive · elapsedMs 1
          removedTokens 393472 · digestTokens 92 · droppedTokens 393380 · replacedSeqs 723 · covers {11573, 13581}
          digest seq 13699（source.form digest, surfaceOp replace 11581..13581, 723 sourceEventSeqs）
          下一请求 usage inputTokens 30446 / totalTokens 38271（压前 pressure 595508 / 1,000,000 = 59.55%）
          assistant 回复「好」、turn/end completed；surface 762 → 48（其中压后 40）
          UI「压缩与记忆」：已压缩 · 1 分钟前 / 无收益 · 净省 393380 tokens / 自动 1 次 · 冷却 0 步 · 连续无收益 1
          截图 C:\Users\Hanes\.dsh\profiles\desktop\tmp\ui\sandbox-after-compress.png（不入库）
```

## 边界 / 没做的

- 记账 `benefit:false`（`drop-cap-exceeded` + `retain-floor-broken`，dropped/compressible = 66% > maxDropRatio 50%、保留 < minRetainRatio 40%）是 design 04 §4 的既有定义，压缩仍生效；是否调数字/改语义留给用户，未动。
- 只验了一局（13688 events 的真实长会话）的第一次自动压缩；第二次增量压缩、原生 compaction 之后再压未回放。
- 沙盒侧：迁移副本的 `agent-preset/selected` `dsh`→`standard`（verify profile 没挂定义 `dsh` 预设的 plugin-creator bundle）；verify profile 给 magpie 模型补 `reasoningEfforts`、`contextWindow` 1000000；重测前删了该会话 auto 状态。均为沙盒 home 数据，未动真实 profile / 真实会话。
