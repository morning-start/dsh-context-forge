# Caption: 沙盒 DSH 实机验证 —— 设置页 + agent/pre-step 自动压缩（第十二轮）

- Task: 在**独立沙盒 DSH 0.3.0-rc.4**（`dsh_sandbox` name=`verify`，port 3100，独立 DSH_HOME）里把插件真正加载起来：
  设置页「压缩与记忆」点一遍并保存；开 `autoPolicy` 发消息，看 `agent/pre-step` 钩子在真实会话里跑不跑；
  最后把实机暴露的适配错误改掉、单测补齐、回归全绿。
- Criteria:
  - C1 沙盒能起、客户端模块进了 `__DSH_BOOT__`；设置页出现「压缩与记忆」一节，两 section（压缩在上、记忆在下）、阀位 35%、★推荐搭配。
  - C2 真实 GUI 单选 → 保存 → `<sandbox home>/compress-memory-container.json` 的 `selection` 真变了；恢复回 FFE+LCR。
  - C3 真会话发消息 → sidecar 出现、`contextPressure` 有真实值；把策略/窗口调到能触发的条件后，`shouldAutoCompress` 通过、
    压缩算法/校验跑通、**surface replace 事件落盘**、下一个请求的 prompt 按净省变化；会话不坏。
  - C4 实机发现与设计的出入必须改代码（不是只写文档）：`decision.messages` 不是完整历史 → 改走 `session.append(replace)`；`keepRecentTurns` 只认真 user 轮；digest 只从中段事件里选。
  - C5 `npm test` 全绿（114 → 122）、`npm run gate` PASS；05 设计 / README / 台账同步，未验证的照实写。

- Gate: `npm test && npm run gate`
- Flow: changing code（+ sandbox）
- Approved: 「继续吧，想办法完成这个插件」

## 方案

1. 沙盒先起来：`dsh_sandbox create verify` → 首次 start 因 `.credentials.yaml` 的 `records:` 为空（`null`）报 "Expected YAML collection at records" → 把该行改成 `records: {}` → start 成功。
2. curl 登录拿 cookie（`?token=…` → 303 + set-cookie）→ `POST /compress-memory-container/api {action:'state'}` → 200 + catalog v1.5。
3. CDP（`http://127.0.0.1:9222`）连沙盒页，真实鼠标事件操作：账号菜单 → 设置 → 左侧「压缩与记忆」→ 点 UCF radio → 保存 → 看配置文件。
4. 选模型（点成了文字叶子没选上 → 改点 `role=menuitemradio` 那个 option）→ 发消息 → 读 sidecar / 会话日志。
5. 触发没到 35%：**改沙盒 profile 的 magpie 模型 `contextWindow` 1,000,000 → 45000**（只动沙盒 profile，不改插件也不动用户 profile），重启沙盒、warm 一轮让 `request/context` 记下新窗口。
6. 触发后读日志：发现 replace 事件与预期不符 → 读 DSH 0.3.0-rc.4 源码（从 app.asar 抽 `dsh-agent-loop` / `dsh-session-store` / `dsh-compaction-basic`）
   → 证实「decision.messages 只是本步新消息」→ 重写适配器为 surface 替换 → 重测。
7. 实机第一次触发后看到 digest 引的是 tail 里的 seq36/45 → 改成把 `algorithm.run` 的 events **限定在被替换的中段**（scope = shadowedSeqs）；空 digest 不换。

## Plan

- [x] 1. 沙盒起 + 插件加载（API 200 / catalog v1.5 / client 进 boot） | check: 条目 1 | deps: 0
- [x] 2. 设置页真实 GUI：出现、选 UCF、保存落盘 | check: 条目 1-2 | deps: 1
- [x] 3. 会话里跑起来：模型选对、发消息成功、sidecar 出现、真实 usage 读到 | check: 条目 3 | deps: 1
- [x] 4. 读宿主源码纠正 decision.messages 语义 → surface replace 适配器 + 测试 | check: 条目 4-5 | deps: 3
- [x] 5. 实机触发一次：replace 落盘、prompt 变化、后续轮次冷却 | check: 条目 6-7 | deps: 4
- [x] 6. digest 只从中段选（scope events）+ 空 digest 不换 | check: 条目 8 | deps: 5
- [x] 7. 重启后复验新代码（幂等跳过）+ 全量回归 + 文档 + 提交 | check: 条目 9 | deps: 6

## Entries

### 1. 沙盒与加载（Saw / Did / Evidence）

- Did: `dsh_sandbox create name=verify project=<cwd>`（port 3100，profile `sb-verify`，home `C:/Users/Hanes/AppData/Local/Temp/dsh-sandboxes/verify/home`）。
  首次 `start` 失败（`.credentials.yaml`：`records:` 是 null）→ 改 `records: {}` → `start` OK，URL 带 token。
- Evidence: `curl -c /tmp/sb-cookies.txt "http://127.0.0.1:3100/?token=…"` → **HTTP 303**；随后
  `POST http://127.0.0.1:3100/compress-memory-container/api {"action":"state"}` → **200**，`contractVersion:"1.5"`、sections 顺序 compression→memory、FFE/LCR 有 recommendation、UCF/RPR 无、每个压缩算法带 `autoTrigger.pressureThreshold 0.35`；
  `GET /` 的 `__DSH_BOOT__` 里含 `compress-memory-container/client.js`；DSH 版本 `0.3.0-rc.4`。
- Outcome: done（`.credentials.yaml` 空 `records` 是沙盒生成器的坑，不是插件问题）

### 2. 设置页真实 GUI

- Did: 用 CDP（`Emulation.setDeviceMetricsOverride 1440×900` + `Input.dispatchMouseEvent` 真鼠标）：
  `button[aria-label="账号菜单"]` → 菜单「设置」→ 设置左侧 nav 出现 **「压缩与记忆」**（与 通用设置 / 模型 / Agent 预设 / 远程连接 并列）→ 点它。
- Saw: 面板文本含介绍、压缩算法 FFE + UCF 两张卡、`自动触发阀位：35%（默认）`、`★ 推荐搭配`（只在 FFE/LCR 上）、记忆算法 LCR + RPR、底部 保存 / 恢复默认 / `契约 v1.5`。
- Did: 滚到顶 → 点 UCF 的 **radio 本体**（点 label 中心不生效）→ checked=true → 点「保存」。
- Evidence: 页面出现「已保存：压缩 = user-constraint-first，记忆 = lexical-claim-recall」；`<sandbox home>/compress-memory-container.json` 的 `selection` 变为 UCF+LCR。
  截图：`tmp/sandbox-settings-section.png`、`tmp/sandbox-settings-saved.png`（tmp 被 gitignore）。
- 之后把沙盒 home 的配置改回 `selection = FFE + LCR`，并写入 `autoPolicy = {...DEFAULT_AUTO_POLICY, enabled:true}`（标准档：35% 阀、30% target、50% 硬顶、80% 让路、增长闸 40000/5%、keepRecentTurns 2、maxPerSession 3、minStepsBetween 5）。
- Outcome: done

### 3. 真会话：模型选择、发消息、sidecar 出现

- Dead end（不是插件的错）: 第一次发消息走的是默认路由 `deepseek-official` → `MISSING_CREDENTIAL: no API key for provider route "deepseek-official"`；
  模型选择器里只点到了文字叶子（等于没选）。**改点 `role=menuitemradio` 的 option「DeepSeek-Flash · QwenWork Intl」**（magpie provider，profile patch 里有 apiKey/baseURL http://127.0.0.1:3425/v1）→ 按钮 aria-label 变成「选择模型，当前 DeepSeek-Flash · QwenWork Intl」。
- Evidence（会话 `session-4a24071d-ba75-4f83-926e-b1d890f9b6d1`）：
  - turn 2「只回答两个字：收到」→ 回复（其实输出了「收到」）；assistant/message usage `{inputTokens:3, outputTokens:29, totalTokens:15840, cacheReadTokens:15808}`。
  - turn 3「再回答一次：2+2 等于几？」→「4」；usage `{inputTokens:46, outputTokens:3, totalTokens:15857, cacheReadTokens:15808}` → pressureTokens = 46+15808 = **15854**。
  - turn 3 的 pre-step 之后 sidecar 出现：`<home>/compress-memory-container/auto/session-4a24071d….json`
    `{autoRuns:0, stepsSinceLast:1, windowTokens:1000000, consecutiveNoBenefit:0, baselinePromptTokens:null}`。
- 说明：`tokenMeter.contextPressure(session)` 在真宿主里确实可用（windowTokens=1,000,000 来自当时的 request/context）；usageRatio=15854/1e6=1.6% < 35% → `shouldAutoCompress` false → 只 persist。**钩子确实在跑**。
- Outcome: done

### 4. 实机 + 源码：`decision.messages` 不是完整历史（真 bug，已改）

- Saw（读 DSH 0.3.0-rc.4 源码，从 `C:/APP/agent/DeepSeek Harness/resources/app.asar` 抽到 `/tmp/dsh-src`）：
  - `@deepseek-ai/dsh-agent-loop/src/agent.ts` `preStep()`（约 L298-306）：默认 next() = `{kind:'enter', messages: context===undefined ? claimed : [...claimed, context]}` —— **claimed 只是本步新认领的消息**（inbox），不是历史。
  - `step()`（约 L433-443）：`for (const message of decision.messages) session.append('user/message', message, {surfaceOp:'append'})` → 返回改过的 messages **只会多追加**。
  - 请求由 `buildRequest()` 的 `session.deriveMessages()`（surface）生成（agent.ts L638+）。
  - 宿主自己的 compaction：`dsh-compaction-basic/src/region.ts` `commitCompactionBody()` → `session.append('user/message', checkpointMessage, { surfaceOp:{op:'replace',startSeq,endSeq}, sourceEventSeqs:[…shadowedSeqs] })`；
    `dsh-session-store/src/surface.ts` `applySurfacePlan()` → `nodes.splice(startIdx, endIdx-startIdx+1, seq)`（**原位**放进被遮区间）。
  - 校验：`dsh-session/src/validation.ts` 要求 user/message 有非空 `id`（我们的 `renderDigestMessage` 已带随机 UUID）；`surface.ts` 要求 `sourceEventSeqs` 覆盖每个被遮节点。
  - `tokenMeter.contextPressure`：pressureTokens = `inputTokens + cacheReadTokens + cacheWriteTokens`（prompt 侧；`dsh-token-meter/src/usage-projection.ts` `pressureFrom`），contextWindow 取最新 `request/context`。
- Dead end（原实现）: 拿 `decision.messages` 当完整历史 `selectReplaceRange` + 返回 `{...decision, messages: H+digest+T}` → 在真宿主里既选不到中段（claimed 只有 1 条 → nothing-to-compress），就算选中也只是把 digest 当新 user 消息追加。
- Did:
  - 新增 `plugin/surface-range.mjs`：`surfaceEntries(session)`（`surface.nodes` → `eventAt(seq)` → `deriveEventMessage`）、`toolCutBalance(session, nodes)`（assistant 的 tool-call 块 +1 / tool-result −1，切口 open==0 才平衡）、`planSurfaceReplacement(session, {keepRecentTurns})`（借 `selectReplaceRange` 的 H/T 划分 → 起止切口移到平衡位置 → 返回 `{startSeq, endSeq, shadowedSeqs, middle…}`；绝不抛、失败 `{ok:false, reason}`）。
  - `plugin/auto-hook.mjs` 重写步骤 6-12：`plan = planSurfaceReplacement(...)` → `scope = new Set(plan.shadowedSeqs)`、`scopedEvents = events.filter(e => scope.has(e.seq))` → `algorithm.run({events: scopedEvents,…})` → validate+verify(events: scopedEvents) → 空 digest 不换（记 `digest-empty`）→ `renderDigestMessage` → `hasDigestMessage(plan.messages, hash)` → `netSaving` → `session.append('user/message', digestMessage, {surfaceOp:{op:'replace',startSeq:plan.startSeq,endSeq:plan.endSeq}, sourceEventSeqs:[...plan.shadowedSeqs]})` → `recordAutoRun/applyRunOutcome/persist` → **原样 return decision**。
  - `contract/auto-range.mjs`：新增 `isUserTurnStart(message)`（role==='user' 且 `source.kind` 缺省或 `'user'`），`selectReplaceRange` 的 `userIdx` 改用它。
    （实机 surface 上 3 轮真对话有 7 条 role==='user' 节点：runtime-context / skill-catalog / time-context / model-selection 注入都是 user 角色。）
- Evidence: `test/surface-range.test.mjs` 6 条 + `test/auto-hook.test.mjs` 重写为 surface 语义（假 session 复刻 `nodes.splice`、校验 `sourceEventSeqs`、记录 replace append）9 条 + auto-apply 里 `isUserTurnStart` 1 条；`npm test` → **121 pass / 0 fail**；`npm run gate` PASS。
- Outcome: done

### 5. 让 35% 阀位在沙盒里可达（只动沙盒 profile）

- 1,000,000 的窗口下 15.8K prompt = 1.6%，永远够不到 35%；而且 `netSaving` 的门槛 `max(1000, 2%×window)=20000` 也过不去。
- Did: 把沙盒 profile `sb-verify/cordis.patch.yml` 里 magpie 模型的 `contextWindow: 1000000` → **45000**（**不是插件配置**，只为测试），`dsh_sandbox stop` → `start`（新 token `{{SECRET_…}}`）→ 重新 curl 登录 → CDP `Page.navigate` 带 token 重载页面。
- Evidence: 重启后 session 仍在（3 轮对话、模型仍为 DeepSeek-Flash·QwenWork Intl）；发 turn 4「继续」→ 回复正常；
  日志 `request/context` seq49 `{"provider":"magpie","model":"qwenwork-intl/deepseek-flash","contextWindow":45000}`；
  `assistant/message` seq50 usage `{inputTokens:11472, cacheReadTokens:4608, outputTokens:164, totalTokens:16244}` → pressureTokens = **16080**；sidecar 在 turn 4 的 pre-step 仍读到旧的 windowTokens 1,000,000（`request/context` 是请求发出时才写的）→ stepsSinceLast 2。
- 选 45000 的依据（离线用真事件回放，`/tmp/sim-compress.mjs`）：`usage=16080/45000=0.3573≥0.35`；中段 `seqs [8,9,10,11,24,25,26,29]`（keepRecentTurns=2，真 user 轮 = seq8/25/36/45 → 尾部从 seq36 起）→ `removedTokens 2631`、digest（用真 episode `ep-4a24071d`）`53 tokens` → `dropped 2578` → `(16080−2578)/45000 = 0.300044`。

### 6. 实机触发（turn 5，2026-12-23 09:55）

- Did: 发「现在测试自动压缩：请只回复“好”。」。
- Evidence（会话日志 / sidecar）：
  - **seq56 `user/message`, `surfaceOp {"op":"replace","startSeq":8,"endSeq":29}`**, `sourceEventSeqs`（内存里是 `[8,9,10,11,24,25,26,29]`；落盘 JSONL 原生压缩成 ranges `[[8,11],[24,26],29]`），
    `source.kind:"compress-memory-container"`, `form:"digest"`, `digestHash:"b5419ffcb6ceb5bc"`, `id:"0b3f083e-…"`；
    text = `<auto-digest alg="failure-first-extractive" v="1" episode="ep-4a24071d" kept="2" dropped="0">\n[seq 36 · user] 再回答一次：2+2 等于几？\n[seq 45 · user] 继续\n</auto-digest>`。
    **事件顺序：seq54 turn/start → 56 replace → 57 step/start → 58-60 append（本步新 user 消息）→ 61 request/header → 62 assistant/message** → 证明是在 pre-step 里、请求构造之前生效。
  - surface 折叠：替换前 `nodes=[7,8,9,10,11,24,25,26,29,36,37,45,46,47,50]`（15 个）→ 替换后 `[7,56,36,37,45,46,47,50]`（8 个；删 8 旧、原位放 1 条 digest）→ 本步宿主再 append 58,59,60,62 → 12 个。
  - sidecar：`{autoRuns:1, stepsSinceLast:0, baselinePromptTokens:16080, windowTokens:45000, droppedTokens:2578, removedTokens:2631, digestTokens:53, replacedSeqs:[8,9,10,11,24,25,26,29], reasons:["above-target"], benefit:false, consecutiveNoBenefit:1, lastDigestHash:"b5419ffcb6ceb5bc"}`。
  - turn 5 的请求 usage `{inputTokens:2780, cacheReadTokens:13312, outputTokens:3, totalTokens:16095}` → prompt **16092** = 16080 − 2578（净丢） + 2590（本步新注入：user 19 字 + skill-catalog 6026 字 + runtime-context 1180 字，provider 实际 token 计）→ 说明请求用的确实是压缩后的 surface（不压会是 ~18670）。回复「好」。
- 记账：`(16080−2578)/45000 = 0.30004…` > targetRetention 0.30 多 0.00004 → `above-target` → `benefit:false`。**压缩发生了、surface 也换了；只是没落到 target，按现有设计记 no-benefit**（如实）。
- Outcome: done（触发/替换/净省通过；benefit 记 false 是严格 target 判定）

### 7. 后续轮次：冷却拦住第二次、会话正常（turn 6，09:56）

- Sent「谢谢，再确认一下会话还正常：只回复“正常”。」→ 回复「正常」；`assistant/message` seq70 usage `{inputTokens:48, cacheReadTokens:16064}` → prompt 16112。
- sidecar：`autoRuns:1, stepsSinceLast:1, tokensGrownSinceLast:12`（=16112 前的 pre-step 看到的 16092−16080）, lastOutcome 未变 → **没有重复压缩**（stepsSinceLast 1 < minStepsBetween 5）。
- 无新的 replace 事件。说明上一轮 digest 留在 surface（prompt 没有回弹到 18670）。

### 8. 中段 scope（digest 才真在压中段）+ 空 digest 不换

- Saw（实机触发后的 digest）：全量 events 下 FFE 的「最近两条真人 user」= seq36、seq45 —— 它们正留在 tail 里（没被替换）→ digest 是**复读机**，被压掉的中段（8,9,10,11,24,25,26,29）一条都没进 digest。
- Did: `auto-hook` 先 plan、再把 `algorithm.run` 的 `events` 限定为 `plan.shadowedSeqs` 的事件（`scopedEvents`），`verifyDigest` 同 scope；`digest.items.length === 0` → 不替换，记 `digest-empty` no-benefit。
- Evidence: `test/auto-hook.test.mjs` happy path：digest 变成 `[seq 1 · user] 第一轮目标：…`（前 200 字前缀，kept=1），不含 tail 的「第二轮」；新增 digest-empty 用例与用构造 digest 验 `hasDigestMessage` 的幂等用例 → **122 pass / 0 fail**；`npm run gate` PASS。
- Outcome: done（这次改动只过了单测；下一节是实机复验）

### 9. 重启后实机复验新代码（turn 7，10:00）

- Did: 备份 sidecar 到 `/tmp/sidecar-after-first-run.json` → 删除 `<home>/compress-memory-container/auto/session-4a24071d….json`（重置状态让 pre-step 重新走到触发路径）→ `dsh_sandbox stop/start`（新 token）→ 重新登录 + CDP 重载 → 发「请只回复：新代码已加载」→ 回复「新代码已加载」。
- 预期（离线算过）：重置后 state.autoRuns=0 → 跳过增长闸/冷却；usage 16112/45000=0.358≥0.35 → 进入算法；plan 中段 = `[56,36,37,45,46,47,50]`，scope 内真人 user = 36、45 → FFE 产出的 digest 文本与已存在的 seq56 **完全同文** → `digestHash b5419ffcb6ceb5bc` 命中 `hasDigestMessage(plan.messages)` → 跳过、只 persist。
- Evidence: 新 journal 只有 seq73 session/end-seed、74-77 turn/start…step/start、78-79 user/message **append**（无 replace）、81 assistant/message；
  sidecar 重新出现 `{autoRuns:0, stepsSinceLast:1, windowTokens:45000, baselinePromptTokens:null}` → 走了"命中同 hash 跳过"（或至少没进 applyRunOutcome），没有新的压缩/重复压缩；会话回复正常。
- Outcome: done（新代码在真宿主里加载并跑过；幂等跳过实机命中）

## Close

**Gate**（2026-12-23 10:0x）：

```
npm test      exit 0 · tests 122 · pass 122 · fail 0
npm run gate  exit 0 · PASS · unsettled=9 (max 9) · todo=3 · 50 个可达
```

**Criteria**

| # | 判据 | 结果 | 证据 |
|---|---|---|---|
| C1 | 沙盒起 + 插件加载（API 200 / catalog 1.5 / client 进 boot） | ✅ | 条目 1 |
| C2 | 设置页真实 GUI：渲染 + 单选 UCF + 保存落盘（再改回 FFE/LCR） | ✅ | 条目 2；`tmp/sandbox-settings-saved.png` |
| C3 | 真会话 → sidecar、真实 usage、触发 → surface replace 落盘、prompt 变化、会话不坏 | ✅ | 条目 3、6、7、9 |
| C4 | 实机出入改代码：surface replace / 真 user 轮 / 中段 scope / 空 digest | ✅ | 条目 4、8 |
| C5 | 122 测试全绿 + gate PASS + 文档同步 + 未验证照实 | ✅ | 本文件；05；README |

**死路 / 我犯的错**

1. 沙盒 `.credentials.yaml` `records:` 为 null → start 失败；改 `records: {}`。
2. 第一次发消息没选上模型（点的是文字节点），打到默认 `deepseek-official` → MISSING_CREDENTIAL；改点 `menuitemradio` option。
3. 原适配器把 `decision.messages` 当完整历史 → 实机永远选不到中段；返回带 digest 的 messages 只会被 host 当新 user 消息 append。读源码后重写为 `session.append(replace)`。
4. `keepRecentTurns` 按 role==='user' 数 → 实机注入的 user 消息把轮次顶掉（3 轮 = 7 条 user）→ 加 `isUserTurnStart`（source.kind 缺省/'user'）。
5. 全量 events 喂 FFE → digest 只复读 tail 里还在的最近两条 user → 改 scope 到 `plan.shadowedSeqs`；空 digest 不换。
6. 选 `contextWindow 45000` 是离线算的：实机 `(16080−2578)/45000 = 0.30004` 距 target 0.30 只多 0.00004 → benefit=false（不是 bug，是判定很严；如实记）。

**未验证（不写成结论）**

- **只触发过 1 次真压缩**：第二次自动压缩（增长闸/硬顶/`maxPerSession`/`consecutiveNoBenefit` 挂起）在实机没跑到；只有单测（增长闸、幂等、净省不够、digest 空、模型算法不进自动通道）。
- **`benefit` 的 `above-target` 太严**：实机这次 0.30004 > 0.30 → no-benefit，哪怕确实丢了 2578 tokens。要不要把"压了但没到 target"另算，待拍。
- **窗口 45000 是沙盒里临时改的 model contextWindow**（不是默认 1M）；沙盒 profile 的 patch 现在仍是 45000。真实大窗口下 35% 阀位/30% target 的行为没在实机跑过。
- **与 desktop 已装 `dsh-gokifu-compact`（thresholdRatio 0.35）的冲突**未实测；也没装进用户真实 profile。
- 长会话 + 工具调用（tool-call/tool-result 配对平衡在实机上）没跑到——实机会话没有工具调用；该逻辑只有单测。
- UI 观感：替换后 transcript 仍显示旧消息（append-origin 不删），digest 不在对话气泡里出现 —— 没截图确认/没当结论。

**下一轮入口**：① 在装过 compact 的 profile 里测同水位冲突（谁先触发、是否要把阀位抬高/检测对端阈值）；② 用更长的会话跑第二次自动压缩与挂起；③ 拍 `benefit/above-target` 的口径；
④ 若用户同意，装进 desktop profile 实测。
