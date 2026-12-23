# Caption: 项目改名 —— dsh-compress-memory-container → dsh-context-forge（包 @morning-start/dsh-context-forge，文件夹不改）

- Task: 用户 2026-12-23：「项目改成 dsh-context-forge（文件夹不改），包改成 @morning-start/dsh-context-forge 。」把身份标识（包名 / 行 id / Host name /
  客户端 loader id / 设置页 section id / API 路径 / 配置文件 / 状态目录 / digest source.kind / CSS 前缀 / schema $id）全部换成新名，
  仓库目录与历史记录不改；旧配置 / 旧状态 / 旧 digest 只做**一次性读取回退**，新写入一律新名。设计见 `docs/design/11-改名-context-forge.md`。
- Criteria:
  - C1 **身份**：`package.json name = @morning-start/dsh-context-forge`；`cordis.patch.yml` 行 `id: dsh-context-forge` / `name: '@morning-start/dsh-context-forge'`；Host `export const name = "dsh-context-forge"`；客户端 loader id = `@morning-start/dsh-context-forge`、`settings.section` id = `context-forge`；`API_PATH = "/context-forge/api"`；`schema.json $id` 新仓名；不再有旧名残留（除兼容常量 / 历史文档 / 未改的文件夹路径）。
  - C2 **digest source.kind**：新写 `dsh-context-forge`；`isDigestMessage` / `hasDigestMessage` 同时认旧值 `compress-memory-container`（老会话不被当普通消息、不重复压缩）。
  - C3 **落盘路径**：`plugin/paths.mjs` 唯一出口：配置 `context-forge.json`、状态目录 `context-forge/`（`auto/`、`memory-auto/`、`extract-last.json`）；`api.save` 写新文件并删旧文件；`reset` 新旧一起删。
  - C4 **一次性兼容**：旧配置 `compress-memory-container.json` 在新文件不存在时仍被 `readSavedSelection` / `readAutoPolicy` / `readSelection` / `readMemoryPolicy` 读到；旧状态文件（auto / memory-auto / extract-last）在新路径不存在时仍可读；新写入写新路径。
  - C5 **跨仓**：longmemory `extraction-gate.mjs` 默认 bare import 改 `@morning-start/dsh-context-forge/contract`（env 覆盖不变）；node_modules 链接改 `@morning-start/dsh-context-forge`；`archive-claims-gate` 等测试绿；longmemory 提交。
  - C6 **收口**：README / `docs/contract.md` 同步 + 改名横幅；历史 design 01–10 与 caption 台账不改；容器 `npm test` 全绿、`npm run gate` PASS；longmemory 串行全量只允许既有 `contract-snapshot` 1 fail；沙盒 `verify` 重新链接成新包名后实机：state 正常（catalog v1.8、三 section、memoryAuto / lastExtraction 从旧名读到）、保存迁移配置（新文件出现 / 旧文件删）、新一轮自动写入写进新状态目录；台账 `## Close`。
- Gate: `npm test && npm run gate`（每批另见条目）；longmemory `node --test --test-concurrency=1 "test/*.test.mjs"`（仅既有 1 fail）+ `node scripts/check.mjs`；沙盒实机读数。
- Flow: changing code
- Approved: 用户 2026-12-23：「项目改成 dsh-context-forge（文件夹不改），包改成 @morning-start/dsh-context-forge 。」

## Plan

- [x] 1. Batch 0 · 设计 11 + 本台账 | gate: 文档提交（entry 1）
- [x] 2. Batch 1 · 身份改名：package / cordis / index / client loader+section id / API 路径 / digest source kind / schema $id / 注释 + 测试 | gate: `npm test` 绿；旧值读兼容测试红绿 | deps: 1（entry 2）
- [x] 3. Batch 2 · `plugin/paths.mjs` + 配置/状态路径改新名 + 旧配置/旧状态一次性回退 + 迁移测试 | gate: 新旧路径测试、save 删旧配置、reset | deps: 2（entry 3）
- [x] 4. Batch 3 · 客户端 CSS / data 属性 / radio name `cmc-` → `forge-` + 客户端测试 | gate: client-smoke 绿 | deps: 2（entry 4）
- [x] 5. Batch 4 · longmemory 跨仓：bare import、注释、node_modules 链接、测试 + 提交 | gate: 相关测试绿 + 串行全量仅既有 1 fail | deps: 2（entry 5）
- [x] 6. Batch 5 · README / contract.md + 沙盒重新链接实机 + 终验 + Close | gate: 两仓绿 + 沙盒读数 + gate PASS | deps: 2,3,4,5（entry 6）

## Entries

## 1. Batch 0 · 设计 11 + 新台账

- Saw: 用户 2026-12-23 选了 `dsh-context-forge`（文件夹不改）并给了 scoped 包名 `@morning-start/dsh-context-forge`；兄弟插件 `dsh-context-lighten` 的包名是 `@morning-start/dsh-context-enhance`，行 id `dsh-context-enhance`、`name` 导出 `dsh-context-enhance`、客户端 loader id = 包名（scoped）、`settings.section` id 用短 id。全仓旧名引用约 130 处（代码 / 测试 / 文档）；配置与状态在沙盒 home 已有旧名落盘；longmemory 通过 bare import `dsh-compress-memory-container/contract` 引用本仓（node_modules 链接是目录名）。
- Decided: 写 `docs/design/11-改名-context-forge.md`：映射表 + 一次性兼容（配置文件 / 状态目录读回退、digest source.kind 双读、save 迁移删旧）+ 不动清单（文件夹、历史文档、memory-context、契约版本 1.8、设置页标题「压缩与记忆」）；6 批（0 文档 → 1 身份 → 2 路径 → 3 CSS → 4 longmemory → 5 文档+沙盒+Close）。
- Did: 新 `docs/design/11-改名-context-forge.md`；新台账 `docs/caption/rename-context-forge.md`。
- Evidence: 文件落盘（`wc -l` 见提交）；`git status --short` 只有这两个新文件。
- Outcome: done

## 2. Batch 1 · 身份改名（package / cordis / index / client / API 路径 / digest source.kind / schema）

- Saw: 兄弟插件约定：scoped 包名、行 id 去 scope 前缀、Host name = 行 id、客户端 loader id = 完整包名、设置页 section id 用短 id（`context-enhance`）；digest 的 `source.kind` 已落进真实会话日志（旧值 `compress-memory-container`）。
- Decided: 包名 `@morning-start/dsh-context-forge`；行 id / Host name `dsh-context-forge`；客户端 loader id = 包名、section id = `context-forge`；`API_PATH = /context-forge/api`；digest 新写 `DIGEST_SOURCE_KIND = dsh-context-forge`，新增 `LEGACY_DIGEST_SOURCE_KINDS = [compress-memory-container]`，`isDigestMessage` / `hasDigestMessage` 同时认旧值；`schema.json $id` 改新仓名。配置文件 / 状态目录留到 Batch 2。
- Did: 改 `package.json`（name + description）、`cordis.patch.yml`、`index.js`（name、effect 标签、注释）、`client.js`（loader id / API / section id）、`plugin/route.mjs`、`contract/digest-message.mjs`、`contract/schema.json`；改测试 `claims-gate`（自引用 `@morning-start/dsh-context-forge/contract`）、`client-smoke`、`host-entry`、`surface-range`；新 `test/rename.test.mjs`（2 条：身份常量 + digest 新旧值双读）。
- Evidence: `npm test` → **tests 186 · pass 186 · fail 0**（184→186）；`npm run gate` → **PASS · unsettled=9 (max 9) · todo=3**。
- Outcome: done

## 3. Batch 2 · 落盘路径改名（`plugin/paths.mjs`）+ 旧配置 / 旧状态一次性回退

- Saw: 配置文件路径散在 `api.mjs`（`CONFIG_BASENAME`）、`auto-hook.mjs`（两处 literal）、`memory-auto.mjs`（`CONFIG_BASENAME`）；状态目录 literal 在 `auto-state.mjs` / `memory-auto.mjs` / `extract-once.mjs`；沙盒 home 里旧名配置（含 `memoryAuto.afterTurns:1`）与旧状态还在。
- Decided: 新 `plugin/paths.mjs` 做唯一出口：`CONFIG_BASENAME = context-forge.json`、`STATE_DIRNAME = context-forge`、`configPath` / `legacyConfigPath` / `statePath` / `legacyStatePath` / `readConfigObject` / `readStateText`，以及 `PROJECT_NAME = dsh-context-forge` / `PACKAGE_NAME` / `LEGACY_*` 常量。回退规则：**只有新路径不存在（ENOENT）才读旧名**；新文件存在但坏 JSON → 当没有配置（不再看旧文件）。`api.save` 写新文件成功后删旧配置（迁移）；`reset` 新旧一起删；状态只回退读、新写入落新目录（旧文件留在原地）。
- Did: 新 `plugin/paths.mjs`；改 `plugin/api.mjs`（`selectionPath` → `configPath`、`readSavedSelection` → `readConfigObject`、save 合并旧配置并删旧文件、reset 删新旧）、`plugin/auto-hook.mjs`（`readAutoPolicy` / `readSelection` 走 `readConfigObject`）、`plugin/memory-auto.mjs`（`memoryAutoDir` / `loadMemoryAutoState` / `readMemoryPolicy`）、`plugin/auto-state.mjs`（`autoStateDir` / `loadAutoState` → `readStateText`）、`plugin/extract-once.mjs`（`lastExtractionPath` / `readLastExtraction`）；注释同步（`contract/memory-auto.mjs`、`scripts/extract-once.mjs`）；测试 config 字面量 `compress-memory-container.json` → `context-forge.json`（auto-hook 5、extract-once 1、memory-auto-hook 1、plugin-api 1）；`test/rename.test.mjs` 追加 3 条（旧配置读回退 + 新文件优先 + 坏新文件；save 迁移删旧 / 保留字段 / reset；旧状态目录三件套回退 + 新写入落新目录）。
- Evidence: `npm test` → **tests 189 · pass 189 · fail 0**（186→189）；`npm run gate` → **PASS · unsettled=9 (max 9) · todo=3**。非文档 / 非测试代码里旧名只剩：兼容常量、注释里的旧名说明、`.dsh-sandbox.json` 的文件夹路径（不改）。
- Outcome: done

## 4. Batch 3 · 客户端前缀 `cmc-` → `forge-`

- Saw: `client.js` 里 CSS 类名、`data-cmc-*` 数据属性、radio name 共 77 处带 `cmc-` 前缀；`test/client-smoke.test.mjs` 断言渲染产物含 `cmc-empty`。
- Decided: 前缀统一换成 `forge-`（`.forge-root` / `data-forge-memory-auto` / `data-forge-section` / `forge-extraction` radio name …）；测试临时目录前缀 `cmc-*` 只是测试卫生，不属于对外标识，不改。
- Did: `client.js` 全量 `cmc-` → `forge-`（77 处）；`test/client-smoke.test.mjs` 的 needle 改 `forge-empty`。
- Evidence: `npm test` → **tests 189 · pass 189 · fail 0**；`npm run gate` → **PASS · unsettled=9 (max 9) · todo=3**；`grep -rn "cmc-" client.js test/*.mjs`（除临时目录前缀）无输出。
- Outcome: done

## 5. Batch 4 · longmemory 跨仓对齐（新包名 `@morning-start/dsh-context-forge/contract`）

- Saw: longmemory `src/rooms/extraction-gate.mjs` 的默认 bare import 仍是旧包名 `dsh-compress-memory-container/contract`；`node_modules` 里是指向容器仓的旧名 junction；环境变量覆盖叫 `CMC_CONTRACT_MODULE`（longmemory 自己的接口）。
- Decided: 默认 bare import 改 `@morning-start/dsh-context-forge/contract`；`CMC_CONTRACT_MODULE` 环境变量名保留不动（不属本次改名范围）；本地 `node_modules` 换成 `@morning-start/dsh-context-forge` junction（gitignored，只为本地能解析）。
- Did: 改 `src/rooms/extraction-gate.mjs`（头注释 + 默认 target）、`scripts/archive.mjs` 注释、`test/archive-claims-gate.test.mjs` 注释；删旧 junction、建 `node_modules/@morning-start/dsh-context-forge` junction。
- Evidence: `node --test --test-concurrency=1 test/archive-claims-gate.test.mjs test/walk.test.mjs` → **47 pass · 0 fail · 0 skipped**（真闸分支跑了）；`node scripts/check.mjs` → **PASS**；串行全量 → **tests 1446 · pass 1436 · fail 1（既有 contract-snapshot）· skipped 9**；longmemory commit `999e154`；`git status` 干净。
- Outcome: done

## 6. Batch 5 · 文档同步 + 沙盒重新链接实机 + 终验 + Close

- Saw: README / `docs/contract.md` 仍写旧包名 / 旧 API / 旧路径；沙盒 `verify` 的 profile 依赖名与 bundles 还是 `dsh-compress-memory-container`（重启后不会加载新包）；实机打开设置页发现 footer 还写着「选择写入 compress-memory-container.json」（`client.js` 里漏改的字符串，单测没断言它）。
- Decided: README 顶部加改名横幅（旧名只出现在横幅 / 历史记录）+ 全文换新名 + 测试数 189；`docs/contract.md` 标题 / 引用 / 路径 / 说明同步；历史 design 01–10 与 caption 台账不改写（新台账 + design 11 记改名）；`client.js` footer 改 `context-forge.json` 并在 `test/rename.test.mjs` 加「client 不残留旧名」守卫；沙盒用 `dsh plugin --profile sb-verify remove dsh-compress-memory-container` + `add link:<容器仓>` 正规重装（不手改 profile），删掉旧 node_modules 残余 symlink，`dsh_sandbox start` 重启。
- Did: 改 `README.md`、`docs/contract.md`、`client.js`（footer）、`test/rename.test.mjs`（+1 守卫）；沙盒 profile 重装为新包；本台账。
- Evidence:
  - 容器 `npm test` → **tests 189 · pass 189 · fail 0**；`npm run gate` → **PASS · unsettled=9 (max 9) · todo=3**；longmemory `archive-claims-gate` 6 pass / 0 skipped。
  - 沙盒重启（pid 39440，port 3100，DSH 0.3.0-rc.4，`verify`）后 `POST /context-forge/api {action:"state"}` → 200：`catalog.contractVersion "1.8"`、sections `compression,memory,extraction`、`selection {FFE,LCR,UCE}`、`saved true`；`memoryAuto = {enabled:true, afterTurns:1, afterSteps:0, afterCompressions:0, afterMinutes:0, onSessionEnd:true, onAgentCall:true}`（**从旧名配置回退读到**）；`lastExtraction {ok:true, sessionId:02cd0466…, accepted:4, written:4}`（**从旧名 extract-last 回退读到**）；旧路径 `POST /compress-memory-container/api` → 405。
  - 通过新 API `save` 一次 → 沙盒 home 出现 `context-forge.json`（selection + `memoryAuto.afterTurns:1` 保留），旧的 `compress-memory-container.json` 被删；旧状态目录 `compress-memory-container/` 仍在（只读回退）。
  - 设置页实开（ego 浏览器）：`.forge-panel` 渲染、`.forge-group` 1、`[data-forge-section]` 3（compression/memory/extraction）、checked = FFE/LCR/UCE、`input[type=radio][value=""]`「不提取」存在；自动写入行「自动写入记忆：开 · 距上次记忆写入 1 轮 / 0 步 / 0 次压缩（任一达到即触发）」；「上次提取：user-constraint-extractive · accepted 4/4 · 64ms」；footer「契约 v1.8 · … · 选择写入 context-forge.json」；computed style：`.forge-root` 13px / `.forge-lead` opacity .78 / `.forge-card` radius 10px；`[class*="cmc-"]` 节点 0。
  - 在会话里发「以后回答都用简体中文，不要用英文。请只回复两个字：明白」→ 模型回复后自动触发（`afterTurns:1` 来自迁移后的新配置）：新 `context-forge/memory-auto/session-7fcf4078-….json` = `{lastSeq:40, sinceLast:{turns:0,steps:0,compressions:0}}`（旧文件仍 lastSeq 28 未被改写）；新 `context-forge/extract-last.json` = `{ok:true, provider:"user-constraint-extractive", episode:"ep-7fcf4078", scopeKey:"w:c:/…/verify/workspace", claims:1, accepted:1, written:1, errors:[], reason:["turns"], auto:true}`；新 claim `memory-context/claims/x-6dd02d9e736cb185.json`（`rule`，text「以后回答都用简体中文，不要用英文。」，support seq 35）；store `verify()` → `{ok:true, files:6, claims:6, errors:[]}`。
  - 截图：`ego_screenshot` 再次 `Page.captureScreenshot` CDP 超时 → 未拿到新截图，以 DOM 文本 + computed style + 文件读数为证。
- Outcome: done

**未验证 / 不做（如实记）**

- 真实 desktop profile 安装与运行：仍未做（沙盒 `verify` 独立 home；沙盒 `memoryAuto.afterTurns` 临时为 1 只用于触发验证，产品默认仍 10 轮 / 100 步 / 5 次压缩）。
- 本仓没有 git remote，也没有 npm 发布：`@morning-start/dsh-context-forge` 只在本地 package.json 与沙盒 profile 生效；发布 / GitHub 改名 / `npm pack` 未做。
- 历史设计文档（01–10）与历史 caption 台账保留旧名（按设计不改写）；只用 README 横幅 + design 11 + 本台账说明。
- 沙盒旧状态目录 `compress-memory-container/`（auto / memory-auto / extract-last 旧文件）保留未删；新写入全在 `context-forge/`。真实老用户若有多个会话的旧 `auto` 状态，会在下次写入时自然迁到新目录（读旧写新）。
- 新截图为空（CDP 超时）；`memoryAuto` 阈值仍只能手改 `context-forge.json`。

## Close

- Plan 6/6 全 `[x]`。容器提交：`c228b2b`（Batch 0 设计+台账）→ `f36fbb8`（Batch 1 身份）→ `0a53818`（Batch 2 路径 + 兼容）→ `29b2664`（Batch 3 前缀）→ 本次（Batch 5 文档 + 实机 + Close）；longmemory 提交：`999e154`（Batch 4）。
- 读数：容器 `npm test` 189/189、`npm run gate` PASS（unsettled=9 max 9, todo=3）；longmemory 串行全量 1446 / 1436 pass / 1 fail（既有 contract-snapshot）/ 9 skipped；沙盒 `verify` 新 API 200、旧配置/旧状态回退读到、save 迁移删旧、UI 新前缀渲染、自动写入 1 条落新状态目录、store verify 6/6。
