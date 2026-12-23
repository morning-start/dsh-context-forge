# Caption: 算法自带的增长闸生效（第十五轮）

- Task: 用户 2026-12-23：「autoTrigger.growthFloorTokens 在 provider.mjs 校验里被接受，但 effectiveGrowthFloor 只读全局策略的 growthFloorTokens/Ratio —— 算法自带的增长闸目前没有生效，只有 pressureThreshold 生效 —— 把这个改了」。
- Approved: 同上原话。Flow: changing code。Gate: `npm test && npm run gate`。

## 改了什么

语义（定下来的）：**算法的 `autoTrigger.growthFloorTokens` 覆盖增长闸的「绝对上限」；窗口缩放比例 `growthFloorRatio` 仍用策略的**。
`G = min( 算法.autoTrigger.growthFloorTokens ?? policy.growthFloorTokens , ceil(windowTokens × policy.growthFloorRatio) )`；算法写 `0` = 对这个算法关掉增长闸（与策略 `growthFloorTokens:0` 同义）；非法值（负/非整数）忽略、退回策略。

| 文件 | 改动 |
|---|---|
| `contract/auto.mjs` | `effectiveGrowthFloor(policy, windowTokens, algorithm = null)`：绝对上限优先取 `algorithm.autoTrigger.growthFloorTokens`（`Number.isInteger && >=0` 才认），否则策略的；`shouldAutoCompress` 里构造 `algorithm = { autoTrigger: s.algorithmAutoTrigger ?? null }` 并传入（`algorithmAutoTrigger` 本来就整包带着算法描述符的 `autoTrigger`）；JSDoc 类型补 `growthFloorTokens`。 |
| `test/auto.test.mjs` | +2 条：① `effectiveGrowthFloor` 的算法覆盖（5000 覆盖 40000；仍与窗口×5% 取小；60000→50000；0=关；缺省/非法退回策略；ratio=0 不缩放）；② `shouldAutoCompress`：同一水位/步数 grown 900、窗口 20000（策略闸 1000）→ 被拦 `growth-floor-not-met`；带 `algorithmAutoTrigger:{growthFloorTokens:500}` → `run:true` 且返回 `growthFloorTokens:500`；自带 8000 仍被窗口×5% 限成 1000；自带 0 直接放行；不影响压力阀判定。 |
| `test/auto-hook.test.mjs` | +1 条端到端：同一假会话首压（usage 7000/20000，benefit true，baseline 7000），之后 grown 900、走 5 步：默认算法（策略闸 1000）→ `autoRuns` 仍 1；换成 `autoTrigger:{growthFloorTokens:500}` 的 FFE → `autoRuns` 2，且 `lastOutcome.reason:"digest-empty"`（此时中段只剩上一条 digest），`appends` 仍 1（空 digest 不换）。 |
| `docs/design/04-自动压缩限制.md` | 「预留：当前以全局增长闸为准」→ 新语义 + 公式（绝对上限 = 算法 ?? 策略；ratio 始终策略）。 |
| `docs/contract.md` / `README.md` | 端口说明与自动压缩一行补上 `autoTrigger.growthFloorTokens` 生效口径。 |
| `docs/caption/auto-valve-growth-gate.md` | 旧台账里「还没消费」那条加「→ 2026-12-23 已修」指针。 |

## Evidence

```
npm test      tests 126 · pass 126 · fail 0    （123 → 126：+2 auto.test +1 auto-hook）
npm run gate  PASS · unsettled=9 (max 9) · todo=3 · 50 个可达
```

## 边界 / 没做的

- `catalog.buildCatalog` 的 `autoTrigger` 仍只暴露 `{pressureThreshold, source}`（设置页只显示压力阀）；没把增长闸加进目录/UI。
- 算法自带 `growthFloorTokens` 只在**非第一次**（`autoRuns > 0`）的增长闸分支生效（与全局增长闸一致：第一次本来就不看增长闸）；硬顶 50% 依然可绕过增长闸。
- 没有真实会话回放校准阈值；本次只改了纯函数与钩子接线，126 用例全绿。
