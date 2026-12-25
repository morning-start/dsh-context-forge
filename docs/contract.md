# 契约（dsh-context-forge）

> 2026-12-23 改名：项目 dsh-context-forge，包 `@morning-start/dsh-context-forge`（原 dsh-compress-memory-container；仓库目录名不改）。**不单独维护契约版本号**：契约变更随 SDK 版本发布（见下方摘要）。旧配置 / 旧状态 / 旧 digest 只读兼容，见 design 11。

> 这个文件是**给实现者和宿主看的总纲**；可执行的唯一来源是 `contract/` 下的模块（`names.mjs` 的封闭集、
> `validate.mjs` 的形状、`provider.mjs` / `registry.mjs` / `selection.mjs` / `conformance.mjs` 的端口）。
> 文档与代码冲突时以代码为准，并修文档。查看当前目录：`npm run contract`（`--json` 机读）。
>
> **v1.7-b 写侧完善（2026-12-23）**：`selection.extraction?` 可选 + 目录第三段「记忆提取」+ 内置 `user-constraint-extractive` v1
> + `npm run extract:once`（只读一次、不写库）+ 写库前闸门 `claimsGate` / `npm run claims:gate`；错误码 73 → **74**（多 `selection/extraction`）。
>
> **v1.8（记忆自动写入与作用域，2026-12-23）**：`contract/scope.mjs`（`w:` 工作区 / `u:` 用户全局、规范化、可见性）；`SCOPE_KINDS` 枚举（12 组）、`scope/format` 码（75）、`CONTRACT_VERSION 1.8`；`checkExtractionConformance` 支持 `allowedScopes`；`checkMemoryConformance` 与 LCR/RPR 按可见性；默认选择含 `extraction`（UCE）；`contract/memory-auto.mjs`（默认 10 轮 / 100 步 / 5 次压缩）；自动记忆写入（`agent/turn-stopping` 增量 + 写 longmemory claim store）、`memory_extract_now` 工具、`extract:once --write`；设置页两组（压缩 + 记忆：读取/写入）。
>
> **v1.9（可控 / 记忆管理 / 第三方可用，2026-12-23）**：`checkMemoryConformance` 改 **async** 并支持 `deterministic:false`（与压缩/提取一致；旧同步调用方需 `await`）；新错误码 11 个（`memory/policy` · `recall/policy` · `policy/unknown` · `memory/no-scope` · `memory/not-found` · `memory/not-visible` · `memory/invalid-state` · `memory/write-failed` · `memory/store-unavailable` · `store/busy` · `session/not-found`）→ **86 码**；形状/枚举不变。宿主侧（不是契约形状）：`savePolicy` API + 设置页「运行策略」区；每会话 `lastDecision`/`lastResult`/`last`；`memory_search`/`memory_mark` 工具 + `scripts/memory.mjs`；召回前核验 `file-exists` 适用条件；store 写锁；`context_compress_now` 工具 + `timeoutMs` 真执行 / 真实 `elapsedMs`；`defineAlgorithmPlugin` 额外导出 `providers`；`scripts/conformance.mjs` + `examples/acme-context-algos`。

> **v2.0（每算法可调参数，2026-12-24）**：新 `contract/algorithm-settings.mjs` —— 算法描述符可选 `settings`（`number` / `boolean` / `select`，含 `min/max/step/integer/unit/options/hint`）；`validateSettingsSchema`（描述符级，`provider/invalid`）/ `defaultAlgorithmSettings` / `normalizeAlgorithmSettings`（坏值静默回落默认）/ `validateAlgorithmSettings`（保存前严格校验 → 新码 `settings/invalid`）/ `sameAlgorithmSettings`；`names.mjs` 加 `SETTING_TYPES` 枚举（closed-set 13 组）与 `settings/invalid`（**87 码**）；`CONTRACT_VERSION 2.0`。取值不在描述符里：用户值存 `<home>/context-forge.json` 的 `algorithmSettings[kind][id]`，宿主把有效值放进 `run(input).settings`。

> **领域服务层（2026-12-24）**：compression / memory 描述符可选对象形态 `createSession(context) → 会话对象`（纯函数 `run` 保持；extraction 暂只 `run`），`validateProviderSession` + `COMPRESSION_SESSION_METHODS` / `MEMORY_SESSION_METHODS`；新 `contract/injection.mjs`：`makeInjection` / `validateInjection` / `validateInjections` / `mergeInjections`（slot / priority / placement / tokens / source 标记；单步 priority 降序 → slot 去重 → 预算截断）；`names.mjs` 加 `injection/invalid`（**88 码**）。领域服务入口在 `flows/session.mjs`（`openSession` → `SessionContext` 的 `.compression` / `.memory` / 生命周期），详见 design 24。`session.memory.inject(recallOutcome)` 对简单形态（`run`）记忆 provider 也用 `buildRecallInjection` 产出标准 Injection；宿主统一把 `session/event`、`idle`、`turnEnd`、`archive`、`reset`、`dispose` 转发到会话上下文。

> **v2.3（写侧对账 + 双时态，2026-12-25）**：`infra/claim-reconcile.mjs` 提供纯函数写侧对账（NOOP / UPDATE / DELETE / ADD）；claim 新增可选顶层 `validFrom` / `validTo`（毫秒时间戳，`validFrom <= validTo`，否则 `claim/validity`），`temporalValidity` 在召回前过滤未生效/已过期；生命周期 closed 状态自动收尾 `validTo`（记 `_store.validToAuto`），重新打开只撤销自动收尾值。`memory-store` 的 `writeClaimsToStoreWithReconcile` 与 `claim-store-port.write({reconcile})` 把对账接到写库前。新增 host 工具 `memory_consolidate` / `context_restore`（总数 9）。形状/枚举不变，错误码不变。

## 1. 这份契约固定了什么

| 层 | 模块 | 内容 |
|---|---|---|
| 数据形状 | `contract/names.mjs` · `validate.mjs` · `schema.json` | 14 种形状、**13 组枚举**（多 `digestRoles`、`digestModes`、`scopeKinds`、`settingTypes`）、**88 个错误码**（全部只从 `names.mjs` 出；v1.7-b 多 `selection/extraction`，v1.8 多 `scope/format`，v1.9 多 10 个管理/策略码，v2.0 多 `settings/invalid`，v2.1 多 `injection/invalid`） |
| 封闭集 | `closed-set.json`（由 `names.mjs` 生成） | 名字漂移即红：`npm run names -- --check` |
| 算法端口 | `provider.mjs` | `defineCompressionAlgorithm` / `defineMemoryAlgorithm` / `defineExtractionAlgorithm`（**v1.7 写侧**）：描述符 + 必需声明 + `run(input)`；v1.4 加 `summary/bestFor/pairedWith`；v1.5 加压缩算法的 `autoTrigger.pressureThreshold`（没有就用默认 0.35）与 `autoTrigger.growthFloorTokens`（覆盖增长闸的绝对上限；没写用策略的）；v1.6 给 digest 加可选 `covers` / `digestItem.ref` + `digestItem.role` 扩六类 + 压缩算法可选 `guarantees`（重注入契约）+ digest 可选 `retention`；v1.6-c 加压缩算法 `mode`（extractive\|generative）+ `digest.mode` + `digestItem.quoted`（generative 只有 `quoted:true` 的项要逐字）；**v1.7 加第三类 kind `extraction`（记忆写侧：`run(...) → claims[]`）**；**v2.0 加可选 `settings`**（每算法可调参数 schema，见 `algorithm-settings.mjs`）；**v2.1 加对象形态**（compression / memory 可选 `createSession(context)`；`validateProviderSession`）与 `contract/injection.mjs`（Injection 契约） |
| 注册表 | `registry.mjs` | `createRegistry(seed)`：`register / list / get / ids / select`；每个宿主各一个，不共享全局 |
| 用户选择 | `selection.mjs` · `validateSelection` | `{compression:"<id>", memory:"<id>", extraction?:"<id>"}` → 描述符；v1.8 默认 = **三类各取 id 排序第一个**（FFE + LCR + 内置 UCE；没有 extraction provider 时不加该字段）；显式 `extraction:null/""` = 关闭；老配置缺字段 → 补默认 UCE |
| 记忆作用域（v1.8） | `scope.mjs` | `claim.scopeKey` 只能是 `w:<规范化工作区路径>` 或 `u:<用户>`（默认 `u:owner`）；会话层 `s:` 不进长期 claim store；`isScopeVisible(entry, viewer)`：同 scope / `u:` 对任意 `w:` / `w:` 祖先对子路径 可见；`parseScopeKey` 不合法 → `scope/format` |
| 自动记忆策略（v1.8） | `memory-auto.mjs` | `DEFAULT_MEMORY_POLICY = {enabled:true, afterTurns:10, afterSteps:100, afterCompressions:5, afterMinutes:0, onSessionEnd:true, onAgentCall:true}`；`validateMemoryPolicy` / `tickMemoryCounter` / `memoryDue`（OR，0=关）/ `applyMemoryRunOutcome`（ok:true 清零+前移游标；失败不动） |
| 一致性检查 | `conformance.mjs` | 任何提供方都要过的：确定性、形状、逐字/出处/作用域 |
| 自动压缩策略 | `auto.mjs` · `catalog.mjs` | 压力阀（默认 35%，算法可自带）+ 增长闸 + 硬顶 50% + 让路 80%；目录给每个压缩算法算有效阀位；设置页显示 |
| 每算法可调参数（v2.0） | `algorithm-settings.mjs` | 描述符可选 `settings` schema（number/boolean/select + min/max/step/integer/unit/options/hint）；`defaultAlgorithmSettings` / `normalizeAlgorithmSettings`（读盘：坏值/未知键回落默认）/ `validateAlgorithmSettings`（保存：严格校验 → `settings/invalid`）/ `sameAlgorithmSettings`；用户值存配置 `algorithmSettings[kind][id]`，宿主以 `run(input).settings` 传入 |
| 数据事实 | `session-log.mjs` · `classify.mjs` · `tokens.mjs` · `claims.mjs` · `scan-graphs.mjs` | 读会话日志（多帧 zstd）、悬空四态、token 估算、claim 复核、图扫描 |

## 2. 形状（14）——必填字段见 `names.mjs` 的 `REQUIRED`

| 形状 | 用途 | 备注 |
|---|---|---|
| `graph` / `node` / `edge` | 一局棋谱 | 边 `from` 可为 `null`（根边）；`result ∈ {success,failure,unverified,untested}` |
| `claim` / `support` | 记忆条目 | 必填 `id,kind,scopeKey,support[]`；可选 `text,state,preconditions,validity,importance,validFrom,validTo`；`support[]` 可带 `edgeId/nodeId/occurredAt/threadId`；**v1.8**：`scopeKey` 只接受 `w:<workspace>` / `u:<user>`，否则 `scope/format`；`validFrom/validTo` 为双时态语义有效期（v2.3） |
| `roots` / `settled` / `budget` | 跨插件的三个小协议 | `roots`（图根坐标）、`settled`（结算标记）、`budget`（注入预算） |
| `digest` / `digestItem` | 压缩输出 | `episode, items[], budgetTokens, tokensEstimate, dropped`；每项 `seq, role(failure|user), text, reason`；**v1.6 可选**：`digest.covers = {startSeq,endSeq}`（这次替换的 seq 区间，item.seq 必须落在里面 → `digest/coverage`）、`digestItem.ref = {edgeId?,nodeId?}`（图上出处，至少一个非空字符串 → `digest/ref`）；**v1.6-b**：`role` ∈ `goal|constraint|failure|unverified|decision|user`（六类封闭集 `digestRoles`）、`digest.retention = {required:[role], counts:{role:n}}`（required 里每类 counts≥1，counts 必须与 items 实际计数完全一致 → `digest/retention`）；**v1.6-c**：`digest.mode? ∈ extractive|generative`（`digest/mode`）、`digestItem.quoted?: boolean`（extractive 禁 `quoted:false`） |
| `recall` / `recallHit` / `cite` | 记忆召回输出 | `query, hits[], budgetTokens, tokensEstimate, dropped`；每命中 `claimId, kind, score, text, cite{episode,seq,quote}` |
| `selection` | 用户选择 | `{compression, memory}` 两个 kebab-case id；**v1.7-b 可选** `extraction`（缺省 / `null` / `""` = 不提取；格式坏 → `selection/extraction`，id 不存在 → `selection/unknown`） |

封闭集（12 组）：`edgeResults` `nodeKinds` `danglingKinds` `claimKinds` `claimStates` `validityTypes` `preconditionChecks` `settledBy` `budgetOwners` `digestRoles` `digestModes` `scopeKinds`（`workspace` | `user`）。
新增名字的唯一流程：改 `names.mjs` → `npm run names:write` → 门禁才会绿。

## 3. 算法端口

```js
// 压缩
{ id, version, title, description?, deterministic, usesModel, lossless?,
  mode?: "extractive"|"generative",                                               // v1.6-c，缺省 extractive
  guarantees?: ["goal"|"constraint"|"failure"|"unverified"|"decision"|"user"],   // v1.6-b：至少保一条的下限
  run({events, graph, episode, budgetTokens}) → digest }   // generative 可 async

// 记忆（读侧：召回）
{ id, version, title, description?, deterministic, usesModel,
  run({claims, query, scopeKey, budgetTokens, limit}) → recall }

// 记忆（写侧：提取）—— v1.7，第三类 kind `extraction`
{ id, version, title, summary?, description?, bestFor?, deterministic, usesModel,
  run({events, episode, scopeKey?, budgetTokens?, limit?, now?}) → claims[] }   // 每条 claim 走既有 claim 形状
```

- **写侧（extraction）** 的输出是 `claim` 数组（`id/kind/scopeKey/support[{episode,seq,quote}]`，可选 `text/state/preconditions/validity`）；
  每条 `support.quote` 必须逐字来自该 `seq` 的**事件原文**（normalize 后子串）；`claim.scopeKey` 必须在本次允许的 scope 集合里（`sample.scopeKey` 默认写层 ∪ 可选 `sample.allowedScopes`，如 longmemory 跨工作区晋升的 `u:<user>`）—— 与读侧的 cite↔support 对账对称。
  内置实现：`algorithms/extraction-constraint.mjs` 的 `user-constraint-extractive` v1（`deterministic:true, usesModel:false`），
  注册在 `BUILTIN.extraction`；`REGISTRY.ids("extraction")` → `["user-constraint-extractive"]`。

- `id` 必须 kebab-case（`^[a-z][a-z0-9]*(-[a-z0-9]+)*$`），在同类里唯一；
- `version` 正整数；**改语义 = 升 version**；
- `deterministic` 与 `usesModel` 必须显式声明（用户选算法先看这两个）；压缩可声明 `lossless`；
- 描述符 `Object.freeze`；注册后不可改，只能重新注册新的 id/version（同 id 重复 → `provider/duplicate`）。

## 4. 注册与选择（"用户可以自行选择"的契约面）

```js
import { BUILTIN, REGISTRY } from "./algorithms/index.mjs";
import { createRegistry } from "./contract/registry.mjs";
import { resolveSelection, defaultSelection } from "./contract/selection.mjs";

const reg = createRegistry(BUILTIN);        // 把内置带进来，再注册第三方的
reg.register("compression", myAlgo);        // 定义 + 查重
const chosen = resolveSelection({ compression: "my-algo", memory: "lexical-claim-recall" }, reg);
chosen.compression.run(sample);             // → digest（已被一致性检查过吗？见 §5）
```

- 选择形状不对 → `selection/compression`、`selection/memory` 或 `selection/extraction`；id 不存在 → `selection/unknown`（报错里列出已知 id）；
- 默认选择 = `defaultSelection(reg)`：**每类按 id 排序的第一个**（v1.8：压缩 FFE / 记忆 LCR / 提取 UCE）；多了一个实现**不会**改默认；没有 extraction provider 时不加 extraction 字段。
- **v1.7-b / v1.8**：`selection.extraction` 可选 —— `null` / `""` = 关闭（不提取）；**缺省字段 = 用默认（老配置补 UCE）**；给了且不是 kebab-case → `selection/extraction`，给了但不存在的 id → `selection/unknown`。`resolveSelection` 只在给出有效 id 时把 `extraction` 描述符带回。
  `buildCatalog(reg).sections` 固定三段：`compression`「压缩算法」/ `memory`「记忆算法」/ `extraction`「记忆提取」。

## 5. 一致性（宿主验收一个提供方时的判据）

`await checkCompressionConformance(provider, sample)`（**async**，v1.6-c 起按 `provider.mode` 双轨）：

- **extractive（缺省）**：`run` 必须**同步**（返回 Promise → `conformance/async-unsupported`）；同一输入连跑两次结果逐字节相同 → 否则 `conformance/nondeterministic`；
  `verifyDigest` 检查**每一项**都是该 seq 事件原文的逐字子串；
- **generative**：`run` 可以 async、可以调模型、**不要求确定性**（只跑一次）；`digest.mode` 必须写 `"generative"`（与 `provider.mode` 一致，否则 `conformance/mode-mismatch`）；
  `verifyDigest` 只查 `item.quoted === true` 的项逐字，其余概括句只要求 `seq` 是存在的事件（`digest/source`）；
- 两轨都要：输出过 `validateDigest`（形状 + `tokensEstimate ≤ budgetTokens` + covers/ref/retention）；抛错 → `conformance/throw`；
  给了 `digest.covers` 就必须落在 `sample.events` 的 seq 范围里 → `conformance/covers-out-of-range`。

`await checkRetentionConformance(provider, sample, expectations?)`（v1.6-b，**async**）：provider 声明的 `guarantees` 是「**至少保一条**」的下限；`expectations = {role: n}` 表示样本里确实存在该类（n>0）。
对每个 guarantee：样本存在但 `digest.items` 里没有该 role 的项 → `conformance/retention-missing`（返回值带 `missing` 列表）。省略 expectations → 每个 guarantee 都当作存在。

`await checkExtractionConformance(provider, sample)`（**v1.7 写侧**，async）：
1. `deterministic !== false` 的提供方连跑两次结果逐字节相同（否则 `conformance/nondeterministic`）；`deterministic:false` 只跑一次；
2. 输出必须是数组（否则 `extract/claims`）；每条 claim 过 `validateClaim`（`claim/*` 码原样带出）；同一批里 `claim.id` 不许重复（`extract/duplicate-id`）；
3. `sample.scopeKey`（默认写层）∪ `sample.allowedScopes`（可选，如 `u:<user>`）非空时，`claim.scopeKey` 规范化后必须在该集合里（否则 `extract/scope-leak`）；两者都未给则不判 scope（旧行为）；
4. 每条 support：`episode === sample.episode` 且 `seq` 在 `sample.events` 里（否则 `extract/source`）；`quote` 必须是该 seq 事件原文的逐字子串（否则 `extract/quote`）；
5. 给了 `sample.limit` 时 `claims.length ≤ limit`（否则 `extract/limit`）。

`await claimsGate(claims, sample, opts?)`（**v1.7-b 写库前闸门**，本仓侧，async）：把**一批已经产出的 claims** 原样包成一个一次性
extraction provider（`id: opts.id ?? "archive-claims"`、`deterministic:true`、`usesModel:false`），走**同一个** `checkExtractionConformance`，
返回 `{ ok, errors, checked }`。只判别、不写库：

```js
import { claimsGate } from "@morning-start/dsh-context-forge/contract";   // package.json exports["./contract"]
const gate = await claimsGate(claims, { events, episode, scopeKey, limit });
if (!gate.ok) throw new Error(`${gate.errors.map((e) => e.code).join(", ")}`);   // 不绿就不写
```

CLI 同口径：`npm run claims:gate -- --claims <claims.json> --events <events.json> --episode <ep-…> [--scope <scopeKey>] [--limit n] [--json]`，
只读两个 JSON、不写任何文件；退出 0 = 过检 / 1 = 不过检或读不了。
手动提取一次：`npm run extract:once -- --session <sid前缀> [--scope <scopeKey>] [--write] [--limit n] [--home <DSH_HOME>] [--provider <id>] [--json]`；`--scope` 省略从 `header.cwd` 推；`--write` 才写 longmemory claim store（默认只读预览）
（`plugin/extract-once.mjs`；**只读会话日志、只写 `<home>/context-forge/extract-last.json`，不写 claim store**；设置页显示最近一次）。
会话查找（v1.7-b 修正）：`<home>/sessions/<scope>/<sid>/session.v4.jsonl.zstd` 的 `<sid>` 认混合命名 —— `session-…` 前缀与**裸 UUID** 都认（真实 `~/.dsh/sessions` 506 个会话目录：`session-` 249 / 裸 UUID 182 / 其它 75）；前缀按去掉可选 `session-` 的 id 匹配，`episode = ep-<前8位>`。实测：真实会话 `02cd0466-…`（415 events）+ `--provider user-constraint-extractive --limit 12` → `ok:true, claims:4, accepted:4, errors:[]`（临时 home 跑，未写真实 `~/.dsh`）。

`await checkMemoryConformance(provider, sample)`（**v1.9 起 async**）：
1. `deterministic !== false` 的提供方连跑两次结果逐字节相同（否则 `conformance/nondeterministic`）；`deterministic:false` 只跑一次；`run` 同步/异步（返回 Promise）都接受——调用方必须 `await`；2. 过 `validateRecall`；3. `hit.claimId` 必须在输入 claims 里；4. 给了 `scopeKey` 时命中 claim 的 scopeKey 必须对 viewer **可见**（`isScopeVisible`：同 scope / `u:` 对任意 `w:` / `w:` 祖先对子路径）→ 否则 `conformance/scope-leak`（v1.8）；5. `hit.cite` 必须等于该 claim 某条 support 的 `(episode, seq, quote)` → `conformance/cite-unknown`。
6. 调用示例：`const r = await checkMemoryConformance(p, sample)`（v1.8 之前同步调用、不接 Promise 的代码会拿到 Promise 对象本身，需迁移）。

## 6. 内置算法（默认选择）

| 端口 | id | 选什么 | 声明 |
|---|---|---|---|
| 压缩 | `failure-first-extractive` v1 | failure 边（含 residue/candidate 悬空）→ `evidence` 找到事件 → 错误行（剔 PowerShell 样板）；最近**真人** `user/message`（`source.kind==='user'`） | deterministic=true, usesModel=false, lossless=false |
| 记忆 | `lexical-claim-recall` v1 | ASCII 词 + 中文 2-gram，IDF × kind 权重（antipattern 1.3 / rule 1.15）；作用域严格相等；`invalidated/stale/disputed` 不召回 | deterministic=true, usesModel=false |
| 写侧提取（v1.7-b） | `user-constraint-extractive` v1 | 只看**真人** `user/message`（`source.kind==='user'` 或缺省）：按句切；命中硬约束词（必须/不要/禁止/只能/永远/never/must…）→ `rule`，只命中软约束词（记得/注意/最好/避免/remember…）→ `preference`；`quote` 是归一化事件原文的逐字句子（≤200 码点）；从最新往前装到 `limit`（默认 12）；`scopeKey` 空 → 不产 | deterministic=true, usesModel=false |

预算口径：`contract/tokens.mjs` 的 `estimateTokens`（3 字符 / token；**估算**，字段名一律 `tokensEstimate`）。

v1.6-b 的 `guarantees`：FFE = `["failure","user"]`，UCF = `["user"]`；目录（`buildCatalog`）把它们放在每个压缩算法条目的 `guarantees` 数组里，设置页卡片显示「保证保留：失败教训 · 用户原话」。

## 6.5 记忆自动写入与作用域（v1.8）

**作用域**（`contract/scope.mjs`）：
- `w:<规范化 cwd>` = 工作区（默认写层：盘符小写、`\`→`/`、去尾斜杠）；`u:<user>` = 用户/全局（默认 `u:owner`，小写）。**会话层 `s:` 不进长期 claim store**。
- 存储位置：仍是 longmemory 的一个 claim store `<DSH_HOME>/memory-context` —— **不在工作区里建 `.memory/`**；scope 是 `claim.scopeKey` 字段，工作区/全局在同一库。
- 可见性：同 scope；`u:` 对任何 `w:`；条目 `w:<base>` 对 viewer `w:<base>/...`（子看祖先）；反向/跨域/未知哨兵不可见。
- 晋升 `u:` 沿用 longmemory 证据制（同一 text 在 ≥2 个独立工作区印证；`crossScopePromotion`）；提取器默认只写 `w:`。

**自动触发**（`contract/memory-auto.mjs` + `plugin/memory-auto.mjs`）：
- 策略在 `context-forge.json` 的 `memoryAuto`；默认 `afterTurns:10, afterSteps:100, afterCompressions:5, afterMinutes:0, onSessionEnd:true, onAgentCall:true, enabled:true`。
- 计数是**距上次成功记忆写入（ok:true，含 0 条）的累计**：轮在 `agent/turn-stopping`、步在 `agent/pre-step`（enter）、压缩在自动压缩成功时；任一 ≥ 阈值（OR）→ 在**轮次收尾**执行（pre-step 时本轮新 user 消息还没 append、没有 seq）。
- 只处理 `seq > lastSeq` 的新事件；`episode = ep-<sid8>`、`scopeKey = workspaceScopeKey(session.header.cwd)`；跑选中 `selection.extraction` → `checkExtractionConformance` → 写 claim store（`plugin/memory-store.mjs`：longmemory `createStore().ensureDirs() → putMany("claims") → writeManifest() → verify()`，`LONGMEMORY_STORE_MODULE` 可覆盖；解析不到 → 显式 skipped）。
- 成功（含 0 条）清零计数 + 前移游标（`lastSeq` 取 max）+ 记 `lastRunAt`；失败不清零、不前移（下一轮再试）；任何异常吞掉，不弄坏会话。状态：`<home>/context-forge/memory-auto/<sid>.json`；最近结果：`extract-last.json`（`auto:true, reason, written`）。
- 触发还包括 `agent/disposed`（`onSessionEnd` 兜底）与 host 工具 `memory_extract_now`（`onAgentCall`；`execute(args, exec)` 用 `exec.agent.session`）。手动：`npm run extract:once -- --session <前缀> [--write]`。

## 7. 版本政策

- `CONTRACT_VERSION = 1.9`（v1.0 → v1.1 claim 可选字段 → v1.2 digest/recall → v1.3 provider/registry/selection/conformance → v1.4 设置页目录/推荐/自动策略 → v1.5 压力阀 35% + 增长闸 + 硬顶 → v1.6 digest.covers 覆盖区间 + digestItem.ref 图出处，均**可选**只加不改；一致性加 `conformance/covers-out-of-range`；v1.6-b：`digestRoles` 枚举从 2 类扩成 6 类、`guarantees`、`retention`、`checkRetentionConformance`；v1.6-c：`digestModes`（extractive|generative）、`digestItem.quoted`、conformance 双轨（async）；v1.7：第三类 kind `extraction`（写侧 `run → claims[]`）+ `checkExtractionConformance` + 6 个 `extract/*` 错误码）；
- **v1.9（2026-12-23）**：`checkMemoryConformance` 改 async + 支持 `deterministic:false`（记忆算法现在可以是调模型的异步实现）；新错误码 11 个 → **86**（`memory/policy`, `recall/policy`, `policy/unknown`, `memory/no-scope`, `memory/not-found`, `memory/not-visible`, `memory/invalid-state`, `memory/write-failed`, `memory/store-unavailable`, `store/busy`, `session/not-found`）；`defineAlgorithmPlugin` 的返回值多 `providers`（给 conformance CLI）；其余是宿主侧能力（见 §6.6）；
- **v1.8（记忆自动写入与作用域，2026-12-23）**：`contract/scope.mjs`（`normalizeScopePath`/`normalizeScopeKey`/`parseScopeKey`/`isScopeVisible`/`workspaceScopeKey`/`userScopeKey`）；`SCOPE_KINDS = ["workspace","user"]`（枚举 11 → **12** 组）；新码 `scope/format`（74 → **75**）；`CONTRACT_VERSION 1.7 → 1.8`；`checkExtractionConformance` 的 `allowedScopes`；`checkMemoryConformance` + LCR/RPR 按 `isScopeVisible`（`u:` 全局在工作区可见、`w:` 祖先对子路径可见）；默认选择含 `extraction`（UCE；老配置补默认、显式 null = 关闭）；`contract/memory-auto.mjs` 策略（默认 10 轮 / 100 步 / 5 次压缩，距上次成功写入的累计 OR；0=关；成功清零+前移游标、失败不动）；`plugin/memory-auto.mjs`（`agent/turn-stopping` 增量自动提取、`agent/pre-step` 步数、自动压缩成功计数、`agent/disposed` 兜底、`memory_extract_now` 工具、`extract-last.json`）；`plugin/memory-store.mjs` 写 longmemory claim store（`dsh-gokifu-longmemory/store`；一个写路径）；`extract:once --write`；longmemory `extraction-gate` 的 `allowedScopes:[u:<user>]`、`walk.isScopeVisible` 与 `inject-gate` 统一（提交 `62340b8`）；
- **v1.7-b（写侧完善，2026-12-23）**：`selection.extraction?` 可选 + 新码 `selection/extraction`（73 → **74** 码）；目录第三段「记忆提取」；内置 `user-constraint-extractive` v1；`npm run extract:once`（只读、不写库）+ 设置页最近一次结果；写库前闸门 `claimsGate` + `npm run claims:gate` + `exports["./contract"]`；`contract/wiring.json` 的 `capability`（providers/callers）进 gate E 段；**事件原文口径（v1.7-b 修正）**：`eventText` 把 `tool/call` 的 `arguments`、`assistant/message` 的 `tool-call` 块 `arguments` 也算原文，`eventTextsBySeq(events)` 还把 `tool/result` 并入同一 `callId/toolCallId` 那次调用的 `arguments`（longmemory 的 fact 版本字面量引用它）；`verifyDigest` / `checkExtractionConformance` / `logTextBySeq` 统一用这份口径；longmemory `scripts/archive.mjs` 在写库前经 `src/rooms/extraction-gate.mjs` 按 support-episode 投影调用 `claimsGate`（4b 已接，提交 `eddc3fa`）；
- **只加不改**：新形状/可选字段/新枚举值/新码是 minor；改语义 = 新形状名或新 version + 迁移说明，不在原地改；
- 删字段、改必填、收紧枚举 = 破坏性，必须升主版本并在本文件写明。

## 8. 不在契约里

- 宿主侧（v1.9，不是契约形状，见 design 15 / 台账 `docs/caption/control-manage-ecosystem.md`）：`savePolicy` API + 设置页「运行策略」区（自动压缩 / 自动召回 / 自动写入记忆的开关与常用阈值；只放设置）；每会话诊断 `scripts/context-forge-status.mjs`（`npm run status -- --session <前缀>`）；`memory_search` / `memory_mark` 工具 + `npm run memory -- search|mark`（只改 `claim.state`，不物理删除）；召回前核验 `file-exists` 适用条件（`plugin/claim-validity.mjs`，方向感知）；store 写锁（`withStoreLock`，`.write.lock`，只串行化本包写入者）；`context_compress_now` 工具（手动压缩，不看阈值/开关/模型闸门）+ `timeoutMs` 真执行 + 真实 `elapsedMs`；`defineAlgorithmPlugin` 额外的 `providers` 字段与 `npm run conformance -- <模块>`（`scripts/conformance.mjs`）+ `examples/acme-context-algos`。
- 会话视图（v1.9.5，不是契约形状，见 design 16 / 台账 `docs/caption/session-view.md`）：DSH 会话视图标签栏（`conversation.view` slot，id `context-forge`，order 50）里的「压缩与记忆」页——只显示**本会话状态 + 当前工作区可见的记忆**；新增 API action `sessionStatus {sessionId}`（只读报告 + `scopeKey`）、`memorySearch {sessionId, query?, state?, limit?}`、`memoryMark {sessionId, id, state, reason?}`（async）。服务端自己按 sessionId 解析会话日志 header.cwd 的 `w:<cwd>` scope，不信任前端 scope。

- 压缩已由 `plugin/auto-hook.mjs` 接宿主 `agent/pre-step`；写侧 v1.8 起**自动触发**（`agent/turn-stopping` 的增量提取；旧 D-106「不做自动提取」已被 v1.8 取代；见 §6.5），手动 `extract:once [--write]` 保留；没做算法市场/远端分发（先 §4 的本地选择）；
- 不评价算法质量（谁召回得准是评估，不是契约）；
- 不做跨仓写旧插件的具体文件布局；v2.2 只提供通用的 `protocols` 端口（roots / settled / budget，见
  `docs/design/25-SDK缺口补齐.md`），旧棋谱的 `roots.json` / 中断结算 / 共存预算文件适配仍属于产品/适配层。

## 9. 加一个算法的三步

1. 写 `run(input)`，按 §2 的 `digest` / `recall` 返回（先看 `algorithms/*.mjs` 的例子）；
2. `reg.register(kind, { id, version, title, deterministic, usesModel, run })`；
3. 在测试里对它跑 `await checkCompressionConformance`（async）/ `await checkMemoryConformance`（async，v1.9 起）/ `await checkExtractionConformance`——绿了，用户就能通过 `selection` 选它（extraction 走可选的 `selection.extraction`）。
4. 第三方插件作者：`export const { name, apply, providers } = defineAlgorithmPlugin({...})`，跑 `npm run conformance -- <模块路径>`；示例见 `examples/acme-context-algos/index.mjs`。
