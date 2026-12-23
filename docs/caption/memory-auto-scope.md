# Caption: 记忆自动写入与作用域（v1.8）—— 触发器组（10 轮 / 100 步 / 5 次压缩）+ 写库路径 + scope 契约

- Task: 按用户 2026-12-23 的决定与设计 `docs/design/10-记忆自动写入与作用域.md`：记忆写侧改成**自动触发**（距上次成功记忆写入累计 10 轮 / 100 步 / 5 次压缩，任一达到；`agent/turn-stopping` 执行；手动 `extract:once [--write]` 保留），
  写入经 longmemory 的 `createStore().putMany('claims')`（一个写路径）；同时把 **scope 契约**做出来（`contract/scope.mjs`、`w:` 工作区 / `u:` 用户全局、`u:` 对所有 `w:` 可见、`w:` 祖先可见；
  `s:` 不进长期库）。工作区/全局都在同一 claim store `<DSH_HOME>/memory-context`，scope 是 claim 字段（不在工作区建 `.memory/`）。
- Criteria:
  - C1 **scope 契约**：`contract/scope.mjs`（`normalizeScopeKey` / `parseScopeKey` / `isScopeVisible`）；`SCOPE_KINDS = ["workspace","user"]` 进闭集（11 → 12 组枚举）；`scope/format` 码（74 → 75）；`CONTRACT_VERSION = 1.8`；`closed-set.json` 重生成无漂移；坏 scopeKey → `scope/format`；可见性表：同 scope ✓、`u:` 对任何 `w:` ✓、`w:` 祖先对子路径 ✓、反向 ✗、不同 `w:` ✗、未知哨兵 ✗。
  - C2 **conformance 按可见性**：`checkExtractionConformance` 接受可选 `allowedScopes`（claim.scopeKey ∈ 规范后的集合，否则 `extract/scope-leak`；只给 `scopeKey` 保持旧行为）；`checkMemoryConformance` 用 `isScopeVisible`（`u:` 命中不再被当 scope-leak；不同 `w:` 仍 `conformance/scope-leak`）；LCR/RPR 两个算法用同一可见性；旧测试不倒退。
  - C3 **触发器策略（纯函数）**：`contract/memory-auto.mjs`：`DEFAULT_MEMORY_POLICY = {enabled:true, afterTurns:10, afterSteps:100, afterCompressions:5, afterMinutes:0, onSessionEnd:true, onAgentCall:true}`；`validateMemoryPolicy`；`tickTurns/tickSteps/tickCompressions`、`shouldExtractMemory`（≥ 阈值 OR）、成功后 `resetSinceLast`、失败不重置；表驱动测试（10 轮 / 100 步 / 5 压缩 / 0=关 / 组合 / 失败不清零）。
  - C4 **自动写入运行时**：`plugin/memory-auto.mjs` + `index.js` 注册 `agent/turn-stopping`（增量 `lastSeq`、`session.header.cwd` → `w:`、`episode=ep-<sid8>`）；`agent/pre-step` 步数/压缩成功计数；`agent/disposed`（onSessionEnd）与 agent 工具 `memory_extract_now`；状态 `<home>/compress-memory-container/memory-auto/<sid>.json`；写库经 longmemory `./store`（`createStore({root}).ensureDirs() → putMany('claims', claims, {at}) → writeManifest(at) → verify()`；解析不到 → 显式 skipped）；只写新事件、同内容幂等（unchanged）、同 id 不覆盖；坏引文不写；异常不弄坏会话；成功（含 0 条）清零计数并前移游标、失败不前移。
  - C5 **默认选择 / 设置页 / 手动命令**：`defaultSelection`/`effectiveSelection` 也返回 `extraction: "user-constraint-extractive"`（默认勾 UCE，不选 = 不提取）；设置页收为「压缩」+「记忆（写入·提取器 / 读取·召回器）」两组；`extract:once -- --session <sid前缀> [--write]`：`--scope` 不给时从 header.cwd 推；`--write` 走与自动同一条「提取→过检→写库」；不写仍然只读预览。手动命令照旧一条。
  - C6 **longmemory 对齐（跨仓）**：`package.json` 加 `"./store": "./src/rooms/persist.mjs"`；`src/rooms/extraction-gate.mjs` 的 sample 传 `allowedScopes: [episode.scopeKey, "u:<user>"]`（修 `u:` 晋升 claim 被严格相等误拒）；`walk.mjs` 与 `inject-gate.mjs` 两份 `isScopeVisible` 统一到同一判据（祖先 + u:）；测试 + 提交。
  - C7 **收口/实机**：README / `docs/contract.md` / `docs/design/09` / 10 同步；沙盒实机：发一轮带约束的消息 → `agent/turn-stopping` 自动提取 → `<sandbox home>/memory-context/claims/x-…json` 出现；再发同样约束 → 不新增（幂等）；`extract:once --write` 手动也写入；容器 `npm test && npm run gate` 绿；longmemory 串行全量除既有 `contract-snapshot` 外绿；台账 entries + `## Close`。
- Gate: `npm test && npm run gate`（每批另有自己的命令，见各条）；跨仓 `node --test test/archive-claims-gate.test.mjs` + 相关 scope 测试 + 串行全量。
- Flow: changing code
- Approved: 用户 2026-12-23：「一起设计，一个一个做」；默认触发 10 轮 / 100 步 / 5 次压缩；`s:` 不进长期 claim store；工作区/全局同一 store、scope 是字段。

## Plan

- [x] 1. Batch 0 · 设计定稿：`docs/design/10-记忆自动写入与作用域.md` + 本台账（触发器/scope/写路径/分批） | gate: 文档提交（entry 1）
- [x] 2. Batch 1 · `contract/scope.mjs` + `SCOPE_KINDS` 枚举 + `scope/format` 码 + `CONTRACT_VERSION 1.8` + closed-set 重生成 + 单测 | gate: `npm test` 绿；坏 scopeKey → `scope/format`；可见性表驱动测试 | deps: 1（entry 2）
- [x] 3. Batch 2 · conformance：extraction `allowedScopes`、memory 用 `isScopeVisible`；LCR/RPR 用可见性；测试 | gate: 旧 scope-leak 仍红；`u:` 在工作区可见；`w:` 祖先可见 | deps: 2（entry 3）
- [x] 4. Batch 3 · `contract/memory-auto.mjs` 策略 + tick/reset/due 纯函数（默认 10/100/5）+ 表驱动测试 | gate: 阈值/OR/0=关/成功清零/失败不重置 全有红绿 | deps: 2（entry 4）
- [x] 5. Batch 4 · `plugin/memory-auto.mjs` 自动钩子（turn-stopping 增量、pre-step 步数/压缩计数、session-end、agent 工具）+ 状态 + 写库（longmemory store 解析/注入）+ 测试 | gate: 新增事件才提取；10 轮/100 步/5 压缩触发；幂等；坏引文不写；异常不破坏 | deps: 3,4（entry 5）
- [x] 6. Batch 5 · 默认选 extraction（UCE）；设置页「记忆」两子块；`extract:once --write` + header.cwd 推 scope + 测试 | gate: 默认选 UCE；无配置也自动提取；`--write` 写库 | deps: 5（entry 6）
- [x] 7. Batch 6 · longmemory：`./store` 导出；extraction-gate `allowedScopes`（含 u:）；`isScopeVisible` 统一；测试 + 提交 | gate: longmemory 相关测试绿 + 串行全量仅既有 `contract-snapshot` | deps: 2,3（entry 7）
- [x] 8. Batch 7 · 文档同步 + 沙盒实机（自动写入/幂等/手动 --write）+ 台账 entries + `## Close` | gate: 沙盒读数 + 两仓测试 + `npm run gate` PASS | deps: 5,6,7（entry 8）

## Entries

## 1. Batch 0 · 设计定稿（design 10 + 新台账）

- Saw: 用户 2026-12-23 定了：写侧必须自动触发（手动只留命令）；触发器按「距上次记忆写入」的轮/步/压缩计，**10 轮 / 100 步 / 5 次压缩**；`s:` 不进长期库；A（自动触发）+ B（scope 契约）一起设计、一个一个做。查码：longmemory 已有 `w:`/`u:` 两层（`claim.mjs` 的 `crossScopePromotion`：≥2 个不同工作区印证 → `u:<user>`；`inject-gate.isScopeVisible` 允许 u: 对任意 w: + w: 路径祖先；`walk.isScopeVisible` 是更严格的第二份）；容器读侧算法与 conformance 仍是 scopeKey 严格相等；真实 claim 全为 `w:`；longmemory store（`createStore`）实测能接受 UCE claim（4 条 putMany → written 4、verify ok）；longmemory 的 autoArchive 挂在 `agent/turn-stopping`（默认 30 分钟）且它不在 desktop profile 里；容器 `defaultSelection` 仍只 compression/memory。
- Decided: 写 `docs/design/10-记忆自动写入与作用域.md`：触发器组（`memoryAuto`：`afterTurns 10 / afterSteps 100 / afterCompressions 5 / afterMinutes 0 / onSessionEnd / onAgentCall`，距上次成功写入的累计、OR、`agent/turn-stopping` 执行、成功清零失败不清零）；scope 两层 `w:`（默认写层）/ `u:`（全局，证据制晋升），`s:` 不落库；**同一 store `<DSH_HOME>/memory-context`，不在工作区建 `.memory/`**；`contract/scope.mjs`（规范化/可见性）+ `scopeKinds` 枚举 + `scope/format` 码 + `CONTRACT_VERSION 1.8`；`checkExtractionConformance` 加 `allowedScopes`（longmemory extraction-gate 要含 `u:` 修误拒）；`checkMemoryConformance` + LCR/RPR 改可见性；默认选内置 UCE；`extract:once --write`；longmemory 加 `./store` 导出并统一两份 `isScopeVisible`；设置页收成「压缩」+「记忆（写入/读取）」。
- Did: 新 `docs/design/10-记忆自动写入与作用域.md`（119 行：已定决定 S-01..S-06、触发策略、scope 模型、契约改动、一个写路径、UI/API、longmemory 侧、Batch 0–7 分批、不做）；新台账 `docs/caption/memory-auto-scope.md`（C1–C7 + Plan 1–8）。
- Evidence: `git log --oneline -1` → `37deb96 记忆自动写入与作用域（v1.8）Batch 0：…`；`git status --short` 干净；设计文档落盘（wc -l 119）。
- Outcome: done

## 2. Batch 1 · scope 契约：contract/scope.mjs + SCOPE_KINDS + scope/format + v1.8

- Saw: 容器没有 scope 模块；`claim.scopeKey` 只校验「非空字符串」（`contract/validate.mjs:149`）；枚举 11 组 / 码 74 / `CONTRACT_VERSION 1.7`；longmemory 已有 w:/u: 两层与两份 `isScopeVisible`（inject-gate 允许 u: 对 w: + w: 祖先；walk 更严格只同 scope），容器读侧算法与 conformance 仍严格相等。
- Decided: 新 `contract/scope.mjs` 作为唯一实现：`normalizeScopePath` / `normalizeScopeKey`（w: 盘符小写、\→/、去尾斜杠、保路径大小写；u: 全小写）/ `parseScopeKey`（只认 `w:`/`u:`，拒绝空体与 `w:unknown` 哨兵）/ `isScopeVisible`（同 scope ✓、u: 对任意 w: ✓、w: 祖先对子路径 ✓、**反向/跨域/未知 ✗**）/ `sameScope` / `workspaceScopeKey` / `userScopeKey` / `isUnknownScope`；`names.mjs` 加 `SCOPE_KINDS = ["workspace","user"]`（闭集 11→12 组枚举）与 `scope/format` 码（74→75）、`CONTRACT_VERSION 1.7→1.8`；`validateClaim` 的 scopeKey 过 `parseScopeKey`，坏格式 → `scope/format`；`npm run names:write` 重生成 `contract/closed-set.json`。
- Did: 新 `contract/scope.mjs`；改 `contract/names.mjs`（版本/枚举/码/closedSet）；改 `contract/validate.mjs`（import + `scope/format` 校验）；重生成 `contract/closed-set.json`；新 `test/scope.test.mjs` 4 条（规范化/解析/可见性表/validate + 闭集计数）。
- Evidence: `npm test` → **tests 166 · pass 166 · fail 0**（162→166）；`npm run gate` → **PASS · unsettled=9 (max 9) · todo=3**（C 段 closed-set ≡ names 无漂移）；`node -e CONTRACT_VERSION → 1.8`、`ERROR_CODES 75`、`closedSet().enums` 12 组（`scopeKinds: ["workspace","user"]`）；`parseScopeKey('folder:x'|'w:'|'w:unknown'|'u:').ok === false`；`validateClaim({scopeKey:'folder:x'})` → `scope/format`。
- Outcome: done

## 3. Batch 2 · conformance 与 LCR/RPR 改按 scope 可见性（allowedScopes）

- Saw: `checkExtractionConformance` 仍 `claim.scopeKey !== sample.scopeKey → extract/scope-leak`（`conformance.mjs:204`）；`checkMemoryConformance` 仍严格相等（`:120`）；`algorithms/memory-lexical.mjs:60` 与 `memory-rule-recency.mjs:43` 仍 `c.scopeKey !== scopeKey` 直接丢；longmemory 的 `u:` 晋升 claim（跨 ≥2 工作区）在 Batch 4b 的严格相等闸下会被误拒 —— 这是要修的。
- Decided: `checkExtractionConformance` 的 sample 支持可选 `allowedScopes`：允许集 = `sample.scopeKey` ∪ `sample.allowedScopes`（规范化后），claim.scopeKey 不在其中 → `extract/scope-leak`；两者都没给 = 不判 scope（旧行为）。`checkMemoryConformance` 与两个 memory 算法改用 `isScopeVisible(claim.scopeKey, viewerScope)`（同 scope / u: 对任意 w: / w: 祖先对子路径 可见；跨工作区/反向/未知 → 不可见）。批 B 只改容器侧；longmemory 的 `extraction-gate` 传 `allowedScopes:[episode.scopeKey, "u:<user>"]` 放 Batch 6。
- Did: 改 `contract/conformance.mjs`（import scope.mjs；allowedScopes；memory 可见性）；改 `algorithms/memory-lexical.mjs` / `memory-rule-recency.mjs`（`!isScopeVisible(c.scopeKey, scopeKey)`）；新 `test/scope-conformance.test.mjs` 3 条（extraction allowedScopes 表、memory 可见性、LCR/RPR 可见性）。
- Evidence: `npm test` → **tests 169 · pass 169 · fail 0**（166→169）；`npm run gate` → **PASS · unsettled=9 (max 9) · todo=3**；断言点：`checkExtractionConformance(claim u:owner, sample{scopeKey:w:e:/a})` → `extract/scope-leak`；加 `allowedScopes:["w:e:/a","u:owner"]` → ok；`U:Owner` 规范化后 = `u:owner` 过；`w:e:/b` 在有 allowedScopes 时仍 leak；memory conformance 在 `w:e:/a/sub` 命中 `u:owner`/`w:e:/a`/`w:e:/a/sub` ok，命中 `w:e:/b` 或反向（`w:e:/a` 看 `w:e:/a/sub`）→ `conformance/scope-leak`；LCR/RPR 的 `idsAt` 表按可见性通过。
- Outcome: done

## 4. Batch 3 · memoryAuto 策略纯函数（默认 10 轮 / 100 步 / 5 次压缩）

- Saw: 压缩侧有 `contract/auto.mjs`（`DEFAULT_AUTO_POLICY` / `validateAutoPolicy` / 纯判定）的先例；记忆侧没有任何策略/纯函数。用户 2026-12-23 定：按「距上次记忆写入以来的累计量」**10 轮 / 100 步 / 5 次压缩**，任一达到即触发；手动命令保留。
- Decided: 新 `contract/memory-auto.mjs`（不读盘、不读时钟的纯函数）：`DEFAULT_MEMORY_POLICY = {enabled:true, afterTurns:10, afterSteps:100, afterCompressions:5, afterMinutes:0, onSessionEnd:true, onAgentCall:true}`；`validateMemoryPolicy`（`memory/policy` 字段码，不抛）；`emptyMemoryRunState()` = `{lastSeq:null, sinceLast:{turns,steps,compressions}, lastRunAt:null}`；`tickMemoryCounter(state, 'turns'|'steps'|'compressions')` 不可变 +1；`memoryDue(sinceLast,{policy,now,lastRunAt})` → `{due, reasons}`：阈值 OR，**0 = 关掉该条件**，`enabled:false` 永不触发，`afterMinutes` 只在 `lastRunAt` 有限时按墙钟判；`applyMemoryRunOutcome(state,{ok,at,lastSeq})`：`ok:true` ⇒ 清零计数 + 游标取 max（不倒退）+ 记 `lastRunAt`；`ok:false` ⇒ 计数/游标/lastRunAt 都不动。
- Did: 新 `contract/memory-auto.mjs`；新 `test/memory-auto.test.mjs` 5 条（默认值、validate 全字段报错、阈值 OR 边界 9/99/4 不触发与 10/100/5 触发、0=关/enabled=false/分钟墙钟、ok 清零前移 vs 失败不动 + 0 条成功也清零）。
- Evidence: `npm test` → **tests 174 · pass 174 · fail 0**（169→174）；`npm run gate` → **PASS · unsettled=9 (max 9) · todo=3**；断言：`memoryDue({turns:9,steps:99,compressions:4}) → {due:false,reasons:[]}`；`turns:10 → {due:true,reasons:["turns"]}`；三项同时命中 → `["turns","steps","compressions"]`；`enabled:false` 永不 due；`applyMemoryRunOutcome(ok:false)` 保留 `{7,1,1}` 与 `lastSeq:50`；`ok:true` 后 `sinceLast` 全 0、`lastSeq` 取 max。
- Outcome: done

## 5. Batch 4 · 自动触发运行时：turn-stopping 增量 + 计数器 + 写库 + agent 工具

- Saw: 容器只有压缩的 `agent/pre-step` 钩子（`plugin/auto-hook.mjs`）；没有记忆自动触发；`extract:once` 是手动读日志的独立路径；DSH 事件：`agent/pre-step`、`agent/turn-stopping`（payload 带 `agent`/`turn`/`signal`；`agent.session` 有 `header.cwd`/`id`/`snapshotEvents()`）、`agent/disposed`；工具 `execute(args, exec)` 的 `exec.agent` 可拿当前会话；pre-step 时本轮新 user 消息还没 append（没有 seq）→ 只能轮次收尾执行；longmemory 的 `autoArchive` 也挂在 turn-stopping。
- Decided: 新 `plugin/extract-core.mjs`（`runExtractionCore` + `episodeIdForSession`，手动 extractOnce 与自动共用；episode 口径 = longmemory `shortSessionId`）；新 `plugin/memory-store.mjs`（`resolveMemoryStore`：env `LONGMEMORY_STORE_MODULE` → bare `dsh-gokifu-longmemory/store`；`writeClaimsToStore`：`createStore({root}).ensureDirs() → putMany('claims',claims,{at}) → writeManifest(at) → verify()`；空批次不解析；解析不到 → `available:false`）；新 `plugin/memory-auto.mjs`（`createMemoryAuto` 返回：`onPreStep` 只给 enter 的 `steps` 计数并原样返回 decision、`onTurnStopping` turns+1 → 读 `memoryAuto` 策略（默认 10/100/5）→ `selection.extraction` → `memoryDue`（OR）→ `runOnce`、`onCompression`（auto-hook 成功回调 +1）、`onSessionEnd`（`agent/disposed` 兜底）、工具 `memory_extract_now`（`execute` 里用 `exec.agent.session`，`onAgentCall` 开关））；`runOnce` 只把 `seq > lastSeq` 的新事件给 core、`scopeKey = workspaceScopeKey(session.header.cwd)`、`episode = ep-<sid8>`；`core.ok && claims>0` → 写 longmemory store；成功（含 0 条）清计数 + 前移游标（max seq）+ `lastRunAt`，失败/写失败不动；`extract-last.json` 写 `{ok, provider, claims, accepted, written, errors, reason, auto:true, …}`；状态 `<home>/compress-memory-container/memory-auto/<sid>.json`；`index.js` 注册 pre-step 第二监听 / turn-stopping / disposed / `ctx.tools?.register(tool)`，失败只跳过该项。
- Did: 新 `plugin/extract-core.mjs`、`plugin/memory-store.mjs`、`plugin/memory-auto.mjs`；改 `plugin/extract-once.mjs`（改用 `runExtractionCore`/`episodeIdForSession`，去掉重复 `select`）、`plugin/auto-hook.mjs`（`onCompressed` 回调，压缩成功时调）、`index.js`（挂 `onPreStep`/`onTurnStopping`/`onSessionEnd`/tool；`createAutoPreStep` 传 `onCompressed`）；新 `test/memory-auto-hook.test.mjs` 7 条（10 轮触发/9 轮不触发/无新事件不写；5 压缩 + 100 步；坏引文不写不改状态；异常不破坏 / 没选 extraction / disabled；tool + onSessionEnd + onAgentCall:false；readMemoryPolicy 默认/合并/坏；memory-store 调用序/空批/不可解析）。
- Evidence: `npm test` → **tests 181 · pass 181 · fail 0**（174→181）；`npm run gate` → **PASS · unsettled=9 (max 9) · todo=3**（E 段 extraction providers=1 callers=1）。断言读数：9 轮→不写、第 10 轮→写 1 次（claim.support episode=ep-aaaaaaaa seq=1、scopeKey=w:d:/work/demo，state 清零 `lastSeq=1`，`lastExtraction {ok:true, auto:true, reason:["turns"], written:1}`）；空转 10 轮→不写库、`lastSeq` 仍 1、`claims:0 ok:true`；新增 seq2 后 10 轮→只处理 seq2；`onCompression` ×5 → 收尾 `reason:["compressions"]`；`onPreStep` ×100（decision 原样）→ 收尾 `reason` 含 `steps`；坏引文 provider → `rec.calls 0`、`lastSeq null`、`turns 10→11`、`lastExtraction.errors` 含 `extract/quote`；snapshot 抛异常不炸；`enabled:false` 计数 0；工具 `ok:true written=… reason:["agent-call"]`，`onAgentCall:false` 拒；`onSessionEnd` 兜底 `reason:["session-end"]`；memory-store 调用序 `createStore → ensureDirs → putMany:claims:1:123 → writeManifest:123 → verify`，空批 ok，坏模块 `available:false`。
- Outcome: done

## 6. Batch 5 · 默认选 UCE + 设置页「记忆」两子块 + `extract:once --write`

- Saw: `defaultSelection` 只 compression/memory（旧 D-107「默认不启用提取」）；`effectiveSelection` 对老的两字段选择不补 extraction；`plugin/api.mjs` 的 `save` 只写 `{version:1, selection}` —— 会把 `autoPolicy` 等顶层字段清掉（沙盒实测时 autoPolicy 丢失）；`extract:once` 的 `--scope` 必填、只读不写库；设置页是三个并列顶层组，且没有「不提取」选项（默认选中后无法关）。
- Decided: `defaultSelection`：有 extraction provider 就取 sorted 第一个（默认 = 内置 `user-constraint-extractive`；无 provider 时不加字段不抛）；`effectiveSelection`：老配置（没写 extraction 字段）→ 补默认提取器；**显式 `extraction:null` / `""` → 关闭**（不进 selection）；`api.save` 合并旧配置保留 `autoPolicy`/`memoryAuto` 等顶层字段，显式 null 落盘为 `"extraction": null`；`stateResponse` 增 `memoryAuto`（读策略合并默认）；`extractOnce` 不给 `--scope` 时从 `log.header.cwd` 推 `workspaceScopeKey`（空 cwd 报缺）；新增 `write`（CLI `--write`）→ `writeClaimsToStore`（可注入 createStore）；设置页收两组：「压缩算法」+「记忆」组（组内「记忆算法 · 读取（召回）」「记忆提取 · 写入（提取）」），extraction 组加「**不提取（关闭记忆写入）**」radio（`onPick("extraction", null)`），顶部显示「自动写入记忆：开 · 距上次记忆写入 10 轮 / 100 步 / 5 次压缩（任一达到即触发）」。
- Did: 改 `contract/selection.mjs`、`contract/catalog.mjs`、`plugin/api.mjs`、`plugin/extract-once.mjs`、`scripts/extract-once.mjs`、`client.js`；改旧断言（默认选择增 extraction、老配置补默认、显式 null 测试用 null 而非缺字段）：`test/catalog.test.mjs`、`test/contract.test.mjs`、`test/extract-once.test.mjs`、`test/memory-auto-hook.test.mjs`、`test/plugin-api.test.mjs`；新增 API「保留 autoPolicy/memoryAuto + 显式关闭」测试 + `extractOnce`「header.cwd 推 scope + --write/预览不写」测试。
- Evidence: `npm test` → **tests 183 · pass 183 · fail 0**（181→183）；`npm run gate` → **PASS · unsettled=9 (max 9) · todo=3**。断言读数：`DEFAULT_SELECTION = {compression:"failure-first-extractive", memory:"lexical-claim-recall", extraction:"user-constraint-extractive"}`；老配置 `{compression,memory}` 读回带 `extraction:UCE`；`save extraction:null` → `state.selection` 无 extraction、磁盘 `selection.extraction===null`、`autoPolicy`/`memoryAuto` 原样保留；`extractOnce`（header.cwd=`D:\work\demo`、无 --scope）→ `scopeKey:"w:d:/work/demo"`、预览 `calls` 长度 0 且无 `written` 字段、`write:true` → `createStore:<home>/memory-context` → `ensureDirs` → `putMany:claims:N` → `writeManifest` → `verify`、`written === accepted`。
- Outcome: done

## 7. Batch 6 · longmemory 对齐：`./store` 导出、`u:` 晋升过闸、walk 可见性统一

- Saw: longmemory `package.json` 的 exports 没有 `./store`（容器 `resolveMemoryStore` 默认包名解析不到）；`src/rooms/extraction-gate.mjs` 的 sample 只有 `{scopeKey: episode.scopeKey}`（Batch 4b 的严格相等 → `claim.mjs` 的 `crossScopePromotion` 产生的 `u:<user>` claim 会被判 `extract/scope-leak`）；`walk.mjs` 的 `isScopeVisible` 与 `inject-gate.mjs` 两份不一致（walk 只认同 scope；`test/walk.test.mjs:828` 明写"故意的差异"）；longmemory 的 `createStore` 已实测能收 UCE claim（4 条 putMany written 4 verify ok）。
- Decided: `package.json` 加 `"./store": "./src/rooms/persist.mjs"`；`gateArchiveClaims` 接受 `user`（默认 `owner`）、sample 加 `allowedScopes: [u:<user>]`（容器 conformance 的允许集 = `scopeKey ∪ allowedScopes` ⇒ `w:` 与 `u:` 都允许，别的 scope 仍 `extract/scope-leak`）；`archive.mjs` 调它时传 `user: opts.user ?? "owner"`；`walk.isScopeVisible` 加 `w:` 路径祖先分支（与 `inject-gate` / 容器 `scope.mjs` 同一判据；walk.mjs 保持零 import 不变量，就地改）；`test/walk.test.mjs` 的旧「故意差异」断言改为两边都 true 并补反向 false；`test/archive-claims-gate.test.mjs` +1（`u:owner` 过 / `u:someoneelse` leak / `U:Owner` 规范化后过）。容器 `test/memory-auto-hook.test.mjs` 加真库往返测试（`resolveMemoryStore({env:{}})` → 临时 store 写 UCE claims → verify ok、`list('claims')` x-… 条数、重写 `unchanged`、解析不到自动 skip）。
- Did: longmemory 改 `package.json`、`scripts/archive.mjs`、`src/rooms/extraction-gate.mjs`、`src/rooms/walk.mjs`、`test/walk.test.mjs`、`test/archive-claims-gate.test.mjs`（提交 `62340b8`）；容器改 `test/memory-auto-hook.test.mjs` 加真库测试；`container/node_modules/dsh-gokifu-longmemory` 目录连接（gitignore，本地解析用）。
- Evidence: longmemory `node --test test/walk.test.mjs test/archive-claims-gate.test.mjs` → **47 pass / 0 fail**；`node --test test/archive.test.mjs test/archive-stale.test.mjs test/stale-pass.test.mjs test/claim-expiry.test.mjs` → **38 pass / 0 fail**；串行全量 `node --test --test-concurrency=1 "test/*.test.mjs"` → **tests 1446 · pass 1436 · fail 1**（唯一失败是既有的 `contract-snapshot`：golden CRLF/LF；改动前就有）；`node scripts/check.mjs` → PASS；longmemory 提交 **`62340b8`**。容器 `npm test` → **tests 184 · pass 184 · fail 0**（183→184，真库测试实跑非 skip）；`npm run gate` → **PASS · unsettled=9 (max 9) · todo=3**；`resolveMemoryStore({})` → `{ok:true, source:"package"}`，真库测试断言 `written===claims.length`、`verifyOk:true`、`list('claims')` 全是 `x-…`、重写 `written:0 unchanged:claims.length`。
- Outcome: done

## 8. Batch 7 · 文档同步 + 沙盒实机（自动写入 / 幂等 / 手动 --write）+ 收口

- Saw: README 仍写 162 条 / v1.7 / 三组并列 / "写侧不接自动钩子（D-106）" / "默认不选 extraction"；`docs/contract.md` 仍写 v1.7、74 码、11 组枚举、memory conformance 严格相等、extract:once --scope 必填；design 09 的 D-106 还说"不做自动提取"；design 10 头部还写"本文件是设计（不是交付）"；沙盒 `verify` 是旧进程（需重启加载 v1.8 的 index.js）；沙盒 `selection` 已含 extraction（上轮保存）、无 `memory-context`。
- Decided: 文档按 v1.8 实际读数同步（README：184 条、契约 v1.8 / 12 枚举 / 75 码、默认选择 FFE+LCR+UCE、两组设置页、`memoryAuto` 10/100/5、scope 位置与可见性、`extract:once --write`、沙盒读数；contract.md：顶部 v1.8 注记 + §1 新行 + §2 claim/selection + §4 默认选择 + §5 conformance allowedScopes/可见性 + §6.5 新节 + §7 版本行；design 09 顶部注 v1.8 取代 D-106；design 10 标落地状态）。沙盒实机：把沙盒 `compress-memory-container.json` 的 `memoryAuto` 临时设为 `{afterTurns:1, afterSteps:0, afterCompressions:0}`（**只改沙盒配置、产品默认仍 10/100/5**）→ 重启沙盒 → 新会话发一句带约束的真消息 → 模型回复「收到」→ 看 `<sandbox home>/memory-context/claims/`；再发一句无约束消息看幂等；再 `extract:once --write` 对沙盒 home 的真实 02cd0466 日志写 4 条；最后 `state`/DOM 检查设置页。
- Did: 改 `README.md`、`docs/contract.md`、`docs/design/09-写侧-修复方案.md`、`docs/design/10-记忆自动写入与作用域.md`；沙盒 `dsh_sandbox start verify`（pid 2240，URL `http://127.0.0.1:3100/?token=…`）→ token 登录拿 cookie → 用 ego 浏览器新建会话、`ego_fill` 输入 `提交前必须跑测试。请只回复两个字：收到`、点发送 → 等回复 → 再发 `请只回复一个字：好` → DOM 读设置页（账号菜单 → 设置 → 压缩与记忆）；终端 `node scripts/extract-once.mjs --home <sandbox home> --session 02cd0466 --write --json`；`store.verify()`。
- Evidence:
  - 沙盒 state（重启后）：`catalog.contractVersion 1.8`、sections `compression,memory,extraction`、`selection {compression:FFE, memory:LCR, extraction:UCE}`、`memoryAuto {enabled:true, afterTurns:1, afterSteps:0, afterCompressions:0, …}`。
  - **自动触发（真 host 钩子）**：新会话发带约束消息 → 模型回「收到」→ `memory-context/` 出现，`claims/x-a6e33e392a104b34.json` = `{kind:"rule", scopeKey:"w:c:/Users/Hanes/AppData/Local/Temp/dsh-sandboxes/verify/workspace", state:"observed", text:"提交前必须跑测试。", support:[{episode:"ep-7fcf4078", quote:"提交前必须跑测试。", seq:9}]}`；`extract-last.json` = `{ok:true, provider:"user-constraint-extractive", sessionId:"session-7fcf4078-…", episode:"ep-7fcf4078", scopeKey:"w:c:/…/verify/workspace", claims:1, accepted:1, written:1, errors:[], reason:["turns"], auto:true, elapsedMs:41}`；`memory-auto/session-7fcf4078….json` = `{lastSeq:20, sinceLast:{turns:0,steps:0,compressions:0}, lastRunAt:…}`。
  - **幂等**：再发无约束消息 → claims 目录仍只有 1 个文件；`extract-last` = `{ok:true, claims:0, accepted:0, written:0, reason:["turns"], auto:true}`；state `{lastSeq:28, sinceLast:{0,0,0}}`（游标 20→28 前移）。
  - **手动 `--write`**：`extract:once --home <sb> --session 02cd0466 --write --json`（不传 scope）→ `{ok:true, provider:UCE, episode:"ep-02cd0466", scopeKey:"w:e:/Bireturn/dsh-bireturn-worker", claims:4, accepted:4, written:4, errors:[]}`；claims 目录 1→5 个（x-573a0606… / x-65c1905f… / x-6c21e85c… / x-9960d933… / x-a6e33e39…）；`store.verify()` → `ok:true, checked.files:5, errors:0, claims:5`。
  - **设置页 DOM（沙盒）**：面板文本含「下面两组：压缩，以及记忆…」「自动写入记忆：开 · 距上次记忆写入 1 轮 / 0 步 / 0 次压缩（任一达到即触发）」「上次提取：user-constraint-extractive · accepted 4/4 · 64ms」；`.cmc-group` 1 个、`.cmc-section` 3 个（`压缩算法` / `记忆算法 · 读取（召回）` / `记忆提取 · 写入（提取）`）；`.cmc-section` 里 `不提取（关闭记忆写入）` radio 存在（`input[value=""]`）；checked = FFE / LCR / UCE；footer「契约 v1.8 · 默认 = 压缩 FFE / 记忆 LCR / 提取 user-constraint-extractive」。
  - 容器 `npm test` → **tests 184 · pass 184 · fail 0**；`npm run gate` → **PASS · unsettled=9 (max 9) · todo=3**。
  - 截图：本轮 `ego_screenshot` 两次 `Page.captureScreenshot` CDP 超时（未拿到 v1.8 新截图）；上一轮 v1.7 的 `tmp/sandbox-settings-extraction*.png` 仍在。DOM 文本即证据。
- Outcome: done（**未验证**：真实 desktop profile 安装 / `agent/disposed` 与 `memory_extract_now` 在真宿主的实机触发 / `afterSteps`·`afterCompressions` 的沙盒实机触发 / 沙盒里「不提取」radio 的点击保存；单测已覆盖这些逻辑）

## Close

**Gate**（2026-12-23 v1.8 收口）：

```
容器   npm test                                        exit 0 · tests 184 · pass 184 · fail 0
容器   npm run gate                                    exit 0 · PASS · unsettled=9 (max 9) · todo=3
longmemory 串行全量                                     tests 1446 · pass 1436 · fail 1（唯一失败：既有 contract-snapshot CRLF/LF golden）
容器   git log（v1.8）                                  37deb96 · d469157 · d7e11ed · 4c5d797 · 897c624 · 1b1a452 · b27f472 · cd8224f (+ 本收口 commit)
longmemory git log                                     62340b8（v1.8 对齐）· eddc3fa（v1.7-b 4b）
沙盒 verify（port 3100，重启加载 v1.8）                 contract 1.8 · memoryAuto afterTurns=1（仅沙盒调小）
  agent/turn-stopping 自动提取（第 1 轮）                ok:true · auto:true · reason:["turns"] · claims 1 · accepted 1 · written 1 · 41ms
  claim 文件                                            memory-context/claims/x-a6e33e392a104b34.json（rule · ep-7fcf4078 seq 9 · 逐字「提交前必须跑测试。」· scope w:c:/…/verify/workspace）
  第 2 轮（无约束）                                      claims 0 · accepted 0 · written 0 · claims 文件仍 1 个 · lastSeq 20→28 · sinceLast 全 0
  手动 extract:once --write（真实 02cd0466）             ok:true · claims 4 · accepted 4 · written 4 · 不传 scope 推 w:e:/Bireturn/dsh-bireturn-worker
  store.verify                                          ok:true · files 5 · errors 0 · claims 5
  设置页 DOM                                            两组（压缩 + 记忆组）· 3 个子块（压缩算法 / 记忆算法·读取 / 记忆提取·写入）· 不提取 radio · 自动写入记忆：开 · 距上次记忆写入 1 轮 / 0 步 / 0 次压缩 · 上次提取 … 4/4 · 64ms · 契约 v1.8
```

**Criteria**

| # | 判据 | 结果 | 证据（entry） |
|---|---|---|---|
| C1 | scope 契约：`contract/scope.mjs`、`SCOPE_KINDS`、`scope/format`、`CONTRACT_VERSION 1.8`、闭集 12 枚举 / 75 码、可见性表、坏 scopeKey → `scope/format` | ✅ | entry 2：`d7e11ed`；166 pass；gate PASS |
| C2 | conformance 按可见性：extraction `allowedScopes`、memory `isScopeVisible`、LCR/RPR 可见性；旧 `scope-leak` 仍红 | ✅ | entry 3：`4c5d797`；169 pass（`u:` 命中 ok、跨 `w:` 仍 leak、祖先可见） |
| C3 | `memory-auto` 纯策略：默认 10 / 100 / 5、validate、tick/due/reset、OR、0=关、失败不清零 | ✅ | entry 4：`897c624`；174 pass |
| C4 | 自动写入运行时：turn-stopping 增量、pre-step 步数、压缩计数、session-end、agent 工具、写库（longmemory store 注入/解析）、状态/幂等/失败不写/异常不破坏 | ✅ | entry 5：`1b1a452`；181 pass；entry 8 沙盒实机（自动 1 条 + 幂等 + store verify） |
| C5 | 默认选 UCE、设置页「记忆」两子块、`extract:once --write` + header.cwd 推 scope | ✅ | entry 6：`b27f472`；183 pass；entry 8 沙盒 DOM + `--write` 4 条 |
| C6 | longmemory 对齐：`./store` 导出、`allowedScopes` 含 `u:`、`isScopeVisible` 统一、测试 + 提交 | ✅ | entry 7：longmemory `62340b8`；相关 47+38 pass；串行全量 1446/1436/1（既有） |
| C7 | 收口/实机：文档同步、沙盒自动写入/幂等/手动 `--write`、两仓测试、gate PASS、台账 entries + Close | ✅ | entry 8（本段）：184 pass / gate PASS；DOM + store verify；README/contract/09/10 同步 |

**死路 / 边界（v1.8，都记了）**

1. **`extract:once` 旧 `--scope` 必填** → v1.8 从 `header.cwd` 推；但夹具/手工日志 header 没 cwd 时仍报缺（测试用 `scope:""` 证明了错误路径）；「没选 extraction」现在必须用**显式 `extraction:null`** 表示（缺字段 = 老配置 → 补默认 UCE）—— 多个旧测试因此改断言。
2. **`api.save` 会清掉顶层字段**（只写 `{version, selection}`）：沙盒实测此前保存后 `autoPolicy` 丢了 → 先读旧配置再合并，保留 `autoPolicy`/`memoryAuto`；`extraction:null` 落盘保留。
3. **沙盒没有长会话**：不靠聊天长出长会话 —— 把真实 415 事件日志复制进沙盒 home（上轮）/ 本轮发 2 条短消息验证自动；阈值在沙盒临时调成 `afterTurns:1`（只改沙盒 config，产品默认仍 10/100/5）；`extract:once --write` 把真实 02cd0466 日志的 4 条写进沙盒 store。
4. **沙盒截图 CDP 超时**：`ego_screenshot` 两次 `Page.captureScreenshot` 超时 → 本轮以 DOM 文本 + 文件读数为证（v1.7 截图在 `tmp/`；v1.8 新截图未拿到）。
5. **`walk.isScopeVisible` vs `inject-gate`**：原来故意不同（walk 更严）；v1.8 统一到闸 1 规则（`w:` 祖先可见）→ 改 `test/walk.test.mjs` 的旧差异断言。
6. **`u:` 晋升 claim 会被 Batch 4b 的严格相等误拒** → `extraction-gate` 传 `allowedScopes:[u:<user>]`；真实 longmemory 库没跑，但单测覆盖 `u:owner` 过 / `u:someoneelse` leak。

**未验证（不写成结论）**

- 真实 **desktop profile** 安装与运行（沙盒独立 home；本机 desktop profile 未装这两个插件）；沙盒 `memoryAuto` 调成 1 轮只是验证手段。
- longmemory **真实大库归档**（`summary.claimsGate.available===true` 的大规模耗时/误拒 0）未跑；只跑了夹具 + 8 条真实 claim claimsGate + 真实日志 `extract:once`/`--write`。
- `agent/disposed`（onSessionEnd）与 host 工具 `memory_extract_now` 的**真宿主实机触发**未验（单测有）；沙盒只验了 `agent/turn-stopping` 的自动触发、API、CLI。
- `afterSteps` / `afterCompressions` 的**沙盒实机**触发未单独做（单测有：100 步 / 5 压缩）。
- 沙盒设置页「不提取（关闭记忆写入）」radio 的**点击+保存**未在 GUI 里点（DOM 确认存在；API 单测覆盖 `extraction:null`）。
- longmemory 默认并发全量 flaky 的根因未查（以 `--test-concurrency=1` 串行读数为准）。
- `memoryAuto` 仅通过 config 文件编辑（没有设置页/inline 编辑 UI 显示 10/100/5 的可调控件，只有只读状态行）—— 调参目前是手改 `compress-memory-container.json`。

**Plan 怎么结束的**：8 条全 `[x]`，无 `[~]`、无 `[-]`。设计 → scope → conformance → 策略 → 运行时 → 默认/UI/命令 → longmemory 对齐 → 文档/沙盒收口，一步一 commit，全程 `npm test`/`npm run gate` 绿（longmemory 串行全量仅既有 `contract-snapshot` 1 fail）。

**下一轮入口**：① 在真实 desktop profile 里装上这两个插件、跑一次真归档 + 真 chat 触发（验 `agent/disposed`/工具/步数·压缩计数）；② 给 `memoryAuto` 加设置页可调（或至少说明手改 config）；③ 真实大库回填/耗时评估；④ 查 longmemory 默认并发全量 flaky。
