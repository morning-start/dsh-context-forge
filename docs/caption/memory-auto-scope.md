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
- [ ] 6. Batch 5 · 默认选 extraction（UCE）；设置页「记忆」两子块；`extract:once --write` + header.cwd 推 scope + 测试 | gate: 默认选 UCE；无配置也自动提取；`--write` 写库 | deps: 5
- [ ] 7. Batch 6 · longmemory：`./store` 导出；extraction-gate `allowedScopes`（含 u:）；`isScopeVisible` 统一；测试 + 提交 | gate: longmemory 相关测试绿 + 串行全量仅既有 `contract-snapshot` | deps: 2,3
- [ ] 8. Batch 7 · 文档同步 + 沙盒实机（自动写入/幂等/手动 --write）+ 台账 entries + `## Close` | gate: 沙盒读数 + 两仓测试 + `npm run gate` PASS | deps: 5,6,7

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
