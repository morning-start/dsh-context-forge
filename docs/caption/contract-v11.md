# Caption: 引文保真修复 + 契约 v1.1（第五轮）

- Task: ① 把上一轮的两条真实缺陷在长记忆仓修掉（`extractSignals` 的引文不是事件原文子串），
  用同一临时库重建证明 8/8；② 按真实 claim 记录把契约从"四字段信封"扩成 v1.1：
  收进 `text/state/preconditions/validity` 与出处坐标 `edgeId/nodeId`，并加 claim ↔ 图 的交叉核对。
- Criteria:
  - C1 长记忆仓：`extractSignals` 的失败引文是事件原文的逐字子串（本局 6/6），新增回归用例 4 条全绿，有提交。
  - C2 用修过的长记忆仓重建临时库 → 导出 → `reconcile:claims` = **8/8 PASS**（上一轮 6/8）。
  - C3 契约 v1.1：`validateClaim` 接受真实可选字段、越界即红；封闭集新增 3 个枚举、6 个错误码并重新生成。
  - C4 出处坐标交叉核对：`support.edgeId/nodeId` 必须在真实棋谱里存在；真实 8 条 `edge-unresolved=0 node-unresolved=0`。
  - C5 本仓 `npm test` 全绿、`npm run gate` PASS；长记忆仓相关用例除**改动前就红**的 1 条外全绿。
- Gate: `npm test && npm run gate && npm run reconcile:claims -- --claims <修后导出>`
- Flow: changing code
- Approved: 「继续完善 这个契约」。写面：本仓 + 长记忆仓的本地克隆
  `E:/Workplace/providers-aaaa/dsh-GOkifu-longmemory`（从对端 `MYCF711/dsh-GOkifu-longmemory` 的 e5c5a4b 复制而来；未提交到远端）。

## 方案

**A. 长记忆仓的修复（`src/rooms/extract.mjs`）**——两个病灶，两个最小改动：

1. `extractSignals` 里 `const quote = (t) => clip(t, maxQuote)` → `clipQuote(t, maxQuote)`。
   `clip` 截断补 `…`（展示文本），`clipQuote` 不补（T67 同口径）。真实样本 e18 的 200 字引文去掉 `…` 后即原文子串。
2. 当事件可用、边引文不是该事件原文的子串时（上游 `errorSnippet` 清洗过，如丢了 `[stderr]`）：
   **只在原文里认得出错误行时**回退到那一行（必是原文子串）；认不出就保持原样。
   不做"整段原文顶替"——会把错误行变成消息开头，且已实测弄坏 `eval` 的 repeat 判定与 `m5` 统计。
   事件为空（离线考古）保持原样。

**B. 契约 v1.1（本仓）**——全部 additive：

| 位置 | 加什么 | 来源 |
|---|---|---|
| `names.mjs` | `CLAIM_STATES`（6 个）、`VALIDITY_TYPES`（4 个）、`PRECONDITION_CHECKS`（3 个） | 对端 `docs/数据契约.md:131`、`claim.mjs:35`、`claim.mjs` 的 `check:'…'` 字面量 |
| `names.mjs` | 错误码 6 个：`claim/text`、`claim/state`、`claim/validity`、`claim/preconditions`、`claim/edge-unresolved`、`claim/node-unresolved` | 每个都有能红的用例 |
| `validate.mjs` | `validateClaim` 收 `text`（非空串）、`state`（枚举）、`preconditions[{check,value,why}]`、`validity{type,value}`；`support[]` 收 `edgeId/nodeId/occurredAt/threadId` 可选字段 | 真实 8 条 claim 的记录形状 |
| `schema.json` | 上述字段（枚举仍 `$ref` closed-set，不复制） | — |
| `claims.mjs` | 新判据：`support.edgeId` 必须在该局图的边里、`nodeId` 必须在节点里（claim ↔ 图 交叉核对） | 真实 antipattern claim 的 support 带二者 |
| `claims-from-store.mjs` | 信封带全上述字段（去掉 `_store/counters` 等簿记） | — |

**不做什么**：不改长记忆仓的 claim/提取流程以外的任何东西；不强制新字段必填（真实 preference 的 `level` 为空串、`validity.type` 全是 `none`）；
不把 `counters` 这类簿记收进信封；不推远端。

## Plan

- [x] 1. 长记忆仓：`quote = clipQuote` + 原文错误行回退（窄口径）+ 回归用例 4 条 | check: 本局 6/6、用例 4/4、commit | deps: 0
- [x] 2. 重建临时库 → 导出 → 复核 = 8/8 PASS | check: 条目 2 | deps: 1
- [x] 3. `names.mjs` / `validate.mjs` / `schema.json` 扩 v1.1，重新生成 closed-set | check: `node --test test/validate.test.mjs` | deps: 2
- [x] 4. `claims.mjs` 出处坐标核对 + `claims-from-store` 导出可选字段 | check: `node --test test/claims.test.mjs` | deps: 3
- [x] 5. 夹具与用例：valid 带全字段、bad 11 条覆盖 10 个错误码 | check: `npm test` | deps: 4
- [x] 6. 真链路：修后库导出 8 条 → 复核 8/8、`npm run gate` PASS；README + 台账闭合 | check: 条目 6 | deps: 5

## Entries

## 1. 长记忆仓的修复

- Saw: 复现脚本在真实一局（`ep-02cd0466`）上得到 `failures=6 · bad=2`：
  e18（seq 104）引文 200 字以 `…` 结尾；e12（seq 67）引文缺 `[stderr]` 标记。
- Decided: 见方案 A。第一版回退写成"整段原文顶替"→ `eval` 的 `yaml 坑 ⇒ repeat` 与 `m5` 的 1σ 断言变红
  （夹具的原文是 `"ok"`、不含错误词，被顶替后签名变了）→ 收窄为"只认错误行"；第二次仍红是因为 raw 文本
  在建 map 时被折叠成单行 → 改为保留换行（819 compare 时再归一化）。修完 3 份用例恢复基线。
- Did: 改 `src/rooms/extract.mjs`；新增 `test/t67b-extract-quote-verbatim.test.mjs`（4 条：截断无省略号、
  丢 `[stderr]` 回退、认不出错误行保持边引文、离线不炸）。提交 `d78cdcc`（本地克隆 `main`）。
- Evidence: 复现 `failures=6 · bad=0`；`node --test test/t67b-…` → `tests 4 · pass 4 · fail 0`；
  相关 7 个文件 `tests 107 · pass 103 · fail 1`，唯一红的是 `contract-snapshot` —— 它在**改动前**（stash 后）就红。
- Outcome: done

## 2. 修后闭环：8/8

- Saw: 上一轮用未修改的库导出 8 条 → `ok=6 · quote-unresolved=2`。
- Decided: 用修过的代码重跑 `scripts/archive.mjs` 到新临时库 `$TEMP/lm-store-fixed`（不碰用户库），再走同一条导出/复核命令。
- Evidence: archive → `权威：claim 8 · verify OK`；`claims:from-store` → `claims=8 broken=0`；
  `reconcile:claims` → `claims=8 · ok=8`，六数全 0，`result: PASS`，exit 0。**6/8 → 8/8。**
- Outcome: done

## 3. 契约 v1.1：封闭集与校验器

- Saw: 真实 claim 记录除四字段外还有 `text/state/preconditions/validity` 与 `support[].edgeId/nodeId/occurredAt/threadId`；
  `state` 在真实样本里只有 `observed`，其余取值写在对端数据契约里（`docs/数据契约.md:131`）。
- Decided: 可选字段不设必填（真实 `level` 为空串、`validity.type` 全为 `none`）；枚举只收对端契约/源码里写明的取值，
  不发明；`schema.json` 继续 `$ref` 不复制枚举。
- Did: `names.mjs` 加 3 枚举 + 6 码；`validate.mjs` 扩 `validateClaim`；`schema.json` 补属性；`npm run names:write`。
- Evidence: `node --test test/validate.test.mjs` → 15 条全过（含新增的"可选字段合形即过、越界即红"）；
  `npm run names -- --check` → `closed-set: ok`。
- Outcome: done

## 4. 出处坐标核对 + 导出

- Saw: 真实 antipattern claim 的 `support` 带 `edgeId/nodeId`（preference 为空）；这是 claim 与棋谱之间现成的交叉点。
- Decided: 给了 `edgeId`/`nodeId` 就必须在该局图里存在；不给不报错。导出器带全可选字段。
- Did: `contract/claims.mjs` 加 `edge-unresolved/node-unresolved` 两个计数与失败；`scripts/claims-from-store.mjs` 导出 optional 字段。
- Evidence: 真实 8 条导出 → `edge-unresolved=0 node-unresolved=0`，`ok=8`（说明 4 条 antipattern 的出处边/节点在今天的真实图里都还在）。
- Outcome: done

## 5. 夹具与用例

- Saw: 旧 bad 只有 7 行；新码需要各自的样本，否则"能红"只是声明。
- Decided: valid 2 条带全字段（含 `edgeId`）；bad 11 行 = 1 合法 + 10 个错误码各一条（含 duplicate 的两条连坐）。
- Did: 重写 `valid.jsonl` / `bad.jsonl`；更新 `test/claims.test.mjs`（claims=11、新码名单）；`test/validate.test.mjs` 加一条。
- Evidence: `npm test` → `tests 49 · pass 49 · fail 0`；CLI bad → `schema=3 episode-unresolved=1 log-missing=1 seq-unresolved=1
  quote-unresolved=1 edge-unresolved=1 node-unresolved=1 duplicate=3 json=0`。
- Outcome: done

## 6. 真链路 + 收口

- Evidence:
  - `npm test` → exit 0，`tests 49 · pass 49 · fail 0`
  - `npm run gate` → exit 0，`PASS · unsettled=9 (max 9) · todo=3`
  - `claims:from-store --store $TEMP/lm-store-fixed` → `claims=8 broken=0 kinds={preference:4,antipattern:4}`
  - `reconcile:claims --claims tmp/real-claims-fixed.jsonl` → `claims=8 · ok=8 · result: PASS`（exit 0）
- Outcome: done

## Close

**Gate**（2026-12-22 晚，本机）：

```
npm test                                    exit 0 · tests 49 · pass 49 · fail 0
npm run gate                                exit 0 · PASS · unsettled=9 (max 9) · todo=3
npm run reconcile:claims -- <修后导出>       exit 0 · claims=8 · ok=8 · result: PASS
（参照：长记忆仓相关 7 个用例文件 → tests 107 · pass 103 · fail 1，红的是改动前就红的 contract-snapshot）
```

**Criteria**

| # | 判据 | 结果 | 证据 |
|---|---|---|---|
| C1 | 长记忆仓失败引文全为事件原文子串；回归用例 4 条；有提交 | ✅ | 本局 `failures=6 · bad=0`；`t67b` 4/4；commit `d78cdcc` |
| C2 | 修后重建临时库 → 导出 → 复核 8/8 | ✅ | `ok=8`，六数全 0，exit 0（上一轮 6/8） |
| C3 | 契约 v1.1 可选字段 + 枚举 + 新码，越界即红 | ✅ | `validate.test` 15/15；bad 覆盖 10 个错误码；closed-set 重新生成无漂移 |
| C4 | 出处坐标交叉核对在真实 8 条上 0 失败 | ✅ | `edge-unresolved=0 node-unresolved=0` |
| C5 | 本仓测试/闸门绿；长记忆仓只见既有失败 | ✅ | `pass 49`；gate PASS；stash 基线同样 1 红 |

**死路（都记了）**

1. 回退写成"整段原文顶替" → `eval` 的 repeat 与 `m5` 的 1σ 变红（夹具原文是 `"ok"`）；收窄为"只认错误行"。
2. 收窄后仍红 → `rawTextBySeq` 存的是折叠成单行的文本（`pickRawErrorLine` 挑出整段）；改为保留换行、比较时再归一化。
3. 长记忆仓全量 `npm test`（1436 条）跑过一次中途被工具超时打断；改后未重跑全量——**未验证**。

**未验证（不写成结论）**

- 长记忆仓**全量套件**在最终版本上没有跑完（只在 3 份相关文件上对比了基线与改后）；已知基线有 1 条既有失败 `contract-snapshot`。
- 临时库只建了 1 局（8 条 claim）；全库 230 局可入档未跑；修复对其它局引文分布的影响未量。
- `state` 等三个新枚举来自对端契约文本/源码，**真实样本只验到 `observed`/`none`/`scope` 三个取值**。
- `edgeId/nodeId` 只在 1 局 8 条上核对过；跨局重放/图更新后的删除（edge 被折掉）会不会造成误报，未测。

**Plan 怎么结束的**：6 条全 `[x]`，无 `[~]`。上一轮那条红（6/8）已回头修到 8/8，并把红线（逐字子串）写成了长记忆仓的回归用例；
契约从四字段扩到 v1.1，新增 3 枚举 / 6 码 / 2 个交叉核对，全部有样本与用例。

**下一轮入口**：设计里仍未做的三批——B2 `roots.json` 握手（跨 compact/longmemory）、B4 中断结算、B5 共存预算（按证据应最先）；
以及把长记忆仓的全量套件在最终版本上跑完（上次被打断）。
