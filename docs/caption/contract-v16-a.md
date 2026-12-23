# Caption: 契约 v1.6-a —— digest.covers + 增量 fold（每段只摘一次）+ digestItem.ref（第十六轮）

- Task: 用户「可以」—— 批准按 `docs/design/06-契约v1.6-借鉴清单.md` 的顺序落地 v1.6-a：
  借 gokifu-compact 的「增量 fold / 每段只摘一次」+「出处可回查」。
- Scope（v1.6-a）：
  - P0-① `digest.covers:{startSeq,endSeq}`（可选字段，只加不改）+ `validateDigest` 校验 + 一致性范围检查；
  - **增量 fold**：`planSurfaceReplacement` 把紧跟受保护头部之后的连续 digest 当「已折叠边界」跳过（不进中段、不进 shadowedSeqs）；
    auto-hook 给 digest 补/验 covers，落进消息 `source.covers` 与文本头 `covers="a-b"`；
  - P1-⑤ `digestItem.ref?:{edgeId?,nodeId?}`（可选，图出处）；FFE 的 failure 项带 `ref.edgeId`。
- Gate: `npm test && npm run gate`；Flow: changing code；Approved: 「可以」。

## 改了什么

| 文件 | 改动 |
|---|---|
| `contract/names.mjs` | `CONTRACT_VERSION 1.5 → 1.6`；新错误码 `digest/coverage`、`digest/ref`、`conformance/covers-out-of-range`（59 → 62 码）。 |
| `contract/closed-set.json` | `npm run names:write` 重生成（gate 查无漂移）。 |
| `contract/validate.mjs` | `validateDigest`：`covers`（可选）必须是 `{startSeq,endSeq}` 非负整数且 start≤end，且每个 `item.seq` 必须落在 `[start,end]`（否则 `digest/coverage`）；`item.ref`（可选）只允许 `edgeId/nodeId` 非空字符串、至少一个（否则 `digest/ref`）。旧 digest 不带这两个字段照旧通过。 |
| `contract/conformance.mjs` | 加了第 5 条：`digest.covers` 给了就必须落在 `sample.events` 的 seq 范围内（否则 `conformance/covers-out-of-range`）；注释同步。 |
| `contract/digest-message.mjs` | + `isDigestMessage(m)`；`renderDigestText`：有 covers 时头里多写 ` covers="a-b"`（无 covers 文本不变）；`renderDigestMessage`：`source.covers` 同步一份。 |
| `algorithms/compression-failure-first.mjs` | 返回 `covers` = 输入事件 seq 的 min..max（空输入不给）；failure 项带 `ref:{edgeId}`。 |
| `algorithms/compression-user-constraint-first.mjs` | 返回 `covers`（同口径）。 |
| `plugin/surface-range.mjs` | 选完 H/T 后：`while (s<=e && isDigestMessage(entries[s].message)) s+=1; if (s>e) return {ok:false,reason:"nothing-to-compress"}` → **旧 digest 不纳入中段**，留在原位；头部/尾部/工具配对规则不变。 |
| `plugin/auto-hook.mjs` | run 后：`covers = digest.covers ?? {plan.startSeq, plan.endSeq}`；covers 必须 === plan 边界且覆盖所有 shadowedSeqs，否则记 `covers-mismatch`（no-benefit）不改 surface；`validateDigest(digestWithCovers)`/`verifyDigest`；渲染/净省用 digestWithCovers；`lastOutcome.covers` 记账。 |
| `test/auto-hook.test.mjs` | 增长闸用例按增量语义改断言（第二次 replace `startSeq 3..endSeq 9`、covers 3-9、`sourceEventSeqs` 不含 seq7 旧 digest、surface = sys+旧 digest+新 digest+4 尾，共 7）；增长闸钩子用例改同一批新内容并校验第二次真压；**新增**「旧提供方无 covers → 宿主补上；covers 不符 → 不压、covers-mismatch」。 |
| `test/surface-range.test.mjs` | **新增**：digest 当已折叠边界（不在中段/shadowedSeqs、归受保护前缀）；只剩 digest → nothing-to-compress。 |
| `test/algorithms.test.mjs` | **新增** 2 条：FFE/UCF 的 covers、failure ref.edgeId（user 无 ref）、空输入无 covers；validateDigest 的 covers/ref 坏形状。 |
| `test/contract.test.mjs` | **新增**：内置 covers 在 sample 内通过；covers 超范围 → conformance/covers-out-of-range；item 出界 → digest/coverage。 |
| `test/auto-apply.test.mjs` | **新增**：有 covers 时头里 `covers="14-104"`、source.covers 同步；无 covers 文本不变。 |
| `docs/contract.md` / `README.md` / `docs/design/05` / `docs/design/06` | v1.6 描述（14 形状 / 9 枚举 / 62 码）；05 §2 增量段、§3 covers 头、§5 时序改正（先 plan 再 digest）、§7 追加 v1.6-a；06 标注落地进度。 |

## Evidence

```
npm test      tests 132 · pass 132 · fail 0    （126 → 132：+6）
npm run gate  PASS · unsettled=9 (max 9) · todo=3 · 50 可达 · closed-set 无漂移
npm run contract → contract v1.6 · errorCodes 62
```

## 语义要点（给后面的人）

- `covers` 是**可选**字段 → 1.6 只加不改；旧 digest 无 covers 文本不变、hash 不变（实机旧 digest `b5419ffcb6ceb5bc` 不会因升级变掉）。
- 增量 fold 靠消息的 `source.kind === 'compress-memory-container' && form==='digest'` 识别（`isDigestMessage`）→ **只有本容器产出的 digest 会被当已折叠边界**。
- 一次压缩的 covers 必须等于这次 replace 的 `[plan.startSeq, plan.endSeq]`；算法自己算（min..max of scoped event seqs）或宿主兜底补。不符 → 不压（`covers-mismatch`）。
- 若中段只剩「旧 digest + 尾部」→ `nothing-to-compress`（没有新的可压内容）；这是增量语义的正确结果（以前会重摘旧 digest）。
- **仍未做**（06 的其余项）：P0-② role 扩枚举 + guarantees/retention + checkRetentionConformance；P0-③ `mode:"generative"`；P1-④ ledger 端口（v1.7）；P2-⑥ 职责边界/⑦ memory.extract。
- **未再实机跑**（沙盒当时是停的；本次为纯离线 + 单测验证）。上次实机结果见 `sandbox-live-verify.md`。
