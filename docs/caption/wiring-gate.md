# Caption: 接线闸门与契约（本仓）

- Task: 在 `dsh-compress-memory-container` 内落地设计里的 B0（接线闸门）、B1（契约包）、B6 的只读对账探针；
  B2–B5 要改 `dsh-GOkifu-compact` 与 `dsh-GOkifu-longmemory` 两个仓，超出本 run 的写面，登记为 dropped。
- Criteria:
  - C1 `npm run gate` 在 535 局真实图上 exit 0，输出 residue/candidate/live-unsettled/from-broken 四数与 `maxUnsettled`；
    未登记名字或超棘轮时 exit 1（用破守卫证明，不靠断言）。
  - C2 `contract/` 有 schema + validate + 3 个真实夹具 + 1 个反例；夹具全过、反例被拒且报出字段路径。
  - C3 `npm run reconcile` 输出 roots 判定 + 四数 + 记忆侧存在性；记忆侧不存在时必须写 `absent`，不退化成 0。
  - C4 `npm test` 全绿（validate / wiring / reconcile 三组）。
  - C5 台账闭合：plan 无 open；跨仓批次记为 dropped 并写明下一 run 的入口。
- Gate: `npm test && npm run gate && npm run reconcile`
- Flow: changing code
- Approved: 「开工」指令（2026-12-20 22:1x）。**范围收窄了**：批准的批次表里 B2–B5 在本仓之外，
  本 run 只做 B0/B1/B6；范围变更记录在条目 1 与条目 10，执行完请人确认后再开第二轮。

## 方案

**做什么**：把"接线"变成可复算的东西，而不是再写一层插件。

1. `contract/` —— 一份最小契约：图/边/claim/roots/settled/budget 六种形状的字段与枚举，
   封闭集只有一个来源（`contract/names.mjs`），`closed-set.json` 由它生成，漂移即红。
2. `scripts/wiring.mjs` —— Batch 0 的闸门：遍历真实棋谱，按 `classifyDangling` 四态计数，
   比对棘轮 `contract/ratchet.json`，校验封闭集无漂移。它**只读**，不写任何插件数据。
3. `scripts/reconcile.mjs` —— Batch 6 的只读探针：解析压缩侧期望的根与记忆侧假设的根，
   给出 MATCH / MISMATCH / UNKNOWN，再给四数与记忆侧存在性。记忆侧不存在时写 `absent`，不写 0。
4. `test/` —— 三组用例，全部跑夹具或临时目录，不碰真实库。

**为什么这样做**：`03-修复方案.md` 的 B0 就是"先让数字可复算"。侦察已经证明这一步不是形式——
它把设计的前提推翻了（见条目 1）：悬空边不是 268 条，是 9 条。前提错了，后面四批的排序必须重排，
而重排只有在有闸门之后才是可复核的。

**不做什么**：不改两个插件的源码（写面越界）；不安装记忆插件（会改用户 profile）；
不发明新钩子；不把闸门做成 CI 服务；不因为"顺手"去修 compact 的 repin 逻辑。

**怎么算做完**：C1–C5 全绿；其中 C1 的红必须由一次故意的破坏证明过，而不是相信 exit 0 的意义。

## Plan

- [x] 1. 侦察与前提复核：535 局四数、版本分布、边字段、roots 现状 | check: 扫描命令输出（见条目 1）
- [x] 2. 仓骨架：`package.json`、`contract/names.mjs`、生成的 `closed-set.json` | check: `npm run names` 输出与文件逐字一致 | deps: 1
- [x] 3. `contract/schema.json` + `validate.mjs`（六种形状、错误带字段路径） | check: `node --test test/validate.test.mjs` | deps: 2
- [x] 4. 三张真实夹具 + 一个反例 + `PROVENANCE.md`（出处与抽取规则） | check: 夹具全过、反例被拒并报路径 | deps: 3
- [x] 5. `scripts/wiring.mjs`：全量扫描 + 四数 + 棘轮 + 封闭集漂移 | check: `npm run gate` exit 0，输出四数与 maxUnsettled | deps: 2,4
- [x] 6. 破守卫证明：塞未登记枚举→红；调低棘轮→红；还原→绿 | check: 三次运行的 exit code 与首行 | deps: 5
- [x] 7. `scripts/reconcile.mjs`：roots 判定 + 四数 + 记忆侧存在性 | check: `npm run reconcile` 输出含判定行与 `absent` | deps: 5
- [x] 8. 测试三组 + npm scripts 收口 | check: `npm test` 全绿 | deps: 3,5,7
- [x] 9. 真入口一步：像人一样跑 `npm run gate && npm run reconcile`，记录输出 | check: 条目 9 的证据 | deps: 8
- [x] 10. 登记 B2–B5 为 dropped（写面越界）并写下一 run 入口；台账闭合 | check: 条目 10 | deps: 9
- [-] B2 compact 侧发布 roots.json | 原因：写面越界（本 run 只写本仓）| 下一 run 入口：写面放开到 `E:/Workplace/providers-aaaa/dsh-GOkifu-compact`
- [-] B3 memory 侧消费 roots | 原因：同上 | 下一 run 入口：写面放开到 `dsh-GOkifu-longmemory`（需先 clone 成持久工作树，现在只有临时副本）
- [-] B4 turn-stopping 结算（settled 写记忆侧 sidecar） | 原因：同上 | 下一 run 入口：同 B3
- [-] B5 共存协议（顺序写死 + 总预算 1200） | 原因：跨两仓的协议批，需同版发布 | 下一 run 入口：B2/B3 绿之后单独一批

## Entries

## 1. 侦察与前提复核

- Saw: 535 个 `graph.json`，80.5 MB，79,277 节点 / 88,184 边，`version` 全部为 1，`schemaVersion` 全部缺失；
  边 `result` 枚举实际只有 `success / failure / unverified / untested`；节点 `kind` 只有 `user / agent`。
  按 `compact:src/rooms/ledger.mjs:55-70` 复算悬空四态：**residue=3、candidate=6、live-unsettled=0、from-broken=0**。
  记忆侧：`~/.dsh/memory-context` 不存在，任何 profile 都没有 `dsh-gokifu-longmemory`。
- Decided: 设计的伤害排序前提（`03` §1 的"268 条悬空"）被推翻，`03` 里写好的翻转条件生效：
  该走频率优先、S05 在前。但本 run 的写面只到本仓，S05 的修在两仓之外，所以本 run 仍做 B0/B1/B6，
  并把"前提已翻转"作为条目 10 的必需输出，交给下一轮。
- Did: 只读扫描（node 一次性脚本，不落盘）。
- Evidence: `sessions:535 parseErr:0 bytesMB:80.5 version:{1:535} schemaVersion:{undefined:535} nodes:79277 edges:88184
  kinds:{residue:3,candidate:6,"live-unsettled":0,"from-broken":0,none:88175} medianKB:52 maxKB:5059`；
  residue 具体边 = `session-95bf65d4…/e39`、`e48`、`session-6d901376…/e2280`。
- Outcome: done
## 2. 仓骨架与封闭集单一来源

- Saw: 仓里只有 `docs/design` 与 `.dsh-chat`，不是 git 仓库，没有 `package.json`。
- Decided: 不引入任何依赖（`node:fs` + `node:test` 够用）；封闭集只从 `contract/names.mjs` 出，
  `closed-set.json` 是生成物，`--check` 按结构比对而不是按字节，避免格式噪声变成假红。
- Did: `package.json`（type=module，5 个脚本）、`.gitignore`、`contract/names.mjs`、
  `scripts/gen-closed-set.mjs`；生成 `contract/closed-set.json`。
- Evidence: `npm run names:write` → `wrote contract\closed-set.json`；`npm run names -- --check` → `closed-set: ok`，exit 0。
- Outcome: done

## 3. 契约 schema 与校验器

- Saw: 六种形状里只有 `graph` 有真实数据可对照（535 局）；`claim` / `roots` / `settled` / `budget` 目前**没有一份实例存在**，
  它们的形状只能来自对端源码与设计决定。
- Decided: `schema.json` 只写结构，枚举一律 `$ref` 到 `closed-set.json`，避免第二份枚举；
  `validate.mjs` 手写但不含枚举字面量，错误一律带 `path`+`code`；测试**扫源码**取所有 `code:` 字面量，
  与封闭集比对 —— 这是"用了没登记"的机械判据。
- Did: `contract/validate.mjs`（五个校验器 + 未知 shape 兜底 + 垃圾输入不抛）、`contract/schema.json`、`test/validate.test.mjs`（14 条）。
- Evidence: 首次运行 13→14 条里有一条红：`unregistered code: contract/unknown-shape` —— 守卫当场抓到我自己漏登记，
  补进 `ERROR_CODES` 后 `npm run names:write` + `node --test test/validate.test.mjs` → `pass 14 / fail 0`。
- Outcome: done

## 4. 三张真实夹具 + 一个反例

- Saw: 全库只有 3 条 residue、6 条 candidate，且集中在两个会话（`95bf65d4` 两条 residue，`6d901376` 一条 residue + 六条 candidate）；
  其余 529 局没有悬空边，需要一张"正常局"当基线。
- Decided: 夹具只做**截取**，边与节点对象逐字复制；反例必须手写（真实数据里没有不合法的图，
  拿真实数据当反例是自欺）。分类判据从 compact **移植**而不是 import（本仓不许依赖另一个仓的路径），
  并在文件头写明"只许搬运、改语义要两边同时改"。
- Did: `contract/fixtures/sessions/<sid>/graph.json` ×3（2.0 KB / 1.9 KB / 6.4 KB）、`contract/fixtures/bad/invalid-graph.json`、
  `contract/fixtures/PROVENANCE.md`、`contract/classify.mjs`、`test/fixtures.test.mjs`（4 条）。
- Evidence: `node --test test/fixtures.test.mjs` → `pass 4 / fail 0`；反例报出 4 条以上错误，含 `edges.e1.result`、`node/kind`、`graph/version`、缺 `ts`。
- Outcome: done

## 5. 接线闸门（wiring.mjs）

- Saw: 第一次跑 `npm run gate`，B 段报 **25 处** `edges.eN.from edge/from`：
  真实棋谱里**根边**（连到首个用户节点 n1）的 `from` 是 `null`，不是字符串。
  这是契约的假设错，不是数据脏。其余三段（解析、封闭集、接线）一次通过。
- Decided: 契约让步于数据——`edge.from` 允许 `null`（根边），其余必须非空字符串；
  棘轮 `maxUnsettled` 定在 9（= 当前 residue 3 + candidate 6），只许降；
  `maxTodo` 定在 4（= `contract/wiring.json` 里登记的 4 条 B2–B6 欠账）。
  接线扫描做成"从 package.json 脚本与测试出发沿相对 import 传播"的可达性判断，
  不可达的生产文件必须在 `keep` 里——这是"写了没接线"的机械判据，不是约定。
- Did: `scripts/wiring.mjs`（A 数据 / B 校验 / C 漂移 / D 接线，`--json` 可机读）、`contract/wiring.json`；
  修 `contract/validate.mjs` 与 `contract/schema.json` 的 `from` 规则。
- Evidence: `npm run gate` → `result: PASS · unsettled=9 (max 9) · todo=4`，exit 0；
  A 段 `535 局 / 79277 节点 / 88184 边`、`residue=3 candidate=6`。
- Outcome: done

## 6. 破守卫证明（四次故意破坏 + 还原）

- Saw: 上一轮 gate 是绿的，但"绿"本身不证明它会在该红的时候红。
- Decided: 四种破坏各打一处，覆盖 A/B/C/D 四段；破坏全部在临时副本或临时 root 上做，**不碰真库**。
- Did: ①抽掉 `closed-set.json` 的 `candidate`；②把 `maxUnsettled` 从 9 调到 8；③用 `--root` 指向装着坏图的临时目录；
  ④放一个没人 import 的 `contract/zz-unwired.mjs`；每项跑完立刻还原。
- Evidence:
  - ① `exit=1` · `✗ closed-set.json ≡ names.mjs — enums.danglingKinds.2: "live-unsettled" != "candidate"`
  - ② `exit=1` · `✗ 棘轮 maxUnsettled=8 — unsettled=9 ... 只许靠清理下降，不许改预算`
  - ③ `exit=1` · `✗ 逐图校验 — 3 处不合契约：bad/version graph/version；bad/nodes.n1.kind node/kind；bad/edges.e1.ts edge/id`
  - ④ `exit=1` · `✗ 生产文件可达 — 无入口且不在 allowlist：contract/zz-unwired.mjs`
  - 还原后 `exit=0` · `result: PASS · unsettled=9 (max 9) · todo=4`
- Outcome: done

## 7. 对账探针（reconcile.mjs）

- Saw: 先把「记忆侧扫图的根」和「记忆侧存记忆的根」当成了同一个，第一版直接输出 `判定: MISMATCH`。
  读 `longmemory:src/rooms/cli.mjs:142-158` 与 `lifecycle.mjs:388-395` 才发现是两个路径：
  扫图根恒为 `DSH_HOME/chess-context`（硬编码），store 根才是 `DSH_HOME/memory-context`。
- Decided: 探针必须把两个根分开输出，判定只比"扫图根 vs 压缩侧写图根"；
  store 不存在时 `claims` 写 `null` 而不是 0（C3 的要求，也是这台机器的实况）。
- Did: `scripts/reconcile.mjs`（导出 `reconcile()` / `render()`，CLI 走 `fileURLToPath` 判等）、
  `contract/scan-graphs.mjs`（与门禁共用的扫描器，`scripts/wiring.mjs` 已改为引用它）。
- Evidence: `npm run reconcile` → `判定: MATCH`（两侧都是默认根）、
  `535 局 / 79277 节点 / 88184 边`、`residue 3 · candidate 6`、`store: absent`、`claims: null`、
  结论 `不可对账：记忆侧未安装（0 个 profile 声明）…claim 侧为 null`。
  同一轮的 `npm run gate` 仍 `PASS · unsettled=9`，说明抽出共享扫描器没有改变数字。
- Outcome: done

## 8. 测试三组与脚本收口

- Saw: `test/wiring.test.mjs` 第一次跑有一条红：断言坏图里必须出现 `edge/result`，
  但扫描器按 `violationsPerGraph=3` 截断，前三条是 `graph/version`、`node/kind`、`edge/id`。
- Decided: 截断是**有意的**（535 局里一局坏图不该刷屏），所以改测试而不是改扫描器：
  这条用例显式传 `violationsPerGraph: 10`，它测的是"坏图会被抓"，不是"默认只报几条"。
- Did: `test/wiring.test.mjs`（7 条：夹具扫描、坏图中断性、缺根、CLI PASS/FAIL、`--json`）、
  `test/reconcile.test.mjs`（7 条：默认根/安装点名/MISMATCH/store 存在但 claims 仍 null/自定义 storeRoot/UNKNOWN/数字同源）。
- Evidence: `npm test` → `tests 31 · pass 31 · fail 0`（validate 14 + fixtures 4 + wiring 7 + reconcile 7，含子进程 CLI 两次）。
- Outcome: done

## 9. 真入口一步（不是单测）

- Saw: 前八条的绿都是通过 `node --test` 或单条命令得到的；按规矩还要走一次"人怎么用"。
- Decided: 用 README 将写的顺序 `npm test && npm run gate && npm run reconcile`，在新 shell 里跑，不借测试框架。
- Did: 三条命令串跑，各自落日志。
- Evidence:
  - `TEST: exit 0` · `tests 31 · pass 31 · fail 0`
  - `GATE: exit 0` · `result: PASS · unsettled=9 (max 9) · todo=4`
  - `RECONCILE: exit 0` · `判定: MATCH` · `store: absent` · `claims: null` · 结论「不可对账：记忆侧未安装…claim 侧为 null」
- Outcome: done

## 10. 跨仓批次登记与闭合

- Saw: C1–C4 已各自绿；剩下的开放项不是"没做"，而是"本 run 的写面到不了"。
- Decided: 把原设计的 B2–B5 作为 `[-]`（dropped）写进 plan 本身，而不是留在设计文档里假装还在队列；
  每条写明原因与**下一 run 的入口路径**。设计文档 `03` 的进度表保持"计划"语义不动，
  执行状态以本台账为准（一份事实一个真源）。
- Did: plan 补 4 条 dropped；新增 `README.md`（三条命令、四段闸门、今天的实数、边界与下一 run）。
- Evidence: `grep "^- \[-\]" docs/caption/wiring-gate.md` → 4 行；`README.md` 里的数字与本轮 gate/reconcile 输出逐项一致。
- Outcome: done

## Close

**Gate**（`npm test && npm run gate && npm run reconcile`，2026-12-20 22:2x，本机）：

```
TEST: exit 0 · tests 31 · pass 31 · fail 0
GATE: exit 0 · result: PASS · unsettled=9 (max 9) · todo=4
RECONCILE: exit 0 · 判定 MATCH · store absent · claims null
```

**Criteria**

| # | 判据 | 结果 | 证据 |
|---|---|---|---|
| C1 | 535 局上 `npm run gate` exit 0，四数 + maxUnsettled；未登记名字/超棘轮时 exit 1 | ✅ | `535 局 / 79277 节点 / 88184 边`；`residue=3 candidate=6`；四次破坏各红一次（条目 6） |
| C2 | schema + validate + 3 真实夹具 + 1 反例 | ✅ | `pass 14` + `pass 4`；反例报 `bad/version`、`bad/nodes.n1.kind`、`bad/edges.e1.result` |
| C3 | reconcile 输出 roots 判定 + 四数 + 记忆侧存在性；不存在写 `absent` 不退化成 0 | ✅ | `判定: MATCH` · `store: absent` · `claims: null` · 结论含"不可对账" |
| C4 | `npm test` 全绿 | ✅ | `tests 31 · pass 31 · fail 0` |
| C5 | plan 无 open；跨仓批次 dropped 且写明下一 run 入口 | ✅ | plan 10 条 `[x]` + 4 条 `[-]`（各带入口路径） |

**死路（都记了，别重走）**

1. **设计的前提被自己的闸门推翻**：设计里 268 条/27.8% 悬空边，实测只有 9 条（residue 3 + candidate 6）。
   意义：按设计自己写的翻转条件，"搬运链路"的收益接近 0，下一 run 应改按频率排 S05/S01，而不是继续修 S02/S09。
   这不影响本轮交付（闸门与契约本身与收益无关），但**影响下一轮先做什么**。
2. **`edge.from` 允许 `null`**：25 条真实根边的 `from` 是 `null`，第一版契约要求非空字符串，被数据推翻。
3. **两个"根"不是同一个**：记忆侧扫图根（`DSH_HOME/chess-context`，硬编码）与 store 根（`DSH_HOME/memory-context`）
   混用会得出假的 `MISMATCH`；第一版就是错的，见条目 7。
4. **`violationsPerGraph` 截断**：坏图用例第一次红，是因为截断到 3 条；截断是有意的，改测试不改扫描器（条目 8）。

**未验证（不写成结论）**

- 记忆侧**从未在这台机器上跑过**：`claims` 恒为 `null`，所以"搬运后能召回"这件事本轮没有证据；
  它的验收要等下一 run 把插件装起来。
- waterfall 注册顺序是否由 bundle 顺序决定：本轮没测（两插件没同时装），B5 的"顺序写死"仍是假设。
- `graphDir` 覆盖：本机 0 处命中，MISMATCH 分支只有单测覆盖，没有真机证据。
- 缓存代价（replace 中位重读 281,923 token）未复算。

**Plan 怎么结束的**：10 条全 `[x]`，另有 4 条 `[-]`（B2–B5，写面越界，各带下一 run 入口）。
没有 `[~]`，因为阻塞的是写面而不是事实。

**下一 run 的最小入口**：写面放开到 `dsh-GOkifu-compact` 与 `dsh-GOkifu-longmemory` 两仓，
先做 B3（记忆侧读 `roots.json` 之前的落地与装库），并按条目 1/6 的证据把 S05（共存预算）提到 S02 之前。
本仓的 `npm run gate` 是那一轮的开场闸门——它已经会红。
