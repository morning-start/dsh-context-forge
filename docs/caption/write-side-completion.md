# Caption: 写侧完善（v1.7-b）—— 接线闸 → extraction 位 → 内置提取器 → extract:once → 写库前闸门

- Task: 按已批准的设计 `docs/design/07-写侧-目标与资源.md` / `08-写侧-角色与场景.md` / `09-写侧-修复方案.md`（用户批「开工」），
  把记忆**写侧**从「契约在、provider 0 个、生产调用 0 处」推进到可用：Batch 0 接线闸 → Batch 1 selection/目录 → Batch 2 内置提取器 →
  Batch 3 `extract:once` → Batch 4 写库前闸门（本仓侧）。
  **续（2026-12-23，用户「继续完成」）**：承接上一轮收口的「下一轮入口」—— Batch 4b 跨仓接线（longmemory `scripts/archive.mjs` 写库前过 `claimsGate`）
  + 真实数据/实机验证（`extract:once` 对真实 `~/.dsh/sessions` 命名、真实日志跑一次；设置页第三段与 `lastExtraction`）。
- Criteria:
  - C1 **写侧接线闸**：`npm run gate` 的 E 段输出 `extraction: providers=0 callers=0`（Batch 0 时点）并与 `contract/wiring.json` 的
    `capability` 声明一致；把声明写错（例如声明 providers=1）→ gate 红；`extraction-unwired` todo 在册、`maxTodo=4`。
  - C2 **selection/catalog 的 extraction 位**：`buildCatalog(REGISTRY).sections.length === 3`（第三段「记忆提取」）；
    旧 `{compression,memory}` 仍 `valid ok:true`；新 `selection.extraction` 可存/可解析、坏 id → `selection/unknown`；无 provider 时是空态；
    `plugin/api.mjs` save 落盘带 extraction；设置页渲染第三段（空态文案 + 有 provider 时可选）。
  - C3 **内置 `user-constraint-extractive`**：`REGISTRY.ids("extraction")` 非空（= `["user-constraint-extractive"]`）；
    `checkExtractionConformance(provider, sample)` 绿；同输入两次 JSON 相同；产出的 claim support.quote 逐字来自事件。
  - C4 **`extract:once` 可见结果**：CLI 输出 `{provider, claims, accepted, errors[], elapsedMs}`；改一字引文 → `extract/quote` 行；
    `--limit 1` 产 3 条 → `extract/limit`；0 条 → `ok:true accepted:0`；**不写 store**；API `action:"extract"` 同结构；设置页显示最近一次。
  - C5 **写库前闸门（本仓侧）**：`package.json` 有 `exports["./contract"]`；导出 `claimsGate(claims, sample)`（把一批既有 claims 包装成 provider 走
    `checkExtractionConformance`）；改一字引文 → `ok:false` + `extract/quote`；好 claims → `ok:true`；有 CLI + 测试。
  - C6 **回归/文档**：`npm test` 全绿、`npm run gate` PASS；`docs/contract.md`、`README.md`、`docs/design/09` 进度表、台账同步；
    `extraction-unwired` todo 在 Batch 4 后删除、`maxTodo` 4 → 3。
  - C7 **续 · Batch 4b 跨仓闸门（longmemory）**：`scripts/archive.mjs` 在 `store.putMany("claims", …)` 之前调 `claimsGate`（经 `src/rooms/extraction-gate.mjs`）；
    好归档（夹具产 claim）→ claims 照常写入；把 claim 的 `support[].quote` 改一字 → `claimsGate.ok:false`、`writes.claims.written===0`、
    `claims/` 下文件 hash 前后相同、错误含 `extract/quote`；`summary.claimsGate` 可读；longmemory 相关测试绿、容器 `npm test && npm run gate` 绿。
  - C8 **续 · 真实数据路径**：`findSessionsByPrefix` 接受真实 `~/.dsh/sessions` 的裸 UUID 目录（实测 506 个会话目录：`session-` 前缀 249、裸 UUID 182、其它 75）；
    修后单测（裸 UUID 夹具命中）；用真实 `ep-02cd0466` 日志跑 `extract:once --provider user-constraint-extractive` 输出 `ok:true accepted>0`、不写 claim store；
    8 条真实 claim 过 `claimsGate` 复验绿。
  - C9 **续 · 收口**：容器 `docs/design/09` 进度表 4b 标 ✅ + 提交号、本轮实测读数与未验证项进台账；两仓 `npm test` 绿；容器 `npm run gate` PASS。
  - U1（**第一轮 unverified**，不是 criterion；续篇由 C7 接上）：longmemory `scripts/archive.mjs` 的在写库前调用 `claimsGate` 的接线 —— 第一轮未做，
    续篇在 `E:/Workplace/providers-aaaa/dsh-GOkifu-longmemory` 做（用户「继续完成」授权）。
  - C10 **续2 · 沙盒实机（设置页第三段 + lastExtraction + API extract）**：把真实 415 事件会话日志复制进沙盒 home 后，沙盒 state 的 catalog 三段 + `extraction:1`；`POST /compress-memory-container/api {action:"extract"}`（带 provider 与不传 provider 各一次）都 `ok:true accepted 4`；设置页「记忆提取」组与 UCE 卡渲染、可选、保存落盘 `selection.extraction`；`[data-cmc-last]` 刷新后显示 `上次提取：user-constraint-extractive · accepted 4/4 · 42ms`；不写 claim store。
- Gate: `npm test && npm run gate`（另：每批自己的命令见各条；Batch 0 起 `npm run gate` 新增 E 段）
- Flow: changing code
- Approved: 「开工」（对 `docs/design/07-09` 的批准）；「继续完成」（2026-12-23，承接上一轮收口后的「下一轮入口」：Batch 4b + 真实数据/实机验证）

## Plan

- [x] 1. Batch 0 · 写侧接线闸：`scripts/wiring.mjs` E 段（扫 `extraction` 的 providers / callers）、`contract/wiring.json` 加 `capability` + todo `extraction-unwired` + `maxTodo 3→4`、测试 | gate: `npm run gate` 出现 `extraction: providers=0 callers=0`；改声明为 1 → 红；`npm test` 绿（entry 1）
- [x] 2. Batch 1 · extraction 位：`validate/selection/catalog` 支持可选 `selection.extraction`；目录第三段「记忆提取」+ 空态；`plugin/api.mjs` 存/读；`client.js` 第三段 | gate: `sections.length===3`、旧 selection ok、新 selection 可解析、页面空态断言 | deps: 1（entry 2）
- [x] 3. Batch 2 · 内置 `user-constraint-extractive` v1（deterministic, usesModel:false）注册进 `BUILTIN.extraction` | gate: `REGISTRY.ids("extraction")` 非空、`checkExtractionConformance` 绿 | deps: 1（entry 3）
- [x] 4. Batch 3 · `scripts/extract-once.mjs` + `npm run extract:once` + `plugin/api.mjs` `action:"extract"` + 设置页显示结果 | gate: 好 provider `accepted=n`、改字→`extract/quote`、超限→`extract/limit`、0 条→ok | deps: 2,3（entry 4）
- [x] 5. Batch 4a · 本仓侧写库前闸门：`exports["./contract"]`、`claimsGate(claims, sample)`、`scripts/claims-gate.mjs` CLI、测试（改字 → ok:false + extract/quote） | gate: 单测红/绿各一；`npm test` 绿 | deps: 2,3（entry 5）
- [x] 6. 收口：README / `docs/contract.md` / `docs/design/09` 进度表 / 台账 | gate: `npm test && npm run gate` PASS、文档与代码一致 | deps: 4,5（entry 6）
- [x] 7. 续 · Batch 4b 跨仓接线：longmemory `src/rooms/extraction-gate.mjs`（按 support episode 投影 → `claimsGate`）+ `scripts/archive.mjs` 写库前闸（绿写 / 红不写 + `summary.claimsGate`）+ 测试（好归档写、改字 quote 不写且 hash 不变） | gate: longmemory 相关测试绿 + 容器 `npm test && npm run gate` 绿 | deps: 6（entry 7）
- [x] 8. 续 · 真实数据路径：`findSessionsByPrefix` 兼容裸 UUID 会话目录（真实 home 182/506）+ 单测 + 真实 `ep-02cd0466` 日志跑 `extract:once`（`ok:true`、不写 claim store） | gate: 单测含裸 UUID 命中；真实日志输出可见 | deps: 6（entry 8）
- [x] 9. 续 · 收口：容器 `docs/design/09` 4b ✅ + 实测读数、README/契约文档同步、台账 entry 7–9 与新 `## Close` | gate: 两仓测试绿、容器 gate PASS、文档一致 | deps: 7,8（entry 9）
- [x] 10. 续2 · 沙盒实机（`dsh_sandbox verify`）：真实 415 事件会话复制进沙盒 home → API extract（带/不带 provider）→ 设置页第三段「记忆提取」+ UCE 卡 + 保存 selection.extraction → `[data-cmc-last]` 显示上次提取；截图 2 张 | gate: state `contract 1.7`/三段/`extraction:1`、extract `ok:true accepted 4`、config 含 extraction、DOM 上次提取 42ms | deps: 8,9（entry 10）

## Entries

## 1. Batch 0 · 写侧接线闸（gate）

- Saw: `npm run gate` 只有 A–D 段（`scripts/wiring.mjs:112-133`）—— 查可达/脚本存在/todo 棘轮，**看不出** `extraction` 有契约、有单测、但 `BUILTIN` 里 0 个 provider（`algorithms/index.mjs:23-79`）、host 路径 0 个 `select`；起点 `npm test` 144 绿、gate PASS。
- Decided: 在 `wiring.mjs` 加 **E 段（写侧能力）**：`providers = BUILTIN[kind].length`；`callers = index.js / plugin/** / scripts/** 里含 `select("<kind>"` 或 `register("<kind>"` 的文件数`（`contract/` 的通用解析与 `algorithms/` 的默认选择不算「有人真的用了它」）。`contract/wiring.json` 加 `capability` 声明（compression 2/1 · memory 2/0 · extraction 0/0）、todo `extraction-unwired`、`maxTodo 3→4` 作为新基线；**声明 ≠ 实际 → 红**；`extraction-unwired` 的 todo 与「未接（providers 或 callers 为 0）」不一致 → 红；加 `--wiring <file>` 便于用篡改副本测红。
- Did: 改 `scripts/wiring.mjs`（imports `PROVIDER_KINDS`/`BUILTIN`；`scanCapability()`；E 段 4 行 item）、`contract/wiring.json`、`test/wiring.test.mjs`（+2 用例：E 段可机读 0/0 且 ok；篡改副本 providers=1 → exit 1）。
- Evidence: `npm test` → **tests 146 · pass 146 · fail 0**；`npm run gate` → **PASS · todo=4**，E 段：`compression providers=2 callers=1` / `memory providers=2 callers=0` / `extraction providers=0 callers=0` / `extraction-unwired 的 todo 与现状一致` 全绿；篡改声明 → exit 1（新测试断言 `result: FAIL`）。
- Outcome: done

## 2. Batch 1 · selection/catalog/设置页的 extraction 位

- Saw: `validateSelection` 只循环 `["compression","memory"]`（`contract/validate.mjs:490-491`）；`resolveSelection` 只返回两类（`contract/selection.mjs:30-33`）；`catalog.mjs:72` 的 sections 写死两段；`plugin/api.mjs:74` 只写两个字段；client 的 `onPick` 重建对象时会丢掉第三类。
- Decided: `selection.extraction` 作为**可选**字段（缺省 / null / "" = 不提取）；无效 kebab → 新码 `selection/extraction`；未知 id 由 `resolveSelection` → `selection/unknown`；`defaultSelection` 仍只选 compression/memory（不默认启用提取，D-107）；catalog 加第三段「记忆提取」（今日 0 个内置 → `algorithms: []`，页面渲染空态）；`effectiveSelection` 把保存的 extraction 带回来；api save 落盘第三个字段；client：`sectionHint.extraction`、lead 文案、`onPick` 保留 extraction、保存状态行、`.cmc-empty` 空态 div（`data-cmc-empty="extraction"`）。
- Did: 改 `contract/names.mjs`（+ `selection/extraction` 码，73→74，`closed-set.json` 重生成）、`contract/validate.mjs`、`contract/selection.mjs`、`contract/catalog.mjs`、`plugin/api.mjs`、`client.js`；测试改 `catalog.test`（sections 2→3）、`plugin-api.test`（kinds 含 extraction），加 `contract.test` 的「extraction 可选/坏 id/未知 id」条；client-smoke needles 加「记忆提取」「cmc-empty」。
- Evidence: `npm test` → **148 pass / 0 fail**；`npm run gate` → PASS，E 段仍 0/0 与 todo 在册；`buildCatalog(REGISTRY).sections.length === 3`、第三段 `algorithms=[]`；旧两字段 selection 仍 `ok:true`；`{…, extraction:"Bad ID"}` → `selection/extraction`；`extraction:"nope"` → `selection/unknown`。
- Outcome: done

## 3. Batch 2 · 内置写侧算法 `user-constraint-extractive`

- Saw: `BUILTIN` 只有 compression/memory（`algorithms/index.mjs:23-79`）；`REGISTRY.ids("extraction") → []`（node 读数）。`defineExtractionAlgorithm` / `checkExtractionConformance` 已在（v1.7-a）。
- Decided: 第一个写侧 provider 是**内置**的纯提取器（D-104）：只在真人 `user/message`（`source.kind==='user'` 或缺省）里按句找约束词 —— 硬约束（必须/不要/禁止/只能/永远/never/must…）→ `kind:"rule"`；只命中软约束（记得/注意/最好/避免/remember…）→ `kind:"preference"`；无约束词不产 claim；`quote` 是 `normalizeText(eventText(ev))` 的句子（≤200 码点前缀，逐字）；`id = "x-"+sha256(scopeKey|episode|seq|quote).slice(0,16)`；按 limit 从最新 user 往前装；`scopeKey` 空 → 返回 `[]`（不产无域 claim）。
- Did: 新 `algorithms/extraction-constraint.mjs`；`algorithms/index.mjs` 加 import + `BUILTIN.extraction`（`defineExtractionAlgorithm({id:"user-constraint-extractive", version:1, deterministic:true, usesModel:false, …})`）；`contract/wiring.json` 的 `capability.extraction.providers 0→1`；`test/algorithms.test.mjs` 加 1 条（规则/偏好分类、注入不算、无约束词不产、逐字、conformance 绿、limit、id 唯一、确定性、空 scopeKey）；`test/wiring.test.mjs` 的 E 段断言改 1/0 与篡改值；`test/catalog.test.mjs` 第三段 algorithms 改为 1 个；`test/plugin-api.test.mjs` 加 save-with-extraction 往返。
- Evidence: `npm test` → **150 pass / 0 fail**；`npm run gate` → PASS（E 段 `extraction：providers=1 · callers=0`，todo 仍在：callers 0）；node 读 `REGISTRY.ids("extraction") → ['user-constraint-extractive']`；`checkExtractionConformance(...).ok === true`；同 input 两次同 JSON。
- Outcome: done

## 4. Batch 3 · `extract:once`（提取一次 + 可见结果）

- Saw: 没有任何「跑一次提取」的入口（`package.json` scripts 无 extract；`plugin/api.mjs` 只有 state/save/reset；`plugin/auto-hook.mjs:124` 只 select compression）。`contract/session-log.mjs` 有 `readSessionLog`（能解 zstd 日志），`plugin/auto-hook.mjs` 的 `readSelection` 能读到保存的 `selection.extraction`。
- Decided: 新 `plugin/extract-once.mjs`：`findSessionsByPrefix(home, prefix)`（`<home>/sessions/<scope>/session-*/session.v4.jsonl.zstd`）→ `readSessionLog` → `readSelection(home, registry).extraction`（或 `--provider` 指定）→ `registry.select("extraction", id)` → `await provider.run({events, episode, scopeKey, limit, now})` → `await checkExtractionConformance(provider, sample)` → 结果 `{ok, provider, sessionId, episode, scopeKey, limit, claims, accepted, errors[], elapsedMs, error?}`；**不写 claim store**，只写最近结果 `<home>/compress-memory-container/extract-last.json`；`stateResponse` 带 `lastExtraction`；设置页顶部显示「上次提取：provider · accepted/count · 首个 code · ms」。CLI `scripts/extract-once.mjs --session <前缀> --scope <scopeKey> [--limit] [--home] [--provider] [--json]` → `npm run extract:once`；`plugin/api.mjs` 加 `action:"extract"`（返回 Promise；`plugin/route.mjs` 改为 `await handleApi(...)`）。
- Did: 新 `plugin/extract-once.mjs`、`scripts/extract-once.mjs`；改 `plugin/api.mjs`、`plugin/route.mjs`、`client.js`、`package.json`（scripts + extract:once）、`test/extract-once.test.mjs`（+5 用例：好 provider/缺 scope·找不到会话·没选 provider/改字→extract/quote·超限→extract/limit·0 条→ok/CLI --json 退出 0、被拒退出 1/API action extract 与 state.lastExtraction）。
- Evidence: `npm test` → **155 pass / 0 fail**；`npm run gate` → PASS，E 段 `extraction：providers=1 · callers=1`（`plugin/extract-once.mjs` 里 `registry.select("extraction", id)` 被扫到）；**计划微调（entry 4）**：callers 变 1 后 gate 的 todo 一致性检查要求删 `extraction-unwired` → 本批就删了 todo、`maxTodo 4→3`（原定在条目 6 做，提前；条目 6 剩文档/进度）。
- Outcome: done

## 5. Batch 4a · 写库前闸门（本仓侧）：`claimsGate` + `claims:gate` CLI

- Saw: `checkExtractionConformance` 只在提取路径上被调用（`plugin/extract-once.mjs` / 测试）；对「一批已经产出、准备写进 store 的 claims」没有可调用的共用入口，`package.json` 的 `exports` 也只有 `.` / `./client` / `./cordis.patch.yml` / `./package.json` —— 另一个仓的归档流水线想写库前过闸，没有包出口可 import。
- Decided: 闸门**只判别、不写入**（D-105）：`claimsGate(claims, sample, opts)` 把一批既有 claims 包成一个一次性 provider（`id: opts.id ?? "archive-claims"`, `deterministic:true`, `usesModel:false`, `run: () => claims`）→ 走**同一个** `checkExtractionConformance` → 返回 `{ok, errors, checked}`；不改 `checkExtractionConformance` 本身；给包加出口 `exports["./contract"] = "./contract/conformance.mjs"` 让 longmemory 能按包名 import；CLI `scripts/claims-gate.mjs` 读 `claims.json` + `events.json`（`--episode` 必填，`--scope`/`--limit` 可选），**不写任何文件**，退出 0 = 过检 / 1 = 不过检或读不了。
- Did: `contract/conformance.mjs` 末尾追加 `claimsGate`；`package.json` 加 `exports["./contract"]` 与 `scripts["claims:gate"]`；新增 `scripts/claims-gate.mjs`；新增 `test/claims-gate.test.mjs` 3 条：① 自引用 `import("dsh-compress-memory-container/contract")` 有 `claimsGate`，内置提取器产出的好 claims → `ok:true`·`errors:[]`·`checked=n`，空批 `ok:true checked:0`；② 改一字 quote → `extract/quote`，换 scopeKey → `extract/scope-leak`，`limit:1` 装 N>1 条 → `extract/limit`，换 episode → `extract/source`，均 `ok:false`；③ CLI 好 claims 退出 0（`--json` 可解析 `ok:true, checked=n`）、改字退出 1（`ok:false` + `extract/quote`）、缺参数退出 1 + stderr「用法」。
- Evidence: `npm test` → **tests 158 · pass 158 · fail 0**（155 → 158）；`npm run gate` → **PASS · unsettled=9 (max 9) · todo=3**；E 段：`compression providers=2 callers=1` / `memory providers=2 callers=0` / `extraction providers=1 callers=1` / `extraction-unwired 的 todo 与现状一致 — 已接 → todo 已删`；`node -e "import('dsh-compress-memory-container/contract')"` → 5 个导出（4 个 checkXxxConformance + `claimsGate`）。
- Outcome: done（本仓侧闸门齐）；**U1 仍 unverified**：longmemory `scripts/archive.mjs` 在 `store.putMany("claims", …)` 之前真的调用 `claimsGate` 的接线在另一仓 `E:/Workplace/providers-aaaa/dsh-GOkifu-longmemory`，不在本 run 可写面内，本批只交本仓侧的 `claimsGate` + 包出口 + CLI。

## 6. 收口 · 文档同步 + 全量复验

- Saw: README 仍写「121 条」「四段全绿」「73 码」与「自带 4 个算法 / 两个内置实现 / 还没有把算法挂成 pre-step」；`docs/contract.md` 仍写 73 码、`selection` 只两字段；`docs/design/09` 的状态是「本文件是计划，不是交付：下表全部「未开始」」且 §2 的 capability 读数写的是设计轮基线；`docs/design/07/08` 的「BUILTIN 无 extraction / ids=[] / 144 条」是设计轮快照。
- Decided: 文档按**实际落地的读数**改：74 码（多 `selection/extraction`）、`selection.extraction?` 可选、目录三段、内置 `user-constraint-extractive`、`extract:once`、`claimsGate`/`claims:gate` + `exports["./contract"]`、gate A–E 五段、158 条；07/08 只在文首加「落地后注记」说明设计轮读数是快照，不改写设计轮正文（它是批准的历史记录）；09 的 §3 批次表加「状态」列、§5 进度表拆 4a（本仓侧 ✅ `fad4d2c`）/ 4b（跨仓 ⬜ 未做，U1 unverified）、§2 加「落地结果」段；台账记 entry 6 并写 `## Close`。
- Did: 改 `README.md`（常用命令加 `extract:once` 与 `claims:gate`；三步表 v1.7-b；设置页三组；selection 带 `extraction?`；5 个算法 + 写侧表行；新「写侧（v1.7-b）」一节；边界加写侧只读与一个写路径）；改 `docs/contract.md`（头部 v1.7-b 注记、§1 74 码、§2 selection 行、§3 内置提取器、§4 extraction 可选与目录三段、§5 `claimsGate` 段 + CLI、§6 内置表加写侧行、§7 版本行、§8 修正 pre-step 表述、§9 三步加 extraction）；改 `docs/design/09`（头注、§2 扫描器口径与落地结果段、§3 状态列、§5 进度表 4a/4b、收尾读数）；改 `docs/design/07` / `08` 文首加注记；台账 entry 6 + Close。
- Evidence: 收尾复验（commit 前工作树）`npm test` → **tests 158 · pass 158 · fail 0**；`npm run gate` → **PASS · unsettled=9 (max 9) · todo=3**，E 段 `compression 2/1` · `memory 2/0` · `extraction 1/1` · todo 一致（已删）；`node -e` 读 `REGISTRY.ids("extraction") → ['user-constraint-extractive']`、`buildCatalog(REGISTRY).sections → compression:2,memory:2,extraction:1`；`grep -rn "73 个错误码\|73 码\|121 条\|自带 4 个\|四段全绿\|两个可用的算法" README.md docs/contract.md docs/design/09-写侧-修复方案.md` → 无残留旧数字。
- Outcome: done

## 上一轮收口（2026-12-23 · 已由 goal-6fe9a94c 关闭；内容留档，不是当前 Close）

**Gate**（2026-12-23，本仓工作树，收尾复验）：

```
npm test                                    exit 0 · tests 158 · pass 158 · fail 0
npm run gate                                exit 0 · PASS · unsettled=9 (max 9) · todo=3
node -e REGISTRY.ids("extraction")          ['user-constraint-extractive']
node -e buildCatalog(REGISTRY).sections     compression:2, memory:2, extraction:1
git log --oneline -6                        01a9b77 → c21a628 → b9590bf → 4cf779e → fad4d2c（+ 收口 commit）
```

**Criteria**

| # | 判据 | 结果 | 证据（entry） |
|---|---|---|---|
| C1 | 写侧接线闸：gate E 段可机读 providers/callers，与 `contract/wiring.json` 的 `capability` 一致；声明写错 → gate 红；todo 与现状一致 | ✅ | entry 1：`extraction providers=0 callers=0`（时点）、篡改声明 → exit 1；entry 5 时点 `1/1`、todo 已删、`maxTodo=3`；`test/wiring.test.mjs` E 段 2 条 |
| C2 | selection/catalog 的 extraction 位：三段目录；旧 selection 合法；新字段可存/可解析；坏 id → `selection/unknown`；空态；设置页第三段 | ✅ | entry 2：`sections.length===3`、`{compression,memory}` 仍 `ok:true`、`extraction:"Bad ID"` → `selection/extraction`、`extraction:"nope"` → `selection/unknown`；148 pass |
| C3 | 内置 `user-constraint-extractive`：`REGISTRY.ids("extraction")` 非空（=1）；conformance 绿；同输入两次 JSON 相同；quote 逐字 | ✅ | entry 3：150 pass；`checkExtractionConformance(...).ok===true`；同 input 两次同 JSON；收尾 `ids` 复核 `['user-constraint-extractive']` |
| C4 | `extract:once` 可见结果：`{provider, claims, accepted, errors[], elapsedMs}`；改字 → `extract/quote`；`--limit 1` 产 3 条 → `extract/limit`；0 条 → `ok:true accepted:0`；不写 store；API `action:"extract"`；设置页显示最近一次 | ✅ | entry 4：155 pass；`test/extract-once.test.mjs` 5 条（含 CLI 退出 0/1、`fs.existsSync(<home>/memory-context)===false`、`state.lastExtraction`） |
| C5 | 写库前闸门（本仓侧）：`exports["./contract"]`；`claimsGate(claims, sample)` 走 `checkExtractionConformance`；改一字 → `ok:false` + `extract/quote`；好 claims → `ok:true`；有 CLI + 测试 | ✅ | entry 5：158 pass；`test/claims-gate.test.mjs` 3 条（自引用导出、好/空批、quote/scope-leak/limit/source、CLI 0/1/缺参） |
| C6 | 回归/文档：`npm test` 全绿、`npm run gate` PASS；`docs/contract.md`、`README.md`、`docs/design/09` 进度表、台账同步；`extraction-unwired` 在 Batch 4 后删除、`maxTodo` 4 → 3 | ✅ | entry 6：158 pass / gate PASS；grep 无「73 码 / 121 条 / 四段全绿」旧数字；todo 已在 entry 4 提前删除、`maxTodo=3`（entry 4 已记） |

**死路（都记了）**

1. `test/wiring.test.mjs` 的 E 段断言写死基线数字 → Batch 2 后 providers 0→1、Batch 3 后 callers 0→1 各改一次（先改 providers 再改 callers，两次都跑全量）。
2. `handleApi` 在既有测试里被**同步**调用，不能整体改 async → 只让 `action:"extract"` 返回 Promise，`plugin/route.mjs` 改为 `await handleApi(...)`（status 仍是 200，`body.extraction` 是 async 结果）。
3. `client.js` 的 `onPick` 重建选择对象时会丢掉第三类字段 → 补 `if (picked.extraction) next.extraction = picked.extraction`，否则保存后 extraction 被静默清空。
4. 原计划条目 6 才删 `extraction-unwired` / `maxTodo 4→3`，但 Batch 3 让 callers=1 后 gate 的 todo 一致性检查先红 → 在 entry 4 就删了 todo 并降 `maxTodo`（计划微调，已在 entry 4 记账）。
5. 文档数字与代码读数先对后写：`npm run contract -- --json` 给出 74 码 / 14 形状 / 11 组枚举，`node -e` 给出 sections 2/2/1、ids 1 个 —— 避免把「设计轮的数字」抄进最终文档。

**未验证（不写成结论）**

- **U1（criterion 里单列的 unverified，不是 C 项）**：longmemory `scripts/archive.mjs` 在 `store.putMany("claims", …)` 之前**真的调用** `claimsGate` 的跨仓接线在 `E:/Workplace/providers-aaaa/dsh-GOkifu-longmemory`，不在本 run 可写面 `<cwd>/**` 内，**本轮未做**。本仓侧只交了 `claimsGate` + `exports["./contract"]` + `claims:gate` CLI。
- 写侧设置页（第三段「记忆提取」、最近一次提取结果那一行）只过了 `client-smoke` 的 needle 断言与 API 单测，**没有在真实 DSH GUI 里实机点过**；`extract:once` 也没在真实 desktop profile/沙盒 DSH 里跑过（只有单测 + CLI 临时 home）。
- longmemory 真实归档那 8 条 claim 在 `claimsGate` 下的表现（耗时/是否全绿）未量（`/tmp/lm-store-fixed` 不在本仓面内）。

**Plan 怎么结束的**：6 条全 `[x]`，无 `[~]`、无 `[-]`。Batch 0–4a 各一个 commit（`01a9b77` / `c21a628` / `b9590bf` / `4cf779e` / `fad4d2c`）+ 收口文档 commit；gate 输出从「extraction 0/0 + todo 在册 + maxTodo=4」推到「extraction 1/1 + todo 已删 + maxTodo=3」，`npm test` 144 → 158 条全绿。

**下一轮入口**：Batch 4b —— 在 longmemory 仓 `scripts/archive.mjs` 写库前接 `import { claimsGate } from "dsh-compress-memory-container/contract"`（先把包装进那个 profile / 让包名可解析），用「好归档 → 写、改字 quote → 不写」夹具验；顺带在沙盒 DSH 里实机点一次设置页第三段与 `extract:once`。

## 7. 续 · Batch 4b：longmemory 归档写库前接 claimsGate（跨仓）

- Saw: 续轮确认 longmemory 仓（HEAD `d78cdcc`，干净）里 `scripts/archive.mjs:1007-1009` 对 AUTHORITATIVE_KINDS 一次循环 `store.putMany`（claims 也在其中、无闸门）；无 `src/rooms/extraction-gate.mjs`；longmemory 仓无 node_modules，`import('dsh-compress-memory-container/contract')` → ERR_MODULE_NOT_FOUND。读码还发现两处口径差：(a) 容器 conformance 是「一局 → claims[]」（support.episode 必须 === sample.episode），而 longmemory 的 claim 可聚合多局 support（candidate 要 ≥2 局独立支持）；(b) 真实事实 claim（longmemory `fact` 的版本字面量，如 `dsh-gokifu-compact@1.16.0`）的 quote 来自 **tool/call 的 arguments**（真实 compact 棋谱的 `evidence.start` 指向带 `tool-call` 块的 `assistant/message`），容器 `eventText` 只认 message content → 会把合法 claim 误判 `extract/quote`。
- Decided: 新 `src/rooms/extraction-gate.mjs`：`resolveClaimsGate`（注入 gate → env `CMC_CONTRACT_MODULE` → bare `dsh-compress-memory-container/contract`）`gateArchiveClaims` 按 claim.support 的 episode **逐局投影**（子批 support 子集 + 该局 events/episode/scopeKey；**scopeKey 用 episode 的**，不是 claim 自己的，才能抓 scope-leak；全部子批绿才算绿；事件不可得 → `extract/source` 不放行）。`scripts/archive.mjs` 在写库前调：红 ⇒ `claimsToWrite=[]`（本批 claims 不写，其余权威照写）+ `summary.claimsGate={ok:false,checked,failed,codes,errors[:20]}` + skipped 行；绿 ⇒ 原样写；容器包解析不到 ⇒ `ok:null, available:false` 显式 skipped、claims 照写（longmemory 独立仓不强依赖容器；local 用 node_modules 连接或 env 生效）。容器侧修正事件原文口径（v1.7-b）：`eventText` 纳入 `tool/call` arguments 与 `assistant/message` 的 `tool-call` 块 arguments；新增 `eventTextsBySeq(events)` 把 `tool/result` 并入同一 `callId/toolCallId` 那次调用的 arguments（旧夹具 `evidence.start` 指向结果事件的场景）；`checkExtractionConformance` / `verifyDigest` / `logTextBySeq` 统一用这份口径。
- Did: longmemory：新 `src/rooms/extraction-gate.mjs`；改 `scripts/archive.mjs`（import + 写库前闸门 + `claimsToWrite` + `summary.claimsGate` + `formatSummary` 一行）；新 `test/archive-claims-gate.test.mjs` 5 条（好归档写、改字 quote → `extract/quote` + `writes.claims.written===0` + 新库 0 个 claim 文件、已在库 hash 不变、多局投影/下标/scope-leak/事件不可得、未接线照写）；本地在 `longmemory/node_modules/` 建 `dsh-compress-memory-container` 目录连接（junction，gitignore 内，CI 无此连接 → 测试自动 skip 真实闸门分支、走 skipped 语义）。容器：改 `contract/session-log.mjs`（`eventText` + `argsText` + `eventTextsBySeq` + `logTextBySeq`）、`contract/conformance.mjs` / `contract/validate.mjs` 的 bySeq 改用 `eventTextsBySeq`、`test/session-log.test.mjs` +2、`test/claims-gate.test.mjs` +1（fact 版本字面量 claim 引用 tool/call arguments → `ok:true`；改字 → `extract/quote`）。文档：README、docs/contract.md、docs/design/09（4b ✅）。
- Evidence: longmemory `node --test test/archive-claims-gate.test.mjs` → **5 pass / 0 fail**；`node --test test/claim-expiry.test.mjs` → **12 pass**（修复事件原文口径前 2 条 version fact 被误拒 `extract/quote` → 修后 claimsGate ok:true、2 条写入）；串行全量 `node --test --test-concurrency=1 "test/*.test.mjs"` → **tests 1445 · pass 1435 · fail 1**（唯一失败是既有的 `contract-snapshot`：golden 的 CRLF/LF 比对，改动前就有；默认并发全量有 15 个失败、逐个单跑全过 → 并行噪声）；`node scripts/check.mjs` PASS、`node scripts/tombstone-check.mjs` 全部有效。容器 `npm test` → **tests 161 · pass 161 · fail 0**、`npm run gate` → **PASS · unsettled=9 (max 9) · todo=3**。真实数据旁证：`/tmp/lm-store-fixed` 8 条真实 claim + 真实 `ep-02cd0466` 日志（415 events）跑 `claimsGate` → `ok:true checked 8`。longmemory 提交 **`eddc3fa`**。
- Outcome: done（Batch 4b 接线完成；**边界**：longmemory CI 无容器包时闸门显式 skipped、不阻断既有写路径 —— `summary.claimsGate.available=false` 可见；本地真实生效靠 node_modules 连接）

## 8. 续 · 真实数据路径：extract:once 兼容裸 UUID 会话目录 + 真实日志跑一次

- Saw: 真实 `~/.dsh/sessions` 统计（`node` 扫 81 个 scope）：**506 个会话目录**里 `session-` 前缀 **249**、**裸 UUID 182**、其它命名 75，全部有 `session.v4.jsonl.zstd`；`plugin/extract-once.mjs` 的 `findSessionsByPrefix` 旧实现 `if (!sid.startsWith("session-")) continue` 会把 182 个裸 UUID 目录全漏掉（如真实 `--E-Bireturn-dsh-bireturn-worker--/02cd0466-ee3c-4e3d-9039-10898f230a68`）→ `extract:once` 报「没有匹配」；此前单测只覆盖 `session-` 夹具，所以没发现。
- Decided: 不按目录名前缀过滤，认「该目录里有 `session.v4.jsonl.zstd`」；前缀比较对目录名去掉可选 `session-`（`--session 02cd…` 与 `--session session-02cd…` 等价）；命中语义仍是 `bare.startsWith(want) || bare.includes(want)`，多命中仍要求更长前缀；`episode = ep-<bare 前 8 位>`（与 longmemory 的 `ep-02cd0466` 一致）。只改查找、不改提取/校验。
- Did: 改 `plugin/extract-once.mjs`（`findSessionsByPrefix` 去掉 `startsWith("session-")` 门槛 + 头注记真实读数）；`test/extract-once.test.mjs` +1 条（裸 UUID 目录命中、带 `session-` 前缀也命中、`extractOnce` 得 `sessionId=02cd0466-…`、`episode=ep-02cd0466`、`accepted>=1`）；README、docs/contract.md 补说明。
- Evidence: 容器 `npm test` → **tests 162 · pass 162 · fail 0**；`npm run gate` → **PASS · unsettled=9 (max 9) · todo=3**。真实日志实测：临时 home（`sessions` junction → 真实 `~/.dsh/sessions`）跑 `node scripts/extract-once.mjs --home <tmp> --session 02cd0466 --scope w:e:/Bireturn/dsh-bireturn-worker --provider user-constraint-extractive --limit 12 --json` → **exit 0**、`{ok:true, provider:"user-constraint-extractive", sessionId:"02cd0466-ee3c-4e3d-9039-10898f230a68", episode:"ep-02cd0466", claims:4, accepted:4, errors:[], elapsedMs:45}`；`findSessionsByPrefix(tmp,'02cd0466')` → `hits:1`（scope `--E-Bireturn-dsh-bireturn-worker--`）；临时 home 里只有 `compress-memory-container` + `sessions`，**没有 `memory-context`（不写 claim store）**；真实 `~/.dsh` 未被写（只读真实日志；`extract-last.json` 落在临时 home）。
- Outcome: done

## 9. 续 · 收口：文档同步 + 全量复验 + 新 Close

- Saw: 续篇改完后 README 仍写 161/162 之前的旧数、docs/contract.md 未提事件原文口径与裸 UUID、docs/design/09 的 4b 行仍是「⬜ 未开始」且收尾读数写 158；台账里第一段的 Close 还以 `## Close` 标题留着（caption 插件用 `/^##\s*Close\b/im` 判 closed，新目标会被误关 → 续轮开始已先把它改名为「上一轮收口（…不是当前 Close）」）。
- Decided: 把 4b/4c 的落地事实写进文档：README（162 条、gate 五段、4b 接线 + `available:false` 边界、事件原文口径、裸 UUID 修正）；docs/contract.md（版本行补事件原文口径 + 4b 接线 `eddc3fa`；extract:once 段补会话目录混合命名与真实日志读数）；docs/design/09（4b 状态 ✅ `eddc3fa`、§3 4 行状态、§5 进度表、4b 落地结果段、162 读数）；台账 entry 7–9 + 新 `## Close`。
- Did: 改 README.md、docs/contract.md、docs/design/09-写侧-修复方案.md、docs/caption/write-side-completion.md；重跑两仓验证；写本段与新 Close。
- Evidence: 容器 `npm test` → **tests 162 · pass 162 · fail 0**；`npm run gate` → **PASS · unsettled=9 (max 9) · todo=3**（E 段 `compression 2/1 · memory 2/0 · extraction 1/1`，todo 一致）；容器 `git status` 干净、HEAD 依次 `5a59a2a`、`7384a9b`（+ 本收口 commit）；longmemory `git status` 干净、HEAD `eddc3fa`；longmemory 串行全量 → tests 1445 · pass 1435 · fail 1（唯一失败为既有 `contract-snapshot`）；`node scripts/check.mjs` PASS、`tombstone-check` 全部有效。
- Outcome: done

## 第二轮收口（2026-12-23 · 已由 goal-11c627d5 关闭；内容留档，不是当前 Close）

**Gate**（2026-12-23 续篇收尾，本机）：

```
容器   npm test                                             exit 0 · tests 162 · pass 162 · fail 0
容器   npm run gate                                         exit 0 · PASS · unsettled=9 (max 9) · todo=3
容器   npm run gate 的 E 段                                  compression 2/1 · memory 2/0 · extraction 1/1 · todo 一致（已删）
longmemory  node --test test/archive-claims-gate.test.mjs  5 pass / 0 fail
longmemory  串行全量 node --test --test-concurrency=1 ...  tests 1445 · pass 1435 · fail 1（唯一失败：既有 contract-snapshot）
真实数据  extract:once（临时 home，sessions→真实 ~/.dsh/sessions） exit 0 · ok:true · claims 4 · accepted 4 · errors []
真实数据  claimsGate（8 条真实 claim + 真实 ep-02cd0466 415 events）     ok:true · checked 8
容器   git log --oneline -3                                7384a9b · 5a59a2a · (本收口 commit)
longmemory  git log --oneline -2                           eddc3fa · d78cdcc
```

**Criteria**

| # | 判据 | 结果 | 证据（entry） |
|---|---|---|---|
| C1 | 写侧接线闸：gate E 段 providers/callers 与 capability 一致、声明错即红、todo 一致 | ✅ | entry 1/5：extraction 0/0 → 1/1、todo 删、maxTodo 3；篡改声明 → exit 1 |
| C2 | selection/catalog 的 extraction 位（三段目录、旧值合法、坏格式/未知 id 码、页面空态） | ✅ | entry 2：148 pass；sections 3；selection/extraction 码 |
| C3 | 内置 `user-constraint-extractive`（conformance 绿、确定性、逐字） | ✅ | entry 3：150 pass；ids 1 个；同输入两次 JSON 相同 |
| C4 | `extract:once` 可见结果、不写 store、API action:extract、设置页最近一次 | ✅ | entry 4：155 pass；test/extract-once.test.mjs 5 条 |
| C5 | 写库前闸门（本仓侧）：exports["./contract"]、claimsGate、CLI、测试 | ✅ | entry 5：158 pass；claims-gate.test.mjs 3 条（改字 → extract/quote） |
| C6 | 第一段回归/文档：npm test 绿、gate PASS、文档同步、todo 删/maxTodo 3 | ✅ | entry 6：158 pass；grep 无旧数字 |
| C7 | 续 · Batch 4b 跨仓闸门（longmemory）：写库前 `claimsGate`；好归档写、改字 quote 不写且 claims hash 不变、`writes.claims.written===0`、extract/quote；测试绿 | ✅ | entry 7：longmemory `eddc3fa`；archive-claims-gate 5 pass；claim-expiry 12 pass；串行全量仅既有 1 fail；容器 161 pass |
| C8 | 续 · 真实数据路径：裸 UUID 会话目录命中、真实 ep-02cd0466 日志 `extract:once` ok:true accepted>0、不写 claim store | ✅ | entry 8：容器 `7384a9b`；162 pass；真实 run ok:true/claims 4/accepted 4；临时 home 无 memory-context；8 条真实 claim 过 claimsGate ok |
| C9 | 续 · 收口：design/09 4b ✅ + 读数、README/契约文档同步、台账 entry 7–9 + Close；两仓测试绿、gate PASS | ✅ | entry 9：162 pass / gate PASS；两仓 git 干净；文档读数一致 |

**死路（续篇新增，都记了）**

1. **并行全量测试噪声**：longmemory `npm test`（默认并发）一次跑出 **15 个失败**（多个文件整体失败，含 stale-pass / subagent-merge / t267 等）；逐个单跑**全过** → 并行/环境噪声；改 `--test-concurrency=1` 串行后 → tests 1445 · pass 1435 · fail 1（唯一是既有的 `contract-snapshot`，LF/CRLF golden）。
2. **事件原文口径差一档**：第一版只在 `eventText` 里补 `tool/call` 的 arguments → longmemory 的 `stale-pass` / `claim-expiry` 仍被 `extract/quote` 拒（fact 版本字面量 quote="yaml@1.16.0" 的 support.seq=3 指向 tool/result `[exit code: 0]`，文字在 seq2 的 arguments）。再补：content 数组里的 `tool-call` 块 arguments + 新 `eventTextsBySeq` 按 callId/toolCallId 把同一次调用 arguments 并入 tool/result 原文 → 绿。
3. **容器包在 longmemory 里解析不到**：`import 'dsh-compress-memory-container/contract'` → ERR_MODULE_NOT_FOUND（该仓无 node_modules）。本地在 `longmemory/node_modules/` 建目录 junction（gitignore）让 bare 导入可解析；另加 env `CMC_CONTRACT_MODULE` 显式覆盖；CI 无连接 → `claimsGate.available=false` 显式 skipped、照常写（已写进 README/09 为边界，不是隐藏行为）。
4. **容器 conformance 是「一局 → claims[]」**：longmemory 的 claim 可聚合多局 support（candidate 要 ≥2 局），整批直接调会对不上 `support.episode === sample.episode` → `extraction-gate.mjs` 按 support-episode 逐局投影（子批 + 该局 events/scopeKey；错误下标映射回原批；全部子批绿才算绿）。
5. **caption 台账的 `## Close` 是 regex 判关闭**：续轮开始前把第一段的 `## Close` 标题改名为「上一轮收口（…不是当前 Close）」，否则新 goal 会被旧 Close 误关；新 Close 只在续篇全部完成后再写。

**未验证（不写成结论）**

- **设置页 GUI 实机未验**：第三段「记忆提取」与「上次提取：…」行只过了 `client-smoke` needle 断言与 API 单测；当前运行的 DSH profile 未安装本插件（`plugin_manager list_plugins` 里没有它），本轮也没有起沙盒 DSH 实机点。
- **longmemory 的 `state:"standard"`**：longmemory `CLAIM_STATES` 有 7 个值（含 `standard`），容器 `CLAIM_STATES` 是 6 个（无 `standard`）→ 真出现 `standard` claim 会被 `claim/state` 拒写。当前 `promoteClaim` 只产 observed/candidate、真实 8 条均为 observed，未在真实数据见到；未修（超出本轮口径）。
- **longmemory CI 上 gate 是 skipped**：只有本地 junction 下 `available:true` 的路径跑过；CI 的 `available:false` 语义由 test ⑤ 覆盖，但 CI 实际跑没跑过没验。
- **默认并发全量 flaky 原因**未查（只记为环境/并发噪声）。
- 真实归档产出 claim 的路径未在真实 `~/.dsh` 大库上跑（只跑夹具 + 8 条真实 claim 的 claimsGate + 一条真实日志的 extract:once）；真实 compact 的 assistant/message tool-call 块路径由单测与 eventText 结构验证，未用真实归档端到端对照。

**Plan 怎么结束的**：9 条全 `[x]`，无 `[~]`、无 `[-]`。第一段（1–6）commit `01a9b77`→`c21a628`→`b9590bf`→`4cf779e`→`fad4d2c`→`ce3a4f3`；续篇（7–9）容器 `5a59a2a`（4b 配套：事件原文口径 + 文档）、`7384a9b`（4c：裸 UUID 会话目录 + 真实日志）+ 本收口 commit，longmemory `eddc3fa`。

**下一轮入口**：① 沙盒 DSH 实机开一次设置页「压缩与记忆」第三段与 `lastExtraction` 行（装上本仓 bundle 后点一次保存/提取）；② 对齐 container `CLAIM_STATES` 与 longmemory 的 `standard`（加枚举值属 minor，需重新生成 closed-set + 测试）；③ 在装有容器包的 profile 里跑一次真实 longmemory 归档，确认 `summary.claimsGate.available===true` 且大库上耗时/误拒为 0。

## 10. 续2 · 沙盒实机验证：设置页第三段 + lastExtraction + API action:extract（真实 415 事件会话）

- Saw: 上轮把「设置页第三段/lastExtraction 实机点一次」留作 unverified；用户指出「沙盒里的都是没有长会话的」。沙盒 `verify` 在册（`.dsh-sandbox.json`：port 3100、profile `sb-verify`、home `C:\Users\Hanes\AppData\Local\Temp\dsh-sandboxes\verify\home`），home 里只有两个短会话（`session-7fcf…`、`session-4a24…`）。读码：`extract-once`/`action:"extract"` 只读 `<home>/sessions/<scope>/<sid>/session.v4.jsonl.zstd` 日志文件，不要求会话由沙盒聊天现场长出来 —— 没有长会话不构成限制；设置页第三段来自 catalog（静态），`lastExtraction` 行来自 state 里的 `extract-last.json`。
- Decided: 不靠沙盒聊天生成长会话；把**已有真实长会话日志**（`~/.dsh/sessions/--E-Bireturn-dsh-bireturn-worker--/02cd0466-ee3c-4e3d-9039-10898f230a68/session.v4.jsonl.zstd`，541,655 B、415 events）**只读复制**进沙盒 home 对应目录（沙盒外文件只读、只写沙盒 home；备选是脚本合成 N 百事件同格式 session log，本轮用真实日志更真）。设置页用 ego 浏览器真实点：账号菜单 → 设置 → 「压缩与记忆」→ UCE radio → 保存 → `Page.reload` → 重开设置页。提取触发走插件 API `action:"extract"` 两次：先显式 `provider`，保存 selection 后**不传 provider**（走 `readSelection(home).extraction`）。注意：设置页本身没有「开始提取」按钮（设计如此 —— 提取由 CLI/API 触发，页面只显示最近一次）。
- Did: `dsh_sandbox start verify`（在跑：pid 40724，URL `http://127.0.0.1:3100/?token=…`）→ curl `-c` 拿 cookie；复制真实会话进 `<sandbox home>/sessions/--E-Bireturn-dsh-bireturn-worker--/02cd0466-…/session.v4.jsonl.zstd`；`POST /compress-memory-container/api`：`{action:"state"}`、`{action:"extract",session:"02cd0466",scope:"w:e:/Bireturn/dsh-bireturn-worker",provider:"user-constraint-extractive",limit:12}`；ego 浏览器打开沙盒首页（token 登录）→ 账号菜单（`button[aria-label="账号菜单"]`）→ `[role=menuitem]` 含「设置」→ button「压缩与记忆」；读 `.cmc-section`（3 个）/ `[data-cmc-last]` / radios；点 `input[type=radio][value="user-constraint-extractive"]` → 点「保存」；`Page.reload`（CDP）后重开设置页读 `[data-cmc-last]`；再 `POST extract` 不传 provider；`Page.reload` 重开读 DOM；截图 2 张。
- Evidence:
  - 沙盒 state：`catalog.contractVersion 1.7`、sections `compression:2 | memory:2 | extraction:1`、`extraction.ids=[user-constraint-extractive]`；初始 `lastExtraction:null`、`selection` 只有 compression/memory（extraction 未默认选中）。
  - API extract（带 provider）：`{ok:true, provider:"user-constraint-extractive", sessionId:"02cd0466-ee3c-4e3d-9039-10898f230a68", episode:"ep-02cd0466", claims:4, accepted:4, errors:[], elapsedMs:44}`；随后 `state.lastExtraction` 同。
  - GUI 面板：文本含「记忆提取」「用户约束抽取（UCE）」「user-constraint-extractive」；`[data-cmc-empty]` 为空（有 provider 不显示空态）；radios 5 个，初始 checked = FFE + LCR；`[data-cmc-last].innerText` = 「上次提取：user-constraint-extractive · accepted 4/4 · 44ms」。
  - 点 UCE radio → checked 3 个（FFE/LCR/user-constraint-extractive）→ 点「保存」→ 页面「已保存：压缩 = failure-first-extractive，记忆 = lexical-claim-recall，提取 = user-constraint-extractive」；`<sandbox home>/compress-memory-container.json` 的 `selection` 含 `"extraction":"user-constraint-extractive"`。
  - `POST extract` 不传 provider → `{ok:true, provider:"user-constraint-extractive", claims:4, accepted:4, errors:[], elapsedMs:42}`；`state.selection` 含 extraction、`state.lastExtraction.elapsedMs=42`；CDP `Page.reload`（navType=reload）后重开设置页 → `[data-cmc-last]` = 「上次提取：user-constraint-extractive · accepted 4/4 · 42ms」，checked 仍是 FFE/LCR/UCE。
  - `<sandbox home>/compress-memory-container/` 有 `auto/` + `extract-last.json`；**没有 `memory-context/`**（不写 claim store）。真实 `~/.dsh` 未被写（只读源日志；只写沙盒 home）。
  - 截图（gitignore 的 `tmp/`）：`tmp/sandbox-settings-extraction.png`（组说明 + 上次提取 + FFE/LCR 卡）、`tmp/sandbox-settings-extraction-section.png`（滚到第三组「记忆提取」+ UCE 卡已选 + 保存/恢复默认 + 契约 v1.7 页脚）。
- Outcome: done（沙盒实机；不依赖沙盒聊天长会话 —— 输入数据来自复制进沙盒 home 的真实日志）

## Close

**Gate**（2026-12-23 续2 沙盒实机后复验）：

```
容器   npm test                                  tests 162 · pass 162 · fail 0
容器   npm run gate                              PASS · unsettled=9 (max 9) · todo=3
沙盒   verify (port 3100, DSH 0.3.0-rc.4)        state: contract 1.7 · compression:2 | memory:2 | extraction:1
沙盒   POST action:"extract"（带 provider）      ok:true · claims 4 · accepted 4 · errors [] · 44ms
沙盒   POST action:"extract"（不传 provider）    ok:true · claims 4 · accepted 4 · errors [] · 42ms（走 selection.extraction）
沙盒   设置页 DOM                               3 个 .cmc-section；第三组「记忆提取」；UCE radio 选中；[data-cmc-last] = 上次提取：user-constraint-extractive · accepted 4/4 · 42ms
沙盒   config selection                          {compression:"failure-first-extractive", memory:"lexical-claim-recall", extraction:"user-constraint-extractive"}
沙盒   <sandbox home>/memory-context             不存在（不写 claim store）
```

**Criteria（本次续2）**

| # | 判据 | 结果 | 证据（entry） |
|---|---|---|---|
| C10 | 沙盒实机：state 三段 + extraction:1；extract 带/不带 provider 都 ok accepted 4；设置页第三段 + UCE 卡 + 保存 selection.extraction；`[data-cmc-last]` 显示上次提取；不写 claim store | ✅ | entry 10：state/API/DOM/config 读数 + 截图 2 张（`tmp/sandbox-settings-extraction*.png`） |

**续篇 C1–C9** 见上一段 Close 表（同台账 entry 1–9；本轮未改代码，只做实机验证）。

**死路 / 边界（续2 新增）**

1. **沙盒没有长会话 ≠ 测不了**：`extract:once` / `action:"extract"` 的输入只是 `<home>/sessions/<scope>/<sid>/session.v4.jsonl.zstd` 日志文件，不要求会话由沙盒现场产生 → 把真实 415 事件日志复制进沙盒 home 即可（或合成同格式 log）。沙盒聊天本身不参与写侧（D-106 不做每步自动提取）。
2. **F5 后导航类型仍是 navigate / DOM 未刷新**：`ego_key F5` 之后 `performance` 的 navType=navigate、`[data-cmc-last]` 仍是旧的 44ms（state API 已是 42ms）→ 改用 CDP `Page.reload`（navType=reload）后重开设置页，DOM 才变成「…42ms」。UI 的 state 是挂载时拉一次的，外部 API 改了 last 不会自动刷新。
3. **设置页没有「开始提取」按钮**：页面只展示 `lastExtraction`（设计：`extract:once` CLI / API `action:"extract"` 触发）；本轮提取触发走插件 API，属预期，不是缺功能。

**未验证（不写成结论）**

- longmemory `state:"standard"` 与容器 CLAIM_STATES 六值的差异（未修、未在真实数据见到）。
- longmemory CI 上 `claimsGate.available=true` 的路径（只有本地 node_modules 连接）。
- 真实大库归档（`summary.claimsGate.available===true` 的大规模耗时/误拒 0）未跑；只跑了夹具、8 条真实 claim 的 claimsGate、一条真实日志的 extract:once 与沙盒 API。
- 默认并发全量 flaky 的根因未查。
- 沙盒里**没有**用「点页面按钮触发提取」（页面无此按钮）；`action:"extract"` 由 API 调用，与 CLI 同一实现，页面的「最近一次」渲染是实机验过的。

**Plan 怎么结束的**：10 条全 `[x]`，无 `[~]`、无 `[-]`（9 条续篇 + 1 条续2 沙盒实机）。新增 commit：本沙盒实机台账/文档 commit（见 `git log`）。

**下一轮入口**：① 对齐 `CLAIM_STATES` 的 `standard`（加枚举值属 minor，需重生成 closed-set + 测试）；② 在装有容器包的 profile 里跑一次真实 longmemory 归档，确认 `summary.claimsGate.available===true` 且大库耗时/误拒为 0；③ 查默认并发全量 flaky 根因（可选）。
