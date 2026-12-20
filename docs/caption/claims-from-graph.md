# Caption: 从棋谱产出 claim 信封（第三轮）

- Task: 在本仓内把"图 → `claims.jsonl`"这一步做出来，让 claim 侧对账有**真实生产者**：
  每条 claim 从真实棋谱的悬空边生成，`quote` 逐字取自图内文本，`seq` 取自该边的源节点，
  再交给上一轮的 `reconcile:claims` 复核。跨仓的 B3 只需要"消费这个信封"。
- Criteria:
  - C1 真实根上生成 `claims.jsonl`：9 条悬空边 → 9 条候选（或去重后如实报数），exit 0。
  - C2 生成的每一行都过 `validateClaim` 与四类回指判据：`reconcile:claims --root <真实根>` exit 0。
  - C3 `npm test` 全绿（新增候选生成组，旧 39 条不回归）。
  - C4 `npm run gate` 仍 PASS（棘轮不变：`maxTodo=3`、`maxUnsettled=9`），新脚本被 D 段判为可达。
  - C5 台账闭合；`scopeKey` 的缺口写明（图里的 `cwd` 不是工作区）。
- Gate: `npm test && npm run gate && npm run reconcile && npm run reconcile:claims -- --claims <生成的 jsonl> --root <真实根>`
- Flow: changing code
- Approved: 「继续完成」。写面仍只到本仓——B2/B3/B4/B5 不在本轮，本轮把它们的验收面做成可跑的。

## 方案

**做什么**：`contract/claim-candidates.mjs`（纯函数：图 + 会话 id → claim[]）与
`scripts/claims-from-graph.mjs`（遍历棋谱根，写 `claims.jsonl`）。选择规则全部机械：

| 字段 | 取值 | 为什么 |
|---|---|---|
| 选哪些边 | `classifyDangling` ∈ {`residue`,`candidate`} | 这正是"已结算但无终点 / 还没落地"的两类，是待搬运对象；`--include-settled` 才放开 |
| `episode` | `ep-<sid8>` | 与长记忆仓 `cli.mjs:174-177` 同规则 |
| `seq` | 该边 `from` 节点的 `seq`；`from=null`（根边）取 `to` 节点 | 图里唯一能和事件对上的序号 |
| `quote` | `errorSnippet` → `verify.summary` → `action`，取第一个非空，**逐字** | 三者在图里都原样存在，回指可判 |
| `kind` | `antipattern` | 失败教训的语义类别 |
| `scopeKey` | `w:<unknown>` | **图里的 `cwd` 是 profile 目录，不是工作区**（见条目 1），不敢伪造 |

**不做什么**：不读会话日志补 `quote`、不猜工作区、不写长记忆仓、不把生成物当"已入馆"。
生成物是**待入馆信封**，入馆仍是记忆侧的写面。

## Plan

- [x] 1. 侦察：9 条悬空边的可用字段（quote 来源、源节点 seq、cwd） | check: 条目 1 的命令输出 | deps: 0
- [x] 2. `contract/claim-candidates.mjs`：纯函数，跳过无 quote / 无 seq 的边并如实计数 | check: `node --test test/claim-candidates.test.mjs` | deps: 1
- [x] 3. `scripts/claims-from-graph.mjs` + `npm run claims:from-graph` | check: 生成文件行数 = 报告条数 | deps: 2
- [x] 4. 真实根上跑：9 条 → `reconcile:claims` PASS | check: 条目 4 的两条命令 | deps: 3
- [x] 5. 用例：夹具上的选择规则、跳过规则、去重规则 | check: `npm test` | deps: 2,3
- [x] 6. 真入口 + 闭合 | check: 条目 6 | deps: 4,5

## Entries

## 1. 侦察

- Saw: 全库 9 条悬空边（residue 3 + candidate 6）分布在 2 个会话；每条的 `from` 节点都有 `seq`（250/301/13157…13433），
  `action` 全非空（52–206 字符），`errorSnippet` **全为空**，`verify.summary` 只有 3 条有（11/24/24 字符）。
  **`cwd` 9 条全是 `C:\Users\Hanes\.dsh\profiles\desktop`** —— profile 目录，不是工作区。
- Decided: `quote` 走 `errorSnippet → verify.summary → action` 的降级链；`scopeKey` 一律写 `w:<unknown>`，
  绝不拿 profile 目录冒充当工作区（长记忆仓的数据契约里也记过这个坑）。
  去重放在生成侧：同一 `(episode, seq, quote)` 只出一条，并报 `droppedDuplicates`。
- Did: 只读扫描。
- Evidence: 9 条边逐条列出（含 `ep/edge/kind/fromSeq/quote 长度`），其中 `e2280` 与 `e2281` 同源节点（seq 13375）但 `action` 不同。
- Outcome: done
## 2. 候选生成（纯函数）

- Saw: 判据必须能用合成图证明，不能只靠真实数据"碰巧通过"。
- Decided: 跳过与去重都**计数**，不静默丢；`scopeKey` 固定 `w:<unknown>`（图里的 cwd 是 profile 目录）。
- Did: `contract/claim-candidates.mjs`（`candidatesFromGraph` / `toEpisode`）。
- Evidence: 用例覆盖四条分支（residue 选择、includeSettled、根边 seq 回退、跳过与去重）。
- Outcome: done

## 3. 生成器 CLI

- Saw: 需要一个"人能跑、可写文件、可机读"的入口。
- Decided: `--out` 才写文件，不给就打印到 stdout；`--json` 给机读；根不存在 exit 1，不产出空文件冒充成功。
- Did: `scripts/claims-from-graph.mjs`、`npm run claims:from-graph`。
- Evidence: 真实根 `--out tmp/claims.jsonl` → `sessions=535 candidates=9 claims=9 droppedDuplicates=0 skipped=0`，exit 0；`wc -l` = 9。
- Outcome: done

## 4. 真实根上的闭环

- Saw: 生成侧与复核侧看的是同一张图，理应全过——但"理应"不是证据。
- Decided: 直接拿真实根跑一遍，`reconcile:claims` 必须 exit 0；这是这条链路第一次在真实数据上闭环。
- Did: `node scripts/claim-reconcile.mjs --claims tmp/claims.jsonl --root ~/.dsh/chess-context`。
- Evidence: `claims=9 · ok=9`，六数（schema/episode/seq/quote/duplicate/json）全 0，`result: PASS`，exit 0；
  覆盖两个 episode（`ep-6d901376`、`ep-95bf65d4`）。
- Outcome: done

## 5. 用例

- Saw: 三条用例第一次红，全是**我的前提错**，不是代码错：
  ①夹具总候选数算成 3（漏了 fx2 的 candidate，实际 4）；②合成"根边"却给了 `to`，那已是闭合边（`classifyDangling` = none），
  默认不选；③跳过的两条顺序被我写反了。
- Decided: 修前提，不改代码——但把"闭合边的根边默认不选"写进用例注释，因为它是最容易再犯的误读。
- Did: `test/claim-candidates.test.mjs`（8 条，含端到端 CLI 生成 → 复核）。
- Evidence: `npm test` → `tests 47 · pass 47 · fail 0`（39 → 47）。
- Outcome: done

## 6. 真入口与闭合

- Saw: 生成与复核分开跑过，但"人怎么用"要把五条命令串起来，其中 `--root` 缺省走 `DSH_HOME`。
- Decided: 五条按 README 顺序跑；`reconcile:claims` 不带 `--root`，用缺省（真实根），
  这样它验的是"人默认会跑的那条命令"，而不是特调参数。
- Did: `npm test` → `npm run gate` → `npm run reconcile` → `claims:from-graph --out tmp/claims.jsonl` → `reconcile:claims --claims tmp/claims.jsonl`。
- Evidence:
  - `test=0 · tests 47 · pass 47 · fail 0`
  - `gate=0 · result: PASS · unsettled=9 (max 9) · todo=3`
  - `reconcile=0 · 判定 MATCH`
  - `generate=0 · sessions=535 candidates=9 claims=9 droppedDuplicates=0 skipped=0`
  - `claims=0 · claims=9 · ok=9 · result: PASS`
- Outcome: done

## Close

**Gate**（五条命令，2026-12-20 22:5x，本机）：

```
test=0 · tests 47 · pass 47 · fail 0
gate=0 · result: PASS · unsettled=9 (max 9) · todo=3
reconcile=0 · 判定 MATCH
generate=0 · 535 sessions → 9 candidates → 9 claims（0 跳过 / 0 去重）
claims=0 · claims=9 · ok=9 · result: PASS
```

**Criteria**

| # | 判据 | 结果 | 证据 |
|---|---|---|---|
| C1 | 真实根上 9 条悬空边 → 9 条候选，如实报数 | ✅ | `candidates=9 claims=9 droppedDuplicates=0 skipped=0`，`wc -l` = 9 |
| C2 | 每条都过四类回指判据 | ✅ | `claims=9 · ok=9`，六数全 0，`result: PASS`，覆盖 2 个 episode |
| C3 | `npm test` 全绿 | ✅ | 39 → **47**（新增 8 条） |
| C4 | gate 仍 PASS，棘轮不动 | ✅ | `unsettled=9 (max 9)`、`todo=3`；新脚本被 D 段判为可达 |
| C5 | 台账闭合，`scopeKey` 缺口写明 | ✅ | 见下"未验证"第 1 条 |

**死路（这一轮全在用例前提上）**

1. 我先把夹具候选总数算成 3（漏了 fx2 的 candidate，实际 4）。
2. 合成"根边"时给了 `to`——那已经是闭合边（`classifyDangling` = `none`），默认根本不选；根边要验 seq 回退必须 `includeSettled`。
3. 跳过的两条断言顺序写反（`e1` no-quote 在 `e2` no-seq 之前）。
   三条都是**测试的前提错**，代码没错；但第 2 条暴露了最容易被误读的语义，已写进用例注释。

**未验证（不写成结论）**

- **`scopeKey` 是 `w:<unknown>`**：图里的 `cwd` 是 profile 目录（9/9 都是 `…\profiles\desktop`），不是工作区。
  真实 scope 只有记忆侧在入馆时知道（`scopeKeyOf` 在 `longmemory:cli.mjs:179-183`）。这是本链路最大的已知缺口。
- `quote` 只证明"图里有这句"，不证明"用户当时说过这句"——消息正文在 zstd 日志里，本仓不读。
- **生成的 claim 没有入馆**：本仓只产出信封，入馆仍是记忆侧的写面（B3）。
- 9 条候选里 6 条是 `candidate`（`untested`），意义是"还没落地"，把它们当"失败教训"是语义错位；
  真正该学习的是 3 条 `residue`。要不要在信封里区分，留给 B3 决定——本轮不擅自加字段。

**Plan 怎么结束的**：6 条全 `[x]`，无 `[~]`。链路第一次在真实数据上闭环，但闭环的是"图 → 信封 → 校验"，
不是"失败被记住"——后者仍缺记忆侧。

**下一轮入口（不变，但现在有具体验收面）**：B3 在长记忆仓把 claim 导出/消费成同一信封，验收命令是

```bash
npm run claims:from-graph -- --out tmp/claims.jsonl
npm run reconcile:claims -- --claims <记忆侧导出的 jsonl>
```

两条都 PASS 才算那一步做完；`scopeKey` 必须不再是 `w:<unknown>`，否则不通过——这是我自己给自己下的判据。
