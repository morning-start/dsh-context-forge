# Caption: 写侧完善（v1.7-b）—— 接线闸 → extraction 位 → 内置提取器 → extract:once → 写库前闸门

- Task: 按已批准的设计 `docs/design/07-写侧-目标与资源.md` / `08-写侧-角色与场景.md` / `09-写侧-修复方案.md`（用户批「开工」），
  把记忆**写侧**从「契约在、provider 0 个、生产调用 0 处」推进到可用：Batch 0 接线闸 → Batch 1 selection/目录 → Batch 2 内置提取器 →
  Batch 3 `extract:once` → Batch 4 写库前闸门（本仓侧）。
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
  - U1（**unverified**，不是 criterion）：longmemory `scripts/archive.mjs` 的在写库前调用 `claimsGate` 的接线 —— 它在另一个仓
    `E:/Workplace/providers-aaaa/dsh-GOkifu-longmemory`，**不在本 run 的可写面 `<cwd>/**` 内**，只给本仓侧的闸门与文档，接线留给下一步。
- Gate: `npm test && npm run gate`（另：每批自己的命令见各条；Batch 0 起 `npm run gate` 新增 E 段）
- Flow: changing code
- Approved: 「开工」（对 `docs/design/07-09` 的批准）

## Plan

- [x] 1. Batch 0 · 写侧接线闸：`scripts/wiring.mjs` E 段（扫 `extraction` 的 providers / callers）、`contract/wiring.json` 加 `capability` + todo `extraction-unwired` + `maxTodo 3→4`、测试 | gate: `npm run gate` 出现 `extraction: providers=0 callers=0`；改声明为 1 → 红；`npm test` 绿（entry 1）
- [x] 2. Batch 1 · extraction 位：`validate/selection/catalog` 支持可选 `selection.extraction`；目录第三段「记忆提取」+ 空态；`plugin/api.mjs` 存/读；`client.js` 第三段 | gate: `sections.length===3`、旧 selection ok、新 selection 可解析、页面空态断言 | deps: 1（entry 2）
- [x] 3. Batch 2 · 内置 `user-constraint-extractive` v1（deterministic, usesModel:false）注册进 `BUILTIN.extraction` | gate: `REGISTRY.ids("extraction")` 非空、`checkExtractionConformance` 绿 | deps: 1（entry 3）
- [x] 4. Batch 3 · `scripts/extract-once.mjs` + `npm run extract:once` + `plugin/api.mjs` `action:"extract"` + 设置页显示结果 | gate: 好 provider `accepted=n`、改字→`extract/quote`、超限→`extract/limit`、0 条→ok | deps: 2,3（entry 4）
- [x] 5. Batch 4a · 本仓侧写库前闸门：`exports["./contract"]`、`claimsGate(claims, sample)`、`scripts/claims-gate.mjs` CLI、测试（改字 → ok:false + extract/quote） | gate: 单测红/绿各一；`npm test` 绿 | deps: 2,3（entry 5）
- [ ] 6. 收口：README / `docs/contract.md` / `docs/design/09` 进度表 / 台账 | gate: `npm test && npm run gate` PASS、文档与代码一致 | deps: 4,5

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
