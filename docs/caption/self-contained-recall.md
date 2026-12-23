# Caption: 自包含 claim store + 召回注入（v1.9）—— A 真机冒烟 & B 读侧接线

- Task: 用户 2026-12-23「开始吧，先把AB修了」→ 选「改成自包含：context-forge 自带 store 读写 + 召回注入」。设计 `docs/design/12-自包含与召回注入.md`。
- Criteria:
  - C1 **写库自包含**：`plugin/claim-store.mjs`（`createClaimStore` / `readClaimsFromStore`）与 longmemory `memory-context` 布局同格式（claims JSON 深排序 + `_store`、journal、manifest + checksums、空 ENTRY_KINDS 目录）；`plugin/memory-store.mjs` 默认用内置 store（`resolveMemoryStore({env:{}})` → `source:"builtin"`），不再依赖 `dsh-gokifu-longmemory` 包；`LONGMEMORY_STORE_MODULE` 显式覆盖仍可失败为 `available:false`；longmemory 的 `verify/list` 能读同库（交叉验证）。
  - C2 **召回注入**：`plugin/recall-inject.mjs` 在 `agent/pre-step` 用 `selection.memory` 的选中算法（LCR / RPR）召回 `<home>/memory-context` 的 claims → 命中过 `isScopeVisible`、`validateRecall`、预算（300 tokens / 5 条）→ 追加带出处的 user 消息（`source:{kind:"dsh-context-forge", form:"recall", claimIds,…}`）到 `decision.messages` 的本步 claimed 之后；每会话同一 claim 只注入一次（`<home>/context-forge/recall/<sid>.json`）；`recall` 配置默认 `{enabled:true,budgetTokens:300,limit:5,perClaimOnce:true}`；no-cwd/no-store/无命中/异常 → 原样返回 decision。
  - C3 **可观测**：`recall-last.json`；`state` 增 `recall` / `lastRecall`；设置页两行（自动召回 / 上次召回）。
  - C4 **门禁**：`npm test` 198 pass / 0 fail；`npm run gate` PASS；`contract/wiring.json` memory callers 0→1。
  - C5 **真机（A）**：真实 desktop profile 从 npm 装 `@morning-start/dsh-context-forge@0.1.0`（registry）→ `application: applied`；`state` 200 / contract 1.8；真实 GUI 设置页渲染；真实会话 10 轮触发自动提取（`extract-last` ok:false claims 1 accepted 1 written 0 storeAvailable:false error `Cannot find package 'dsh-gokifu-longmemory'`）→ 实证「只装本包写不进去」。
  - C6 **真机（A+B 修好）**：发布 0.1.1 并升级 desktop profile 后，真实会话第 N 轮自动写入成功（`written≥1`、`<home>/memory-context/claims/x-*.json` 出现、verify ok、状态清零前移）；新消息触发召回注入（`recall-last.json` hits≥1；session 事件里出现 `source.form:"recall"` 的消息），模型回答体现记住了「提交前必须跑测试」。
- Gate: `npm test && npm run gate`；真机：实文件 + `extract-last.json` + `recall-last.json` + session 事件。
- Flow: changing code
- Approved: 用户 2026-12-23 选择「改成自包含：context-forge 自带 store 读写 + 召回注入」；A 的 autoPolicy 保险阀 `enabled:false` 保留。

## Plan

- [x] 1. `plugin/claim-store.mjs`（内置 store：createClaimStore/readClaimsFromStore/encodeId）+ `test/claim-store.test.mjs`；longmemory `verify/list` 交叉验证
- [x] 2. `plugin/memory-store.mjs` 默认内置 store（保留 `LONGMEMORY_STORE_MODULE` 覆盖）+ 更新 memory-auto-hook 测试
- [x] 3. `plugin/recall-inject.mjs`（pre-step 召回注入）+ `test/recall-inject.test.mjs`
- [x] 4. `index.js` 挂 pre-step；`plugin/api.mjs` state 增 `recall`/`lastRecall`；`client.js` 两行状态 + lead；`contract/wiring.json` memory callers 1；`npm test` 198 / `npm run gate` PASS
- [x] 5. 版本 0.1.1 发布（npm WebAuthn OTP）→ 真实 desktop profile `install_bundle` 升级 → 真机会话验证写库与召回
- [x] 6. 文档（README/design 12）+ 台账 entries + `## Close`；提交

## Entries

## 1. A：真实 desktop profile 冒烟（0.1.0）

- Saw: desktop profile 依赖里有 `dsh-gokifu-compact@1.21.1`（自己挂 `agent/pre-step` 做 replace），没有 `@morning-start/dsh-context-forge`、没有 `dsh-gokifu-longmemory`；`~/.dsh/memory-context` 不存在；`index.js` 没有召回注入（只有压缩/自动提取/工具）。
- Did: 备份 `~/.dsh/profiles/desktop/{package.json,cordis.patch.yml,cordis.yml,pnpm-lock.yaml}` → `~/.dsh/backups/ab-smoke-20261223-205040/`；预写 `~/.dsh/context-forge.json`（`autoPolicy` = DEFAULT 且 `enabled:false` 保险阀；`memoryAuto` 默认 10/100/5；selection FFE/LCR/UCE）；`plugin_manager install_bundle @morning-start/dsh-context-forge@0.1.0` registry.npmjs.org。
- Evidence: install → `application:"applied"`, version 0.1.0, warnings[]；profile dep `0.1.0` + bundles 含之；`POST http://127.0.0.1:49922/context-forge/api {action:"state"}`（ego 已登录页面内 fetch）→ 200，`contractVersion:1.8`、selection FFE/LCR/UCE saved:true、`memoryAuto:{enabled:true,afterTurns:10,afterSteps:100,afterCompressions:5,…}`；真实 desktop GUI 设置页 DOM：`hasForge:true`，legend「自动写入记忆：开 · 距上次记忆写入 10 轮 / 100 步 / 5 次压缩（任一达到即触发）」「压缩算法」「记忆算法 · 读取（召回）」「记忆提取 · 写入（提取）」「契约 v1.8 …」，groups 1 / sections 3，radios FFE checked、LCR checked、extraction off unchecked、UCE checked；本会话 memory-auto state steps 27→74（pre-step 钩子在真宿主计数）。
- 真会话触发：ego 浏览器新建会话 `session-fc5d77df-e819-4df9-a7d3-ea8b8d9e91b1`（cwd = 本仓，scope `w:e:/Workplace/extension/dsh/dsh-compress-memory-container`）→ 发「提交前必须跑测试。请只回复两个字：收到」（模型回「收到」）+ 9 次「请只回复一个字：好」（模型回「好」）；每次读 `~/.dsh/context-forge/memory-auto/session-fc5d77df….json` 确认 turns 1→10；第 10 轮后 `~/.dsh/context-forge/extract-last.json` = `{ok:false, provider:"user-constraint-extractive", sessionId:"session-fc5d77df…", episode:"ep-fc5d77df", scopeKey:"w:e:/Workplace/extension/dsh/dsh-compress-memory-container", limit:12, claims:1, accepted:1, written:0, errors:[], error:"Cannot find package 'dsh-gokifu-longmemory' imported from C:\\Users\\Hanes\\.dsh\\profiles\\desktop\\node_modules\\@morning-start\\dsh-context-forge\\plugin\\memory-store.mjs", storeAvailable:false, reason:["turns"], auto:true, elapsedMs:14}`；state `{lastSeq:null, sinceLast:{turns:10,steps:10,compressions:0}}`；`~/.dsh/memory-context` 未创建。
- Outcome: A 的「加载/设置页/触发/过检」成立；「写库」失败，根因 = 只装本包时 longmemory 不可解析。尝试 `plugin_manager install_bundle E:\Workplace\providers-aaaa\dsh-GOkifu-longmemory` → 被拒：「Refusing to install a plugin under development into this environment… set DSH_ALLOW_LOCAL_PLUGIN_INSTALL=1 and restart」；longmemory 不在 npm（registry 404）；`engines.dsh: ">=0.2.2-rc.1 <0.3.0-0"` 不含当前 0.3.0-rc.4。→ 用户选「自包含」。

## 2. 内置 claim store（Batch 1–2）

- Saw: `plugin/memory-store.mjs` 的 `resolveMemoryStore` 默认 `import("dsh-gokifu-longmemory/store")`；longmemory `persist.mjs` 2266 行、依赖 walkbundle/claim；`claims-from-store` 只读 `<store>/claims/*.json`。产出样例（沙盒 verify home）：claims/x-*.json + `_store`、journal/archive.jsonl、manifest.json（version/schemaVersion/schema/user/createdAt/updatedAt/pathPolicy/counts/files/bytes/checksums）、其余 ENTRY_KINDS 空目录。
- Did: 新 `plugin/claim-store.mjs`：`createClaimStore({root,user,now})` → `{root,user,ensureDirs,putMany,writeManifest,verify,list,get}`；`readClaimsFromStore(root)`；`encodeId/decodeId`（与 longmemory 同算法）；`stableText/canonicalJson/sha256`；`sameContent` 忽略 `_store`；journal 批次末 flush+fsync；manifest 无变更不重写；verify 检查 manifest、逐文件 checksum、counts、files、claim JSON/id。改 `plugin/memory-store.mjs`：默认返回 `{ok:true, createStore:createClaimStore, source:"builtin"}`；`LONGMEMORY_STORE_MODULE` 仍走动态 import（失败 → available:false）。新 `test/claim-store.test.mjs` 4 条；改 `test/memory-auto-hook.test.mjs` 真库用例（不再 skip；`resolveMemoryStore({env:{}}).source==="builtin"`；longmemory verify/list 交叉验证可选用例）。
- Evidence: `node --test test/claim-store.test.mjs test/memory-auto-hook.test.mjs` → tests 12 / pass 12；探针（临时库）：put1 written 1 → put2 written 0 unchanged 1 → manifest 只首次 changed → verify `{ok:true, errors:[], files:1, claims:1}`；longmemory `createStore({root}).verify()` → ok:true errors:[]；longmemory `list('claims')` 1 条 ok。
- Outcome: done

## 3. 召回注入（Batch 3–4）

- Saw: 设置页「记忆算法 · 读取（召回）」只被 CLI `algo:recall`/测试用；`index.js` 无召回；`contract/wiring.json` capability.memory.callers=0（门禁因此提示）。`validateRecall` 要求 hits[].claimId/kind/score/text/cite{episode:"ep-…",seq,quote}；算法 registry.select("memory", id) 返回 provider（`.run`）；`agent/pre-step` 的 decision.messages 是本步认领消息，宿主 append 成 user/message（digest 同构；longmemory `insertAfterClaimed` 先例）。
- Did: 新 `plugin/recall-inject.mjs`：`DEFAULT_RECALL_POLICY` / `normalizeRecallPolicy` / `readRecallPolicy`、`recallStatePath` / `loadRecallState` / `saveRecallState`、`readLastRecall`、`lastUserQuery`、`recallOnce`、`renderRecallText`、`buildRecallMessage`、`insertAfterClaimed`、`createRecallInjector`。`index.js` 导入并 `attach("agent/pre-step", recallInjector)`；`plugin/api.mjs` stateResponse 增 `recall` 与 `lastRecall`；`client.js` 顶部加 `data-forge-recall` / `data-forge-last="recall"` 两行与 lead 文案；`contract/wiring.json` memory callers 0→1。新 `test/recall-inject.test.mjs` 5 条。
- Evidence: `node --test test/recall-inject.test.mjs` → 5 pass（含 LCR 命中 rule、跨 scope 不可见、u: 可见、invalidated 不召回、预算内、source.form recall、第二次不重复、perClaimOnce:false 再注入、RPR 也能召回、no-scope/no-store/disabled 透传、next() 抛错上抛、buildRecallMessage claimIds）。全量 `npm test` → **tests 198 · pass 198 · fail 0**；`npm run gate` → **PASS · unsettled=9 (max 9) · todo=3**（E 段 memory providers=2 callers=1 与 wiring.json 一致）。
- Outcome: done（逻辑层）；真机见 entry 5。

## 4. 文档与版本

- Did: README 新增 v1.9 一节（自包含 store + 召回注入 + wiring memory callers 1）并把测试数改 198；`docs/design/12-自包含与召回注入.md`（真机读数、为什么不能装 longmemory、D-120/121/122、分批、不做）；package.json version 0.1.0 → 0.1.1；本台账。
- Outcome: done（文档）；发布见 entry 5。

## 5. 发布 0.1.1 → 真实 desktop profile 升级 → **自动写库在真机成功**

- Did: `npm publish --registry=https://registry.npmjs.org --access public --provenance=false --json` → EOTP；用 error.authUrl 在默认浏览器打开授权页（用户安全密钥确认）→ 轮询 doneUrl 9 次拿到 16 位 OTP 票据 → 带 `--otp` 重发 publish → exit 0（PUT 202）。await registry 版本端点（约 36s 后 200）：`0.1.1`，tarball `dsh-context-forge-0.1.1.tgz`，shasum `65f709a6e6b6ae0bf2c9e217634c8542f0ddb373`。desktop profile：`plugin_manager install_bundle @morning-start/dsh-context-forge@0.1.1` → `already-installed`（同包旧版本）→ `remove_bundle @morning-start/dsh-context-forge`（applied）→ 再 `install_bundle …@0.1.1` → `application:"applied"`、version 0.1.1、warnings []。profile `node_modules/@morning-start/dsh-context-forge/package.json` = 0.1.1，`plugin/claim-store.mjs`、`plugin/recall-inject.mjs` 存在。
- Evidence（升级后、真机）：
  - ego 页面（已登录 desktop host）`POST /context-forge/api {action:"state"}` → 200：`version 1.8`、`recall:{enabled:true,budgetTokens:300,limit:5,perClaimOnce:true}`、`memoryAuto` 默认 10/100/5；`lastRecall` 已有一条真机记录：`{ok:false, skipped:"no-store", query:"参考这个文档…", scopeKey:"w:e:/Workplace/extension/dsh/dsh-factory", sessionId:"session-02540b00-…", hits:0, elapsedMs:1}` —— **召回钩子已在真宿主跑了**（另一个 dsh-factory 会话），当时库还没建 → no-store（也证明「lastRecall 是全局最后一条」）。
  - 测试会话 `session-fc5d77df…`（之前 turns=10、lastSeq=null）：升级后再发「请只回复一个字：好」→ turn-stopping 触发 → `~/.dsh/context-forge/extract-last.json` = `{ok:true, provider:"user-constraint-extractive", episode:"ep-fc5d77df", scopeKey:"w:e:/Workplace/extension/dsh/dsh-compress-memory-container", claims:1, accepted:1, written:1, errors:[], reason:["turns"], auto:true, elapsedMs:32}`；`memory-auto/session-fc5d77df….json` = `{lastSeq:114, sinceLast:{0,0,0}, lastRunAt:1798032240943}`（成功：清零+前移）；`~/.dsh/memory-context/claims/x-cb895b2b97aef070.json` = `{kind:"rule", scopeKey:"w:e:/Workplace/extension/dsh/dsh-compress-memory-container", state:"observed", text:"提交前必须跑测试。", support:[{episode:"ep-fc5d77df", quote:"提交前必须跑测试。", seq:9}]}`；`manifest.json` = `{version:1, schemaVersion:1, schema:"dsh-kifuin/memory-store@1", user:"owner", counts.claims:1, files:1, bytes:398, checksums:{"claims/x-cb895b2b97aef070.json":"4cfcb90f…"}, createdAt/updatedAt:1798032240918}` —— **A+B 的写路径在真实 profile 成立**（不再依赖 longmemory 包）。
- Outcome: 写库真机打通；**召回注入的真机「命中→模型看见」还在验**（下一句新会话）；设置页 UI 被用户纠偏见 entry 6。

## 6. 用户纠正（D-123）：设置页不要状态面板；信息归属

- Saw: 用户截图设置页顶部（lead 改文案 + 自动写入记忆 + 自动召回 + 上次召回 + 上次提取），说「你怎么开始把 UI 面板也做上去了？这个信息展示面板不要放在设置上面。你这个信息是全局性质的信息，还是某个会话或者某个工作区的信息呢？」
- Decided/承认：UI 变更是我未要求的自加（可观测目的）；且把全局策略与会话级结果混着放。回退：`client.js` 移除顶部**整块**状态行（自动写入记忆 / 自动召回 / 上次召回 / 上次提取）并恢复 v1.8 原 lead 文案——设置页只留设置；`state` API 的 `recall`/`lastRecall`/`memoryAuto`/`lastExtraction` 保留供诊断。归属写进 design 12 §6 + README：policy 全局（`context-forge.json`）；计数/游标/已注入 = 每会话（`memory-auto/<sid>` / `recall/<sid>` / `auto/<sid>`）；claim 库全局一份、scopeKey 是工作区/全局归属；`extract-last.json` / `recall-last.json` 是全局 last-writer-wins 的"上次运行结果"（谁最后跑谁覆盖），不代表某会话/工作区，不展示。
- Did: 改 `client.js`、`README.md`、`docs/design/12-自包含与召回注入.md`（§6 D-123）；版本 0.1.2（发布/升级验证见下）。
- Evidence: `npm test` → tests 198 pass / fail 0。
- Outcome: 代码回退完成；发布/升级后 DOM 复核待补。

## 7. 0.1.2 发布、desktop 升级、UI DOM 复核（D-123 真机）

- Did: `npm publish` 0.1.2（同样 EOTP → authUrl 默认浏览器 → 5 次轮询拿 16 位 OTP → `--otp` 发布 exit 0）→ registry 版本端点 0.1.2 在约 204s 后 200，shasum `416f0144df0ef8d4b114813c97b2e2e2d5a8de9f`；desktop profile `remove_bundle @morning-start/dsh-context-forge`（0.1.1）→ `install_bundle …@0.1.2`（registry.npmjs.org）→ `application:"applied"`, version 0.1.2；ego 页面 reload → 账号菜单 → 设置 → 压缩与记忆。
- Evidence（DOM）：`forgeLead:true`、`leadOld:true`、`leadNew:false`、`autoWrite:false`、`autoRecall:false`、`lastRecall:false`、`lastExtract:false`、`forgeSection:true`、`sections:3`、radios = FFE checked / UCF false / LCR checked / RPR false / extraction "" false / UCE checked、`[data-forge-last],[data-forge-memory-auto],[data-forge-recall]` 元素数 **0** —— 设置页只剩设置，状态行已消失。
- Outcome: done

## 8. **召回注入真机闭环（B）**

- Did: 在 ego 浏览器新建会话（GUI「新建会话」→ 真实 host 分配 `session-30360c6a-4a59-47ac-9953-82dfe5b6322e`，cwd = 本仓），发「提交前必须做什么？请只回答一句话。」→ 等模型回复；读 `~/.dsh/context-forge/recall-last.json`；解压读新会话日志 `~/.dsh/sessions/--E-Workplace-extension-dsh-dsh-compress-memory-container--/session-30360c6a-…/session.v4.jsonl.zstd`。
- Evidence:
  - `recall-last.json` = `{ok:true, skipped:null, error:null, algorithm:"lexical-claim-recall", query:"提交前必须做什么？请只回答一句话。", scopeKey:"w:e:/Workplace/extension/dsh/dsh-compress-memory-container", sessionId:"session-30360c6a-…", totalClaims:1, candidates:1, hits:1, claimIds:["x-cb895b2b97aef070"], tokensEstimate:14, budgetTokens:300, elapsedMs:1, at:1798032881113}`。
  - 新会话日志（22 行，decompress 后 335941 字符）含 `user/message` **seq 10**，`data.source = {kind:"dsh-context-forge", form:"recall", algorithm:"lexical-claim-recall", algorithmVersion:1, scopeKey:"w:e:/Workplace/extension/dsh/dsh-compress-memory-container", claimIds:["x-cb895b2b97aef070"], tokensEstimate:14}`，`surfaceOp:"append"`；正文 = `[context-forge · 长期记忆召回 · lexical-claim-recall v1 · scope=w:e:/…]\n下面是从以前会话里记下的长期记忆（每条带出处，仅作参考；与当前用户消息冲突时以当前消息为准）：\n- [rule] 提交前必须跑测试。 — (ep-fc5d77df seq 9)`。
  - 模型回复：「**提交前必须运行测试。**」（界面显示「已完成，用时 4秒」）—— 新会话里没有旧上下文，只能来自召回注入。
- Outcome: **A（真实 profile 加载/设置页/自动提取/自动写库）+ B（召回注入）真机成立**。遗留：① 测试产物：真实库里 1 条我测试写进去的 claim `x-cb895b2b97aef070`（「提交前必须跑测试。」）与两个测试会话（`fc5d77df…` 写库测试、`30360c6a…` 召回测试）仍在；② `~/.dsh/context-forge.json` 的 `autoPolicy.enabled=false`（保险阀，未测与 compact 同开的共存）；③ 真机未单独验 afterSteps/afterCompressions/agent-disposed/tool；④ 无记忆管理 UI。

## Close

**Gate**（2026-12-23，v1.9.1）：

```
容器   npm test                         → tests 198 · pass 198 · fail 0
容器   npm run gate                     → PASS · unsettled=9 (max 9) · todo=3（E 段 memory providers=2 callers=1）
npm    @morning-start/dsh-context-forge  → 0.1.1（shasum 65f709a6…）、0.1.2（shasum 416f0144…）registry 200
desktop profile                         → 0.1.2 installed（application applied）
真机 A（写）                            → 第 10 轮后 extract-last ok:true, claims 1, accepted 1, written 1, reason ["turns"], auto true, 32ms
                                          → memory-context/claims/x-cb895b2b97aef070.json（rule，逐字「提交前必须跑测试。」，ep-fc5d77df seq 9，scope w:e:/Workplace/…）
                                          → memory-auto/session-fc5d77df…：lastSeq 114，sinceLast 全 0
真机 B（读）                            → 新会话提问 → recall-last hits 1（claimIds [x-cb895b2b97aef070]，tokens 14/300，1ms）
                                          → 新会话 seq 10 user/message：source {kind:"dsh-context-forge", form:"recall", algorithm:"lexical-claim-recall", claimIds:[…]}
                                          → 新会话模型答「提交前必须运行测试。」
真机 UI（0.1.2 reload 后）               → 设置页 3 子块、radio 正确；状态行 0（lead 恢复旧文案；无 [data-forge-last] 等）
```

**Criteria**：C1 ✅（内置 store + longmemory 交叉验证）；C2 ✅（单测 + 真机召回）；C3 ✅（recall-last / state.recall / lastRecall；设置页按 D-123 不展示）；C4 ✅（198 pass / gate PASS）；C5 ✅（0.1.0 真机触发 + 失败证据）；C6 ✅（0.1.1 写成功 + 0.1.2 升级后新会话召回命中；模型答出）；D-123 ✅（整块状态行移除、DOM 复核）。

**Commits**：`1a0b94b`（v1.9 自包含 + 召回注入）、`aa68417`（D-123 设置页不展示状态 + 归属说明 + 0.1.2）、本收口 commit。发布：npm `0.1.1`、`0.1.2`。

**未做 / 遗留**：
1. 真实库里留了 1 条测试 claim（`x-cb895b2b97aef070`）与两个测试会话（`fc5d77df…`、`30360c6a…`）；要清理需要另行处理（不擅自删用户 home 状态）。
2. `~/.dsh/context-forge.json`：`autoPolicy.enabled=false`（保险阀；与已装 `dsh-gokifu-compact@1.21.1` 同时开自动压缩的共存 **未测**）；`memoryAuto` = 10/100/5、`recall` 默认（未写进 config，走默认值）、selection FFE/LCR/UCE。
3. 真机未单独验：`afterSteps` / `afterCompressions` 触发、`agent/disposed`、`memory_extract_now` 工具、GUI 里点「不提取」保存；单测有。
4. 无记忆管理 UI（列表/删除/阈值控件）；`memoryAuto`/`recall` 策略只能改 `~/.dsh/context-forge.json`。
5. `dsh-gokifu-longmemory` 仍未安装/未升级 engines；本包已不依赖它；其自身并发 flaky / contract-snapshot 仍未修。
6. 本轮 `npm publish` 需要用户两次安全密钥确认（0.1.1、0.1.2）；Trusted Publisher / CI 发版仍未配。
