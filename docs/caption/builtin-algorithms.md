# Caption: 内置两个算法（第六轮）

- Task: 在**本插件（本仓）里直接内置**压缩与记忆两个算法，挑最匹配契约的、拿来即用：
  压缩 = **失败优先抽取式（FFE）**；记忆 = **词面召回（LCR）**。算法模块 + 注册表 + 命令行 + 契约形状 +
  可红的不变式校验，全部落在 `algorithms/` 与 `contract/`。
- Criteria:
  - C1 `algorithms/` 有两个实现 + 唯一注册表（`BUILTIN` / `DEFAULT_COMPRESSION` / `DEFAULT_MEMORY`），零依赖、确定性。
  - C2 `npm run algo:compress -- --session 02cd0466` exit 0：digest 的每一项都是事件原文的子串；
    只收真人 user（注入的 `chess-context` 消息不算）；错误行不是 PowerShell 样板行。
  - C3 `npm run algo:recall -- --store $TEMP/lm-store-fixed --query "…" --scope w:e:/…` exit 0：
    命中带 `cite{episode,seq,quote}`；作用域外与遮蔽态一条都不召回；预算装不下记 `dropped`。
  - C4 契约 v1.2：新增 `digest` / `recall` 两种形状与 `verifyDigest`；新码全部登记进封闭集；
    `npm test` 全绿、`npm run gate` PASS。
  - C5 台账闭合；README 写明两个算法、命令与"还没挂 DSH 钩子"的边界。
- Gate: `npm test && npm run gate && npm run algo:compress -- --session 02cd0466 && npm run algo:recall -- --store $TEMP/lm-store-fixed --query "…" --scope w:e:/Bireturn/dsh-bireturn-worker`
- Flow: changing code
- Approved: 「本插件里直接内置记忆和压缩这两个算法，你去挑一个比较匹配的给我来用」。

## 方案

**为什么是这两个**（"匹配"的判据是前五轮在真实数据上验过的东西）：

| 维度 | 压缩：FFE | 记忆：LCR |
|---|---|---|
| 已验证的锚 | 引文必须是事件原文的逐字子串（第五轮 8/8 的那条红线） | 作用域严格相等 + 词面是第一道门（对端合流判据 A/B 口径） |
| 做什么 | 从一局里挑出 failure 边对应的错误行 + 最近真人指令 | 从 claim 库里按词面重叠 + IDF + kind 权重召回，带 cite |
| 不做什么 | 不调模型、不改写、不总结 | 不做向量、不调模型、不跨域 |
| 可证伪 | 改一个字 `verifyDigest` 就红；CLI exit 1 | 跨域/遮蔽命中被用例钉死；cite 形状不合即红 |
| 预算 | `estimateTokens`（3 字符/token 估算），先保 failure，丢弃全记 | 同口径，按分数装，装不下记 `dropped.count` |

**落到哪**：`algorithms/compression-failure-first.mjs`、`algorithms/memory-lexical.mjs`、`algorithms/index.mjs`（注册表）；
`scripts/algo-compress.mjs`、`scripts/algo-recall.mjs`；`contract/validate.mjs` 加 `validateDigest/validateRecall/verifyDigest`；
`contract/names.mjs` 加 `digest`/`digestItem`/`recall`/`recallHit`/`cite` 五个形状与 10 个错误码；`contract/tokens.mjs` 唯一估算口径。

**不做什么**：不把两个算法挂到 DSH 的 `agent/pre-step`（那是插件外壳，下一步）；不做可插拔第三方算法市场（注册表已有但只有一个实现）。

## Plan

- [x] 1. `algorithms/compression-failure-first.mjs` + `contract/tokens.mjs` | check: 条目 2 的真实运行 | deps: 0
- [x] 2. `algorithms/memory-lexical.mjs` + `algorithms/index.mjs` | check: 条目 2 的真实运行 | deps: 1
- [x] 3. 契约 v1.2：`digest`/`recall` 形状、`verifyDigest`、封闭集新码 | check: `npm run names -- --check` + `npm test` | deps: 2
- [x] 4. CLI `algo:compress` / `algo:recall`（退出码即校验） | check: 两条真命令 exit 0 | deps: 3
- [x] 5. 用例 10 条 + README 内置算法节 | check: `npm test` 全绿 | deps: 4
- [x] 6. 台账 + 提交 | check: 条目 6 | deps: 5

## Entries

## 1. 选型：为什么是 FFE + LCR

- Saw: 前五轮能拿出来的硬证据只有两样——① 引文的逐字不变式（真实 8 条 claim 验过）；
  ② 作用域/词面口径（对端 `docs/数据契约.md:131`、合流判据 A 词面 Jaccard / B 中文 2-gram）。
- Decided: 压缩选**失败优先抽取式**（不调模型、只挑 + 逐字截取，天然满足①）；记忆选**词面召回**（零依赖、可解释、天然满足②）。
  其它候选（LLMLingua2、摘要式、embedding、图游走）要么要模型、要么要索引/依赖，不符合"内置、拿来即用"。
- Outcome: done

## 2. 两个算法模块 + 注册表

- Saw: 真实一局的 `user/message` 事件里大部分是注入（`chess-context` 热清单、`agent-instructions`、`runtime-context`…），
  只有 `source.kind === 'user'` 才是真人（seq 14）；`tool/result` 的错误输出里 PowerShell 样板行
  `+ CategoryInfo : NotSpecified: ... RemoteException` 排在真错误前面。
- Decided: user 候选只认 `source.kind === 'user'`（缺 source 按 user 算，与 longmemory 的 `isUserMessage` 同源）；
  `pickQuoteLine` 先剔样板行（`CategoryInfo` / `FullyQualifiedErrorId` / `~~~`）再找错误行，找不到才退回整段前缀（仍逐字）。
- Did: `algorithms/compression-failure-first.mjs`、`algorithms/memory-lexical.mjs`、`algorithms/index.mjs`、`contract/tokens.mjs`。
- Evidence: 见条目 4 的真实输出。
- Outcome: done

## 3. 契约 v1.2：两种新形状

- Saw: 算法输出没有形状 → 没法被机械校验，也没法被别的实现替换。
- Decided: 把 `digest` 与 `recall` 收进契约；`verifyDigest` 专门查逐字不变式（`digest/quote`、`digest/source`）；
  `validateRecall` 查命中形状与 cite；全部新码登记进 `names.mjs`，`closed-set.json` 重新生成。
- Did: 改 `contract/names.mjs`、`contract/validate.mjs`；`npm run names:write`。
- Evidence: `npm run names -- --check` → `closed-set: ok`；`validate.test` 的"校验器里每个 code 都登记过"这条守卫
  **当场抓到 `digest/source` 漏登记** → 补进封闭集。
- Outcome: done

## 4. 真数据运行（两条命令）

- Evidence（compress）: `npm run algo:compress -- --session 02cd0466` →
  `budget=500 · estimate=231 tokens · kept=7/7 (failures 6 · users 1)`；
  items：`[seq 14 · user]「这个服务要上生产了…」`、`[seq 67 · failure] INFO: Could not find files…`、
  `[seq 104 · failure] error: Failed to download "annotated-doc==0.0.6"`、`[seq 111] error: Failed to download "starlette==0.50.0"`、
  `[seq 118] …`、`[seq 231] …`；`result: PASS · 逐字不变式 全部满足`，exit 0。
- Evidence（recall）: `npm run algo:recall -- --store $TEMP/lm-store-fixed --query "uv download Failed to download Python fastapi" --scope w:e:/Bireturn/dsh-bireturn-worker --budget 400` →
  `totalClaims=8 · matched=4 · hits=4 · estimate=187/400 tokens · dropped=0`；
  第 1 名 `[antipattern] error: Failed to download annotated-doc==0.0.6 … (ep-02cd0466 seq 104) score=5.874`；
  `result: PASS`，exit 0。
- Outcome: done

## 5. 用例与 README

- Saw: 我的测试前提也错过一次：不传 scope 的用例里 query 是英文，c3 的 text 是中文 —— 2-gram 对不上，本就不会命中。
- Decided: 修前提（query 加中文"下载失败"），不改算法；新增 `test/algorithms.test.mjs` 10 条，
  覆盖注册表、样板行、注入过滤、预算优先保 failure、逐字篡改即红、跨域零泄漏、遮蔽不召回、预算 dropped、坏 cite/kind。
- Evidence: `npm test` → `tests 59 · pass 59 · fail 0`（49 → 59）；`npm run gate` → `PASS · unsettled=9 (max 9) · todo=3`。
- Outcome: done

## 6. 收口

- Evidence: 见 Close 表；提交在 `docs/caption/builtin-algorithms.md` 同一提交里；工作树干净。
- Outcome: done

## Close

**Gate**（2026-12-22 晚，本机）：

```
npm test                                    exit 0 · tests 59 · pass 59 · fail 0
npm run gate                                exit 0 · PASS · unsettled=9 (max 9) · todo=3
npm run algo:compress -- --session 02cd0466 exit 0 · kept=7/7 · estimate=231 tokens · 逐字不变式 PASS
npm run algo:recall -- --store $TEMP/lm-store-fixed --query "…" --scope w:e:/…  exit 0 · total 8 · matched 4 · hits 4 · PASS
```

**Criteria**

| # | 判据 | 结果 | 证据 |
|---|---|---|---|
| C1 | 两个算法 + 唯一注册表，零依赖、确定性 | ✅ | `algorithms/{index,compression-failure-first,memory-lexical}.mjs`；用例第 1 条 |
| C2 | 真实一局压缩 exit 0、逐字、真人 user、非样板行 | ✅ | 条目 4；`kept=7/7`，6 条 failure 全为错误行，唯一 user 是 seq 14 |
| C3 | 真实库召回 exit 0、带 cite、作用域严格、预算有 dropped | ✅ | 条目 4 + `algorithms.test` 的跨域/遮蔽/预算三条 |
| C4 | 契约 v1.2 两形状 + verifyDigest + 新码登记；测试/闸门绿 | ✅ | `pass 59`；gate PASS；`digest/source` 由守卫抓到并补登记 |
| C5 | 台账闭合；README 写明边界 | ✅ | README「内置算法（v1.2）」节 |

**死路**

1. 压缩把 `chess-context` 注入的 `user/message` 当成了用户指令（122、188 两条）→ 只认 `source.kind === 'user'`。
2. 错误行挑中了 PowerShell 的 `CategoryInfo … RemoteException` 样板行 → 先剔样板再选。
3. 一条测试前提错（英文 query 对中文 text，2-gram 不重叠）→ 改前提。
4. `digest/source` 漏登记 → 被 `validate.test` 的封闭集守卫抓住，补登记。

**未验证**

- 只在 1 局（1 次压缩）与 1 个临时库（8 条 claim）上跑过真实数据；未批量评估质量（谁能少踩坑、召回准不准）。
- token 是**估算**（3 字符/token），不是真实用量。
- 还没挂 DSH 插件的 `agent/pre-step` —— 现在是"模块 + CLI，可被任何宿主调用"，不是"装上就自动生效"。
- `pickQuoteLine` 在错误行不止一条时取**第一条**（按行序），哪个更该留未评估。

**下一轮入口**：把这两个内置算法挂成 DSH 插件外壳（`agent/pre-step` 两个钩子：压缩走 digest、记忆走 recall），
在真机上验一次"装上就生效"；再回到设计里未做的 B5 共存预算。
