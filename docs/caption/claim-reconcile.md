# Caption: claim 侧对账（第二轮）

- Task: 在不越出本仓写面的前提下，把对账从"图侧"推进到"claim 侧"：
  claim 信封（jsonl）、episode→会话解析、`(episode, seq, quote)` 逐字回指、重复三元组检测；
  并让接线闸门的棘轮真正降一格（`maxTodo 4 → 3`）。
- Criteria:
  - C1 `npm run reconcile:claims -- --claims contract/fixtures/claims/valid.jsonl` exit 0，
    输出 `claims / ok / unresolved-episode / seq / quote / duplicate` 六数。
  - C2 坏样本 `bad.jsonl` exit 1，且四类缺陷各被点名：未知 episode、seq 不在图内、quote 不逐字、重复三元组。
  - C3 `npm test` 全绿（新增 claims 组，旧三组不回归）。
  - C4 `npm run gate` 仍 PASS，且 `maxTodo` 从 4 降到 3（删掉 `claim-side-reconcile` 这条欠账），棘轮只降不升。
  - C5 台账闭合：plan 无 open；本轮没做的事（日志级 quote 校验、真实 store 适配）写明。
- Gate: `npm test && npm run gate && npm run reconcile && npm run reconcile:claims -- --claims contract/fixtures/claims/valid.jsonl`
- Flow: changing code
- Approved: 「继续」（2026-12-20 22:2x）。仍只写本仓：两个插件的仓不在写面内。

## 方案

**做什么**：给 claim 侧做一套"结构 + 回指"检查，数据入口是本仓定义的 `claims.jsonl` 信封
（字段来自长记忆仓 `docs/数据契约.md` 的 claim 形状，不是发明），先跑通"一条 claim 能不能被图证伪"。
四类判据都可机械复算：

1. **结构**：`validateClaim`（已存在，复用）。
2. **episode 解析**：`ep-<sid8>` 规则取自 `longmemory:src/rooms/cli.mjs:174-177`（去 `session-` 前缀取前 8 位），
   按前缀在 `sessions/` 里找唯一目录；0 个 = 未知，多个 = 歧义。
3. **seq 与 quote**：`seq` 必须落在该图节点的 `seq` 集合里；`quote` 必须是该图内某段文本的**逐字子串**
   （节点 `text`、边 `action`/`errorSnippet`/`verify.summary`）。
4. **重复**：同一 `(episode, seq, quote)` 出现两次 = 同一事实重复入馆，正是 P2 里"同一事实不下两遍"的机械判据。

**为什么只做到图内回指**：真正的 quote 来自会话消息，要读 zstd 日志与事件 schema；
本轮不做（写进 Close 的未验证），但**图内已有的文本**足以证明"回指不是空话"——引一段图里根本不存在的文字必须红。

**不做什么**：不读长记忆仓的真实 store（本机没有库，形态未观察过，照着文档造适配器就是编）；
不改两个插件；不把 `claims.jsonl` 说成它们的原生格式（它是导出信封，适配是 B3 的事）。

## Plan

- [x] 1. 侦察：episode 映射规则、图内可回指文本、棘轮现状 | check: 命令输出（见条目 1） | deps: 0
- [x] 2. `contract/claims.mjs`：解析 + 四类判据，纯函数、不抛异常 | check: `node --test test/claims.test.mjs` | deps: 1
- [x] 3. `scripts/claim-reconcile.mjs` + `npm run reconcile:claims` | check: CLI 在 valid 上 exit 0、在 bad 上 exit 1 | deps: 2
- [x] 4. 夹具 `valid.jsonl` / `bad.jsonl`（真实文本 + 四类缺陷） | check: 同上两条命令 | deps: 3
- [x] 5. 棘轮降格：删 `claim-side-reconcile` 欠账，`maxTodo 4→3` | check: `npm run gate` PASS 且打印 maxTodo=3 | deps: 4
- [x] 6. 测试 `test/claims.test.mjs`；`npm test` 全绿 | check: `npm test` | deps: 3,4
- [x] 7. 真入口 + 闭合 | check: 条目 7 | deps: 5,6

## Entries

## 1. 侦察

- Saw: `longmemory:src/rooms/cli.mjs:174-177` 的 `episodeIdOf` = 去掉 `session-` 前缀后取前 8 位再加 `ep-`；
  `scopeKeyOf` = `w:` + 盘符小写 + 正斜杠（`cli.mjs:179-183`）。
  图内可用于回指的文本有三处：节点 `text`、边 `action`、边 `errorSnippet` / `verify.summary`（真实夹具里都有值）。
  棘轮现状：`maxTodo=4`，其中一条正是 `claim-side-reconcile`（本轮要做掉的）。
- Decided: 只做图内回指，不碰 zstd 日志；`claims.jsonl` 是**导出信封**，不是长记忆仓的原生格式。
- Did: 只读检查（fixture graph + 源码）。
- Evidence: fx1 节点 seq = `[250, 301]`，e39 的 `verify.summary` = `"1103 chars, no exit code"`；
  fx3 节点 seq = `[2995, 3001, 3011, 3018, 3023, 3028, 3033]`，n1 `text` = `"这是需要的字段，你看一下。…"`。
- Outcome: done
## 3. claim 对账 CLI

- Saw: 第一版 `--root` 被当成 DSH_HOME 再拼 `chess-context`，于是 `--root contract/fixtures` 去找 `contract/fixtures/chess-context`，
  两条合法 claim 全被判 `episode-unresolved`。第二版又把 `report.ok`（通过条数）当布尔用，
  坏样本打出 `result: PASS` 却 `exit 1`——两个 `ok` 撞名。
- Decided: `--root` 的语义定死为"棋谱根（含 `sessions/`）"，缺省才是 `DSH_HOME/chess-context`；
  report 的 `ok` 是条数，CLI 的布尔改名 `passed`，退出码只看 `passed`。
- Did: `scripts/claim-reconcile.mjs`（导出 `claimReconcile` / `renderClaimReport`）、`npm run reconcile:claims`。
- Evidence: `--claims …/valid.jsonl --root contract/fixtures` → `claims=2 · ok=2`，`result: PASS`，exit 0。
- Outcome: done

## 4. claim 夹具（真实文本 + 四类缺陷）

- Saw: 夹具的 quote 必须是图里**真实存在**的文本，否则"回指"这条判据自己就是假的。
- Decided: 合法两条各取自一张真实夹具图：`ep-95bf65d4` 的边 `e39.verify.summary`（`1103 chars, no exit code`）、
  `ep-cfaf2ba1` 的节点 `n1.text`（`这是需要的字段，你看一下。`）。坏样本一行一个缺陷，另加一行合法做对照。
- Did: `contract/fixtures/claims/valid.jsonl`（2 条）/ `bad.jsonl`（6 条：1 合法 + 4 类缺陷 + 1 越界 kind）。
- Evidence: `bad.jsonl` → `claims=6 · ok=1`，`schema=1 episode-unresolved=1 seq-unresolved=1 quote-unresolved=1 duplicate=1`，
  `result: FAIL`，exit 1；明细点名 `L2 …没有以 deadbeef 开头的会话目录`、`L3 seq 999999 不在…`、
  `L4 引文在图里找不到逐字匹配`、`L5 同一 (episode, seq, quote) 已出现在第 1 行`、`L6 claim/kind … got "memory"`。
- Outcome: done

## 5. 棘轮降一格

- Saw: `contract/wiring.json` 的 `maxTodo=4`，其中 `claim-side-reconcile` 正是本轮做掉的那条。
  如果只删欠账不降预算，棘轮就成了报表——它必须**跟着清理下降**。
- Decided: 删 `claim-side-reconcile`，`maxTodo 4 → 3`；另外三条（roots / settle / budget）保留，因为本轮确实没做。
- Did: 改 `contract/wiring.json`。
- Evidence: `npm run gate` → `✓ 棘轮 maxTodo=3 — todo=3 条（只许降）`、`result: PASS · unsettled=9 (max 9) · todo=3`，exit 0；
  同时 D 段 `13 个可达`（新脚本与 claims.mjs 都被 `package.json` 与 import 链接上，没有"写了没接线"）。
- Outcome: done

## 6. 用例（覆盖 claims.mjs 与两条 CLI）

- Saw: 条目 2 与条目 6 的判据是同一份用例（都是 `node --test test/claims.test.mjs`），所以一起做、一起证明。
- Decided: 用例只跑夹具，不碰真实库；每条用例都对应一个**会红的判据**，
  其中"改一个字符就红"这条是回指判据的自我证明（`no exit codes` vs 真实 `no exit code`）。
- Did: `test/claims.test.mjs`（8 条：合法全过、四类缺陷、重复指向首次行号、改一字即红、坏 JSON 不污染好行、空文件、根不存在不抛、CLI 退出码）。
- Evidence: `npm test` → `tests 39 · pass 39 · fail 0`（新增 8 条，旧 31 条不回归）。
- Outcome: done

## 7. 真入口与闭合

- Saw: 前六条都是单命令或单测；按规矩走一次"人怎么用"。
- Decided: 四条命令按 README 顺序串跑；`reconcile:claims` 必须带 `--claims` 与 `--root`，因为信封文件今天只能由人给。
- Did: `npm test` → `npm run gate` → `npm run reconcile` → `npm run reconcile:claims -- --claims contract/fixtures/claims/valid.jsonl --root contract/fixtures`。
- Evidence:
  - `test=0 · tests 39 · pass 39 · fail 0`
  - `gate=0 · result: PASS · unsettled=9 (max 9) · todo=3`
  - `reconcile=0 · 判定 MATCH · claims null（记忆侧不存在）`
  - `claims=0 · claims=2 · ok=2 · result: PASS`
- Outcome: done

## Close

**Gate**（四条命令，2026-12-20 22:3x，本机）：

```
test=0 · tests 39 · pass 39 · fail 0
gate=0 · result: PASS · unsettled=9 (max 9) · todo=3
reconcile=0 · 判定 MATCH · claims null
reconcile:claims=0 · claims=2 · ok=2 · result: PASS
```

**Criteria**

| # | 判据 | 结果 | 证据 |
|---|---|---|---|
| C1 | valid 上 exit 0，输出六数 | ✅ | `claims=2 · ok=2`，`schema/episode/seq/quote/duplicate/json` 六数全 0 |
| C2 | bad 上 exit 1，四类缺陷各被点名 | ✅ | `ok=1`，`episode-unresolved=1 seq-unresolved=1 quote-unresolved=1 duplicate=1 schema=1`，`result: FAIL` |
| C3 | `npm test` 全绿（新增 claims 组） | ✅ | `tests 39 · pass 39 · fail 0`（31 → 39） |
| C4 | gate 仍 PASS 且 `maxTodo 4 → 3` | ✅ | `✓ 棘轮 maxTodo=3`、`todo=3`、`result: PASS` |
| C5 | 台账闭合、没做的事写明 | ✅ | plan 7/7；下面两条未验证 |

**死路**

1. **`--root` 语义**：第一版把 `--root` 当 DSH_HOME 再拼 `chess-context`，夹具根因此永远扫不到；
   定死为"棋谱根本身（含 `sessions/`）"。
2. **`ok` 撞名**：`report.ok` 是通过条数，被当成布尔用，坏样本输出 `result: PASS` 却 `exit 1`；
   布尔改名 `passed`，退出码只看 `passed`。**同一晚第二次栽在"两个名字一个含义"上**（上一轮是"两个根"）。

**未验证（不写成结论）**

- `quote` 只与**图内文本**比对（节点 text、边 action/errorSnippet/verify.summary）；会话消息正文在 zstd 日志里，本仓不读。
  所以"这句话真的被说过"仍未证明。
- **`support.seq` 的语义是假设**：本模块假设它等于节点的 `seq`（真实夹具里节点 seq 是事件 seq）。
  长记忆仓的 claim 一旦落地，必须拿真 claim 校一次；不成立就改判据，不是改数据。
- 长记忆仓的**真实 store 格式没适配**：`claims.jsonl` 是本仓导出信封，适配是 B3 的事。
- 本机仍无记忆库、无 claim，所以这条链路**从未与真实 claim 跑过**。

**Plan 怎么结束的**：7 条全 `[x]`，无 `[~]`。棘轮从 4 降到 3，是这个增量唯一可被复算的"进展"。

**下一轮入口**：跨两仓的 B3——把长记忆仓的 claim 导出成 `claims.jsonl` 并跑
`npm run reconcile:claims -- --claims <导出> --root <棋谱根>`；它现在是这条链路的验收面，
那条命令红就等于 B3 没做完。
