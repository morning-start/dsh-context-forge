# 夹具出处与抽取规则

所有夹具来自本机 `~/.dsh/chess-context/sessions/` 的真实棋谱（2026-12-20，535 局）。
**抽取只做截取，不改任何值**：被选中的边与节点对象是逐字复制的原值。

## 1. 三张真实夹具

| 目录 | 来源 | 保留的边 | 为什么选它 | 大小 |
|---|---|---|---|---|
| `sessions/session-95bf65d4-32fe-4d88-8c43-7d39d6b37bf4/` | 真实会话（全图 409,766 B） | `e39`、`e48` | 全库 3 条 `residue` 里有 2 条在这里；两条都是 `unverified` + `to:null` + `verify.kind:"no-exit"` | 2,020 B |
| `sessions/session-6d901376-63dc-408a-8577-191e8f44707f/` | 真实会话（全图 5,180,553 B，全库最大） | `e2253`（candidate）、`e2280`（residue） | 同时覆盖 candidate 与 residue；也是"大图"的代表 | 1,912 B |
| `sessions/session-cfaf2ba1-034c-44e0-9e14-5e723c6c13cd/` | 真实会话，**整图逐字复制** | 全部 6 条 | 小、含 2 条已结算 `failure`（`to != null`），是"正常局"的基线 | 6,396 B |

截取时保留的顶层字段：`version`、`sessionId`、`cwd`、`createdAt`、`updatedAt`、`nextNode`、`nextEdge`、`foldCount`、`nodes`、`edges`。
**丢弃**的顶层字段（`order`、`stateIndex`、`rootUserNodeIds`、`checkpointSeq`、`foldMarks`、`pivots` 等）全是派生于全图的索引/记账字段，
对"边与节点的形状校验"没有贡献，保留反而会与截取后的 `nodes/edges` 自相矛盾。这是**唯一**的编辑行为。

## 2. 反例

`bad/invalid-graph.json` —— **手写**，不是真实数据。三处独立错误，用来证明校验器不是"能跑就算过"：

1. `version: 99` → `graph/version`
2. `nodes.n1.kind: "system"` → `node/kind`（封闭集只有 `user|agent`）
3. `edges.e1.result: "ok"` 且缺 `ts` → `edge/result` + `edge/id`

## 3. 抽取命令

抽取是一次性脚本（未入库），等价逻辑：读全图 → 按边 id 取子集 → 收集两端节点 → 原样写出。
重做时用同一规则，并在本文件更新"来源/大小"两列。

## 4. 什么时候该换夹具

- compact 侧改了边的字段名或 `result` 枚举（本契约的 `closed-set` 会红，先红再换夹具）；
- 真实库里 `residue` 归零（那时需要一张"零悬空"的夹具来证明门禁不会因空集误报）。

> 注意：夹具是**样本**，不是基线。全量四数以 `npm run gate` 的实时扫描为准（当前：535 局 / residue 3 / candidate 6）。
## 5. 日志夹具（2026-12-22 增补）

`sessions/session-cfaf2ba1-…/session.v4.jsonl.zstd` —— **合成**，不是真实日志：
由该夹具图的节点文本投影成一条 `user/message` 事件（`seq` 取节点 `seq` = 2995，`data.content[0].text` = 节点 `text` 逐字），
单帧 zstd。用途只有一个：让日志级回指判据在夹具上可跑。
另外两个夹具会话**没有**日志夹具——真实世界里那两局也没有会话日志（491 份日志 ∩ 542 张图 = 230 局），
它们正好用来测 `claim/log-missing`。
