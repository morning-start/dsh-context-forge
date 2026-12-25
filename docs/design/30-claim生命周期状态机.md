# 30 · claim 生命周期状态机：supersede / invalidate / adjudication

> 2026-12-25。用户要求把记忆侧的状态机做出来，不再只留在“属于记忆 provider”的说明里。

## 1 · 边界

- **SDK 只给纯机制**：`contract/claim-lifecycle.mjs` 定义迁移表、幂等与非法迁移规则，返回新 claim 副本与
  adjudication 记录；不读库、不写文件、不 import 宿主。
- **存储与触发由 provider/宿主决定**：本包宿主层 `plugin/memory-lifecycle.mjs` 负责作用域校验、写锁、
  `putMany`、manifest、verify；不物理删除 claim。
- **状态仍是既有封闭集**：`observed / candidate / semantic / disputed / invalidated / stale`。
  supersede 的旧 claim 落到 `invalidated`（契约没有 `superseded` 这个 state），替代关系写
  `_store.supersededBy` / `_store.supersededAt` / `_store.lifecycle`。
- **记录算法溯源**：提取写入时补 `_store.recordedBy = { algorithm, version?, at }`（首次记录的
  算法为准，不覆盖已有值）；它是簿记字段，不参与内容等价，不改变 claim 的 kind/state 契约。
  记忆列表、`memory_search`、记忆 CLI 与召回注入都会显示该字段；旧 claim 没有时明确显示未标注。

## 2 · 迁移表

| from | 允许到 |
|---|---|
| observed | candidate / semantic / disputed / invalidated / stale |
| candidate | observed / semantic / disputed / invalidated / stale |
| semantic | disputed / invalidated / stale |
| disputed | observed / semantic / invalidated / stale |
| invalidated | observed（裁决恢复） |
| stale | observed / invalidated |

同状态迁移按幂等处理；非法迁移返回 `claim/invalid-transition`。

## 3 · 三个动作

- `supersedeClaim(claim, { by, at, reason })`：旧 claim → `invalidated`，记 `_store.supersededBy`；
  同 `by` 幂等，已有其他替代者返回 `claim/already-superseded`；不能替代自己。
- `invalidateClaim(claim, { at, reason })`：无替代者的失效；已是 invalidated 时幂等。
- `adjudicateClaims({ claims, winnerId, loserIds?, winnerState?, loserState?, adjudicationId, at, reason })`：
  winner（默认 observed；若原本是 semantic 则保持 semantic）与 loser（默认 invalidated）批量迁移，返回 adjudication 记录
  （`id/action/at/scopeKey/claimIds/winnerId/winnerState/loserIds/loserState/reason/createdAt`）。

## 4 · 宿主入口

- `memory_supersede`（`id` + `by`）
- `memory_invalidate`（`id`）
- `memory_adjudicate`（`claimIds` + `winnerId`，可选 `loserIds/winnerState/loserState/reason`）
- CLI：`npm run memory -- supersede|invalidate|adjudicate ...`
- 写库都在 `withStoreLock` 里完成；adjudication 落到 `<store>/adjudications/<id>.json`；写后 `verify` 失败返回错误。

## 5 · 验收

- `test/claim-lifecycle.test.mjs`：迁移表、幂等、非法迁移、supersede、invalidate、adjudicate、
  可见 scope、落盘后 claim/adjudication 读取与 verify。
