# dsh-compress-memory-container

压缩（`dsh-GOkifu-compact`）与记忆（`dsh-GOkifu-longmemory`）之间的**接线层**：
一份契约、一个接线闸门、一个只读对账探针。**不改那两个插件**——它们各有自己的仓。

## 常用命令

```bash
npm test        # 162 条：契约校验、夹具、门禁 CLI、对账探针、插件 API/客户端/钩子/区间、写侧（提取器/extract:once/claimsGate）
npm run gate    # 接线闸门：扫真实棋谱，A–E 五段全绿才 exit 0（E 段 = 写侧能力 providers/callers）
npm run reconcile  # 只读对账：两侧根是否一致、图侧四数、记忆侧在不在
npm run reconcile:claims -- --claims <file.jsonl> [--root <棋谱根>]   # claim 侧：结构 + 回指 + 重复
npm run claims:from-store -- --store <记忆库根> --out <file.jsonl>   # 真实 claim → 信封
npm run algo:compress -- --session <sid前缀> [--budget 500]          # 内置压缩：失败优先抽取式（FFE）
npm run algo:recall -- --store <记忆库根> --query "<问题>" [--scope w:...] [--budget 300]  # 内置记忆：词面召回（LCR）
npm run extract:once -- --session <sid前缀> --scope <scopeKey> [--limit 12] [--json]   # 写侧：提取一次（只读会话日志，不写库）
npm run claims:gate -- --claims <claims.json> --events <events.json> --episode <ep-…> [--scope <w:...>] [--limit n] [--json]  # 写库前闸门（只读）
npm run contract                            # 契约目录：版本、形状、枚举、已注册算法、默认选择（--json 机读）
```

契约总纲在 [docs/contract.md](docs/contract.md)（v1.7，含 v1.7-b 写侧完善）。三步走的进度：

| 步 | 状态 | 落在哪 |
|---|---|---|
| ① 完成契约 | ✅ v1.7（含 v1.7-b） | 14 形状 / 11 枚举 / **74 码**；端口 `provider.mjs`（compression / memory / **extraction 写侧**）、注册表 `registry.mjs`、选择 `selection.mjs`、一致性 `conformance.mjs`；v1.6 加 `digest.covers`/`digestItem.ref`/role 六类/`guarantees`/`retention`/`mode`/`quoted`；v1.7 加 `extraction` kind + `checkExtractionConformance`（事件 → claims[]，逐字 support/scope/limit）；**v1.7-b** 加可选 `selection.extraction`（新码 `selection/extraction`）、目录第三段「记忆提取」、内置 `user-constraint-extractive`、`extract:once`、写库前闸门 `claimsGate` + `exports["./contract"]`、gate E 段（providers/callers） |
| ② 补默认压缩与记忆能力 | ✅ | 内置 FFE（压缩）与 LCR（记忆）已按端口定义并注册进 `REGISTRY`；默认选择 = 各取排序第一个 |
| ③ 多个算法、用户自选 | 🟡 机制就绪、还没有第三方实现 | `createRegistry(BUILTIN)` → `register` → `resolveSelection({compression, memory, extraction?}, reg)`；验收用 `conformance.mjs` |

## 设置页插件（v1.6，v1.7-b 起三组）

本仓现在同时是一个 DSH bundle：`package.json` 里有 `dsh.bundle.patch`（`cordis.patch.yml`）与 `dsh.client`；
Host 半边（`index.js`）注册 `POST /compress-memory-container/api`，Client 半边（`client.js`）往 `settings.section` 注册一节「压缩与记忆」。

- **页面**：三组分开 —— 「压缩算法」/「记忆算法」/「**记忆提取**」（第三组 v1.7-b）：每张卡有 标题 / id / 确定性·是否调模型 / 一句话介绍 / **擅长** / 详细说明；压缩算法还显示**保证保留**（`guarantees` → 「失败教训 · 用户原话」）与自动触发阀位；「记忆提取」有内置 `user-constraint-extractive` 可选（**默认不选**，缺省 = 不提取）。页面顶部还显示最近一次提取的结果（`lastExtraction`：provider · accepted/claims · 首个错误码 · ms）。
- **推荐**：只有描述符里写了 `pairedWith` 的成套算法才显示「★ 推荐搭配：…」——今天只有 FFE ↔ LCR 这一对；
  `user-constraint-first` 与 `rule-recency-recall` 是普通算法，没有推荐，只展示擅长。
- **保存**：选择写入 `<DSH_HOME>/compress-memory-container.json`（`{version:1, selection:{compression, memory, extraction?}}`）；「恢复默认」删掉它。
  `GET state` / `save` / `reset` / `extract` 全走同一个 POST 接口（只收 POST + application/json）。
- **自动压缩生效（已定）**：**替换式**——历史中段（头保护 system/developer、尾保护最近 N 轮、工具配对整对）换成一条 `digest` 清单消息；幂等键 `source.digestHash`；每会话状态（autoRuns/基线/增长/连败）存 `<DSH_HOME>/compress-memory-container/auto/<sid>.json`。纯函数在 `contract/digest-message.mjs`、`contract/auto-range.mjs`、`plugin/auto-state.mjs`；设计见 [docs/design/05-自动压缩生效设计.md](docs/design/05-自动压缩生效设计.md)。**已接宿主 `agent/pre-step`**（`plugin/auto-hook.mjs`，经 `index.js` 用 `ctx.on` 注册；`autoPolicy.enabled` 默认开（2026-12-23 改），显式 `enabled:false` 时只透传、不写状态）；**已在沙盒 DSH 0.3.0-rc.4 实机验证**：真实 usage 触发 → 压缩算法 → `session.append("user/message", digest, {surfaceOp:{op:"replace",startSeq,endSeq}, sourceEventSeqs})` 原位替换 surface 并落盘；**v1.6 增量**：头部之后的 digest 当已折叠边界保护（每段只摘一次），digest 带 `covers`（头里也写 `covers="8-29"`，落进 `source.covers`）：surface 15 个节点 → 8 个，下一个请求 prompt 16092（不压约 18670；净丢 2578、新注入 2590）（2026-12-23，`docs/caption/sandbox-live-verify.md`）。
  实机修正了一条设计假设：`agent/pre-step` 的 `decision.messages` **只是本步新认领的消息**，不是完整历史 —— 替换走 `plugin/surface-range.mjs` 在 `session.surface.nodes` 上选区间、再用 `surfaceOp replace` 追加。
- **自动压缩边界**：设计见 [docs/design/04-自动压缩限制.md](docs/design/04-自动压缩限制.md)，可执行策略在 `contract/auto.mjs`：**默认开**（2026-12-23 起；`enabled:false` 可显式关）；**压力阀默认 35%（每个压缩算法可自带 `autoTrigger.pressureThreshold` 覆盖）→ 增长闸 `min(绝对上限, 窗口×5%)`（绝对上限默认 40000，算法可自带 `autoTrigger.growthFloorTokens` 覆盖）→ 硬顶 50% 不等增长 → 80% 让路原生压缩**；目标压回 30%。设置页每个压缩算法卡上显示它的有效阀位。
- **已验证（沙盒 DSH 0.3.0-rc.4，独立 DSH_HOME）**：设置页「压缩与记忆」真实 GUI 渲染；单选 UCF → 保存 → 配置文件落盘；自动压缩真实触发一次并落盘 replace 事件；下一轮步数冷却拦住重复压缩，会话正常。
- **尚未验证**：未装进用户的真实 desktop profile（沙盒是独立 home，不动本机）；连续多轮自动压缩 / 与已装 `dsh-gokifu-compact` 同水位冲突未实测。`npm test` 162 条、`npm run gate` PASS。

装进 profile（需要重启 DSH 才生效，**本仓本轮没有执行**）：

```bash
dsh plugin --profile desktop add <本仓绝对路径>
```

仓库里今天自带 5 个算法：压缩 = `failure-first-extractive`（FFE，与 LCR 成套）/ `user-constraint-first`（UCF，独立）；
记忆 = `lexical-claim-recall`（LCR，与 FFE 成套）/ `rule-recency-recall`（RPR：规则·偏好 + 时间衰减，独立）；
写侧提取 = `user-constraint-extractive`（UCE v1：真人约束句 → rule/preference，逐字 quote，独立）。
默认选择仍是 FFE + LCR（每类按 id 排序第一个）。

## 内置算法（v1.6 起按端口定义并注册；v1.7-b 加写侧）

本仓自带五个可用的算法实现（`algorithms/`，零依赖、确定性、不调模型；压缩 2 · 记忆 2 · 写侧提取 1），注册表唯一一份在 `algorithms/index.mjs`：

| 端口 | 内置实现 | 选什么 / 怎么排 | 不变量（可被退出码证明） |
|---|---|---|---|
| 压缩 | `failure-first-extractive`（FFE） | ① 图里的 failure 边（含 residue/candidate 悬空边）→ 用边 `evidence` 找到事件 → 取「错误行」（剔掉 PowerShell 样板行）；② **真人** `user/message`（`source.kind==='user'`）最近两条 | 每项 `text` 都是该 seq 事件原文（归一化后）的**逐字子串**；超预算先保 failure，丢掉的进 `dropped` |
| 记忆 | `lexical-claim-recall`（LCR） | ASCII 词 + 中文 2-gram，IDF 求和 × kind 权重（antipattern ×1.3、rule ×1.15）；作用域**严格相等**；`invalidated/stale/disputed` 不召回；按分数装进预算 | 每个命中带 `cite{episode,seq,quote}`；预算内、不跨域 |
| 写侧提取 | `user-constraint-extractive`（UCE v1） | **真人** `user/message`（`source.kind==='user'` 或缺省）按句切；硬约束词（必须/不要/禁止/只能/永远/never/must…）→ `rule`，只命中软约束词（记得/注意/最好/避免/remember…）→ `preference`；无约束词不产；从最新往前装到 `limit`（默认 12）；`scopeKey` 空 → 不产 | 每条 `support.quote` 逐字来自该 seq 事件（`normalizeText(eventText)` 子串、≤200 码点）；`claim.scopeKey === sample.scopeKey`；`claims.length ≤ limit`；同输入两次 JSON 相同；`checkExtractionConformance` 绿 |

两块输出都有契约形状与校验器：`digest`（`validateDigest` + `verifyDigest`）、`recall`（`validateRecall`）。
CLI 退出码 = 校验结果：`algo:compress` 红 ⇒ 引文不是原文；`algo:recall` 红 ⇒ 命中形状/cite 坏。
压缩已由 `plugin/auto-hook.mjs` 接宿主 `agent/pre-step`（见上）；写侧提取**不接**每步自动钩子（D-106）：只有手动 `extract:once` 与归档路径。

## 写侧（v1.7-b）：提取一次、写库前闸门

- **`extract:once`**（`scripts/extract-once.mjs` + `plugin/extract-once.mjs`）：`--session <sid前缀> --scope <scopeKey> [--limit 12] [--provider <id>] [--home <DSH_HOME>] [--json]`。
  读会话日志 → 取 `selection.extraction`（或 `--provider`）→ `run` → `checkExtractionConformance` → 输出
  `{provider, claims, accepted, errors[], elapsedMs}`；**只读、不写 claim store**，只把最近一次结果写到 `<DSH_HOME>/compress-memory-container/extract-last.json`。
  `plugin/api.mjs` 的 `action:"extract"` 返回同结构；设置页显示最近一次。**会话查找（v1.7-b 修正）**：`<home>/sessions/<scope>/<sid>/session.v4.jsonl.zstd` 的 `<sid>` 认混合命名 —— 真实 `~/.dsh/sessions` 506 个会话目录里 `session-` 前缀 249、裸 UUID 182、其它 75，旧实现只认 `session-` 前缀会漏掉裸 UUID（如 `02cd0466-…`）；前缀按去掉可选 `session-` 的 id 匹配，episode = `ep-<前8位>`。
- **写库前闸门**（本仓侧）：`claimsGate(claims, sample)` 从 `dsh-compress-memory-container/contract`（`package.json` 的 `exports["./contract"]`）导出 ——
  把一批已经产出的 claims 包成一次性 extraction provider 走同一个 `checkExtractionConformance`，返回 `{ok, errors, checked}`；
  只判别、不写库（不绿就不写由调用方决定）。CLI `npm run claims:gate -- --claims <claims.json> --events <events.json> --episode <ep-…> [--scope <w:...>] [--limit n] [--json]`，退出 0/1。
  **跨仓接线（longmemory 提交 `eddc3fa`）**：longmemory `scripts/archive.mjs` 在 `store.putMany("claims", …)` 之前调 `src/rooms/extraction-gate.mjs`（按 support-episode 投影调 `claimsGate`）→ 不绿 `summary.claimsGate.ok:false` 且本批 claims 不写；容器包解析不到时显式 `skipped`（`available:false`）、claims 照写。
- **事件原文口径（v1.7-b 修正，`eventTextsBySeq`）**：`tool/call` 的 `arguments`、`assistant/message` 里 `tool-call` 块的 `arguments`、`tool/result` 并入同一 `callId/toolCallId` 那次调用的 `arguments` 都算该事件的原文；否则 longmemory 的 fact（版本字面量）claim 会被误判 `extract/quote`。

- **沙盒实机（2026-12-23，`dsh_sandbox` 的 `verify` 沙盒 · port 3100 · DSH 0.3.0-rc.4）**：设置页第三组「记忆提取」渲染 UCE 卡、可点选（初始不默认选中）、保存后 `compress-memory-container.json` 的 `selection.extraction = "user-constraint-extractive"`；把真实 415 事件会话日志（只读复制）放进沙盒 home 后，`POST /compress-memory-container/api {action:"extract"}` 带/不带 provider 都 `ok:true · claims 4 · accepted 4 · errors:[]`（42–44ms）；刷新后设置页 `[data-cmc-last]` 显示「上次提取：user-constraint-extractive · accepted 4/4 · 42ms」；沙盒 home 没有 `memory-context/`（不写 claim store）。**沙盒没有长会话不是限制**：`extract` 的输入只是 `<home>/sessions/<scope>/<sid>/session.v4.jsonl.zstd` 日志文件 —— 复制真实会话进去或合成同格式 log 即可（沙盒聊天不参与写侧）。

完整链路（全部只读；只有 `--out` 那一步写文件）：

```bash
# 1) 用长记忆仓自己的 archive 在**临时目录**建一个小库（不碰 ~/.dsh/memory-context）
node <长记忆仓>/scripts/archive.mjs --root ~/.dsh --store "$TEMP/lm-store-probe" --session <sid前缀>
# 2) 真实 claim → 信封
npm run claims:from-store -- --store "$TEMP/lm-store-probe" --out tmp/real-claims.jsonl
# 3) 复核（以会话日志为裁判）
npm run reconcile:claims -- --claims tmp/real-claims.jsonl
```

## claim 侧对账（`reconcile:claims`）

输入是本仓定义的**导出信封** `claims.jsonl`（一行一个 claim，字段取自长记忆仓的数据契约，**不是**它的原生存储格式）。
四类判据，每条都能红：

| 判据 | 规则 |
|---|---|
| 结构 | `validateClaim`：必填字段 `id/kind/scopeKey/support`；kind / state / validity.type / preconditions.check 四个封闭集 |
| 出处可选字段 | `text`、`state`（observed|candidate|semantic|disputed|invalidated|stale）、`preconditions[{check,value,why}]`、`validity{type,value}`；`support[]` 可带 `edgeId/nodeId/occurredAt/threadId` |
| episode | `ep-<sid8>`（去 `session-` 前缀取前 8 位）在 `sessions/` 里唯一命中；0 个或 >1 个都算失败 |
| seq / quote | `seq` 必须是**会话事件** seq；`quote` 去 ANSI + 空白折叠后必须是该事件消息文本的**逐字子串**（与长记忆仓 `clipQuote` 同口径）；找不到日志报 `claim/log-missing` |
| 出处坐标 | `support.edgeId` 必须在该局棋谱的边里；`support.nodeId` 必须在节点里（claim ↔ 图 交叉核对） |
| 重复 | 同一 `(episode, seq, quote)` 出现两次 = 同一事实重复入馆 |

样本：`contract/fixtures/claims/valid.jsonl`（2 条，带完整可选字段）与 `bad.jsonl`（1 条合法 + 11 条缺陷，覆盖 10 个错误码）。

**生产者**：`claims:from-store` 直接读长记忆仓建出的 `<store>/claims/*.json`，导出信封 v1.1：
必填 `id/kind/scopeKey/support[{episode,seq,quote}]`，另带真实记录里有的 `text/state/preconditions/validity` 与
出处坐标 `support[].edgeId/nodeId/occurredAt/threadId`（去掉 `_store/counters` 等簿记字段）。
`scopeKey` 是真实工作区（例如 `w:e:/Bireturn/dsh-bireturn-worker`）。

> **已退役**：早先的 `claims:from-graph`（图 → 信封）把边的 action / verify.summary 当引文。真实 claim 证明
> `support.seq` 是会话事件 seq、`quote` 是消息原文的归一化子串——边文本不是消息原文，该生成器语义错误，已删除。

## 边界

- 只读：`gate` / `reconcile` / `reconcile:claims` 不写棋谱、不建记忆库、不动配置。
- 写侧也遵守一个写路径：`extract:once` 只读会话日志、不写 claim store（只写本插件自己的 `<DSH_HOME>/compress-memory-container/extract-last.json`）；`claims:gate` 只读两个 JSON、不写任何文件；写库仍只有 longmemory `store.putMany` 一条路。
- 不依赖另一个仓：`contract/classify.mjs` 是从 compact **移植**的判据，不是 import。
- 契约的枚举只有一个来源：`contract/names.mjs`；`schema.json` 用 `$ref` 引用，不复制。

## 跨仓修复（2026-12-22）

- `dsh-GOkifu-longmemory`（本地克隆 `E:/Workplace/providers-aaaa/dsh-GOkifu-longmemory`，提交 `d78cdcc`）：
  `extractSignals` 的失败引文改用 `clipQuote`（去省略号），并在 `errorSnippet` 不是事件原文子串时回退到原文错误行；
  新增回归用例 `test/t67b-extract-quote-verbatim.test.mjs`。修复后同一临时库导出复核：**8/8 PASS**。
- 其余设计批次（B2 roots.json / B4 中断结算 / B5 共存预算）仍未做；台账 `docs/caption/` 里有各自入口。
