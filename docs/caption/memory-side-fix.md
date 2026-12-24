# Caption: 记忆侧修复（v1.9.7）

- Task: 用户 2026-12-24：「先看一下记忆的代码，是不是有这些问题呢？」→ 审查后用户：「可以，开始修复」。
- Flow: changing code。Gate: `node --test test/` + `node scripts/wiring.mjs --check`。

## 改了什么

| 文件 | 改动 |
|---|---|
| `packages/sdk/algorithms/memory-rule-recency.mjs` | 新增导出 `claimOccurredAt(claim)`：顶层 `occurredAt` 优先，否则 `support[].occurredAt` 取最大；`recency` 改用它（修前只读顶层 → 恒 1）。 |
| `packages/sdk/algorithms/extraction-constraint.mjs` | 问句（`QUESTION_RE`）跳过；`>` 引用行跳过；改成逐行 normalize + 切句；`support[0].occurredAt = ev.time`（有就写）。 |
| `plugin/memory-auto.mjs` | 新增内部 `extractAll`：limit 打满时按「本批最旧产出 seq」作下一批上界往前分批，直到 `< limit`；跨批按 quote 去重；scope 取 `session?.header?.cwd ?? session?.cwd`（与 recall-inject 对齐）+ 文案。 |
| `test/algorithms.test.mjs` | +2：RPR 衰减行为（support.occurredAt 生效/无时间戳不衰减/顶层优先/多出处取最大）；UCE 去噪（问句、引用行、要不要 不抽；只剩 2 条真约束；occurredAt；conformance ok）。 |
| `test/memory-auto-hook.test.mjs` | +2：limit=2 打满 → 4 条不同约束全拿到（跨批同句去重，游标=9）；无 header 只有 `session.cwd` 也能提取（`w:d:/work/demo`）。 |
| `package.json` / `packages/sdk/package.json` | root 0.1.5 → **0.1.6**；SDK 0.1.2 → **0.1.3**。 |
| `README.md` / `docs/design/18-记忆侧修复.md` / 本台账 | v1.9.7 节 + 设计复盘 + 台账；用例数 231 → 235。 |

## Evidence

```
node --test test/                tests 235 · pass 235 · fail 0   （231 → 235，+4）
node scripts/wiring.mjs --check  PASS · unsettled=9 (max 9) · todo=3

修前（沙盒真机，迁移的长会话）：memory-auto ok · claims 10 / accepted 10 / written 10 · lastSeq 13710
  10 条 claim 的文本多为问句/引用片段（如「还应该做什么」「应该是两部分吗？」「如果不能，是因为什么」
  「> 不能直接接进现在的契约。」）；occurredAt 在沙盒 16 条 + 真库 27 条 claim 中出现 0 次。
修后重放（tmp/audit：同一批量事件 seq<13702）：
  UCE limit=1000 → 10 → 2 条：10459 rule「这个信息展示面板不要放在设置上面。」
                              4948 preference「就是以压缩、记忆插件的本质来看…我们应该借鉴。」
  两条都带 occurredAt（1798032360216 / 1798006836121）。
  memory-auto replay：limit=12 → 2 条；limit=1 → 2 条（分批 + 跨批去重后，不再只拿 1 条 / 不再重复）。
RPR 探针：新 1 天 / 旧 60 天，support.occurredAt → 修前 1.328 / 1.328；修后 1.282 / 0.673。
```

## 边界 / 没做的

- 同款 `covers-mismatch` 在记忆侧**不存在**（记忆代码不读 `session.surface`；只用事件 seq 游标）—— 见设计 18 §0。
- UCE 过滤是机械的「宁可少抽」：含「什么/怎么/吗」的陈述句也可能误滤（如「无论什么情况都不要…」）；未引 LLM 重排。
- `extractAll` 的批边界消息里没装下的句子会随本批被越过；没为它引「跳过已产出」的复杂度。
- 沙盒 `verify` home 里的旧 10 条噪声 claim 没清（沙盒数据）；真实 desktop 库 / 会话未动。
- 契约 1.9 未变；桌面 profile 仍装旧 0.1.2；未发布。
