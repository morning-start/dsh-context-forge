# dsh-context-forge

> 2026-12-23 改名：项目 **dsh-context-forge**，npm 包 **`@morning-start/dsh-context-forge`**（原名 `dsh-compress-memory-container`）。
> 仓库目录名保持 `dsh-compress-memory-container` 不变；历史设计 / 台账里的旧名是当时的记录，不改写。
> 配置 / 状态 / digest 的旧名只做**一次性兼容读**；映射与兼容规则见 [docs/design/11-改名-context-forge.md](docs/design/11-改名-context-forge.md)。

压缩（`dsh-GOkifu-compact`）与记忆（`dsh-GOkifu-longmemory`）之间的**接线层**：
一份契约、一个接线闸门、一个只读对账探针。**不改那两个插件**——它们各有自己的仓。

## 项目结构（pnpm workspace）

本仓是 **pnpm workspace**（`pnpm-workspace.yaml` → `packages/*`）：主包在根目录，**一个 SDK 子包**放在 `packages/sdk`。SDK 分两半：
**独立半（kit）** = 契约 + 端口 + 编排 + 基础流程 + 基础设施 + 测试支撑（不装宿主也能用）；
**接入半** = `service.mjs` / `authoring.mjs`（第三方算法插件接入 `contextForge` 服务）。**不含任何算法实现**。

```
dsh-context-forge/                       @morning-start/dsh-context-forge 0.2.0（根 = DSH 主包：index.js / client.js / cordis.patch.yml）
├─ algorithms/                          内置算法（根主包自己的 provider，不属于 SDK）：FFE / UCF / GFC / GRD / HS / SHS / TOC / OM / LCR / RPR / LGR / MER / HR / UCE / MEE + index.mjs（REGISTRY / BUILTIN / DEFAULT_SELECTION）
├─ plugin/                              DSH 适配层（api / auto-hook / compress-core / memory-auto / recall-inject / claim-store / memory-tools …）
├─ scripts/                             CLI 与门禁（wiring / gen-closed-set / extract-once / algo-* / memory / conformance / context-forge-status …）
├─ test/                                node:test 用例（341 条）
├─ examples/acme-context-algos/         第三方算法插件示例（只依赖 SDK；conformance CLI 的验收对象）
├─ examples/standalone-kit/             不装 DSH/宿主，普通 Node 跑 SDK 基础流程（contract + flows + testing）
├─ contract-shim.mjs                    旧出口 ./contract → @morning-start/dsh-context-forge-sdk/contract/index.mjs（longmemory 兼容）
├─ packages/
│  └─ sdk/                              @morning-start/dsh-context-forge-sdk 0.6.0（唯一子包，零第三方依赖、不 import DSH）
│     ├─ index.mjs                      入口：重导出 contract/index + service + authoring（不重导出任何算法）
│     ├─ service.mjs                    宿主服务形状 / createProviderService / CONTEXT_FORGE_SERVICE（"contextForge"）
│     ├─ authoring.mjs                  第三方接入：defineAlgorithmPlugin(...) → { name, apply }
│     ├─ contract/                      契约层（零外部依赖；含 auto/memory-auto/recall 策略、settings schema、夹具）
│     │   ├─ names.mjs / validate.mjs / scope.mjs / conformance.mjs / provider.mjs / registry.mjs …
│     │   ├─ closed-set.json / schema.json / wiring.json
│     │   └─ fixtures/
│     ├─ infra/                         基础设施：paths / atomic / state-store / auto-state / algorithm-settings / claim-store / memory-store / claim-reconcile / claim-validity / claim-store-port
│     ├─ engine/                        一次动作的编排：surface-range / compress（attemptCompression）/ extract / recall
│     ├─ ports/                         Clock / Logger / State / ClaimStore / HostPorts 形状 + 默认实现
│     ├─ flows/                         createContextForgeEngine（beforeModelStep / compressNow / recall / extract / resetSession）+ session（openSession：SessionContext 领域服务）+ memory-auto / lifecycle
│     ├─ testing/                       conformance 重导出、fake session、fake host、内存 state/store
│     └─ index.mjs / service.mjs / authoring.mjs   入口 + 接入半
└─ docs/                                设计（design/）与台账（caption/）
```

依赖方向：根主包 → `@morning-start/dsh-context-forge-sdk`；根包内 `algorithms → SDK contract`（只用 `…-sdk/contract/*` 子路径）；SDK 的 kit 层（contract/infra/engine/ports/flows/testing）只互相依赖（包内相对路径），**不得 import 接入半 / DSH / Cordis / 第三方包**；`contract` 谁都不依赖。
SDK = 通用层（契约 + 端口 + 编排 + 流程 + 基础设施 + 接入面）；算法 = 根主包自己的内置 provider（`algorithms/`），**不进 SDK**。
边界靠目录 + 测试守（`test/workspace-structure.test.mjs`：全 SDK 只 import node://包内相对；kit 不得 import service/authoring/index；SDK 里不得有 algorithms；根 algorithms 只 import SDK contract）；独立使用由 `test/sdk-kit.test.mjs` + `examples/standalone-kit/run.mjs` 验。分层与逐文件归属：[docs/SDK.md](docs/SDK.md)。

`pnpm install` 建立 workspace 链接（`workspace:*`）；`pnpm pack` / `pnpm publish` 会把 `workspace:*` 改写成实际版本（root → sdk 0.6.0）。
**发布（SDK / 插件分开）**：同一个 [.github/workflows/release.yml](.github/workflows/release.yml) 按 tag 分流：
- 只发 SDK：`sdk-v<SDK 版本>`（如 `sdk-v0.6.1`），只执行 `publish-sdk`；
- 只发插件：`v<插件版本>`（如 `v0.2.1`），只执行 `publish-plugin`；
- 同时发：先推 `sdk-v*`，等 SDK 在 npm 可见后再推 `v*`；workflow 会校验 tag 与各自 `package.json` 的版本一致。
- npm 上两个包的 Trusted Publisher 仍指向同一个 `release.yml`，不需要改 npm 配置。
- 根插件依赖 SDK 的 `workspace:*` 会在发布时改写为当时 `packages/sdk/package.json` 的版本；SDK 单独发新版不会改已发布的插件依赖。
常用：`pnpm install`、`pnpm test`（根，341 条）、`pnpm run gate`、`pnpm -r list --depth -1`、`node examples/standalone-kit/run.mjs`。

## SDK：第三方算法插件快速接入

`@morning-start/dsh-context-forge-sdk` 是第三方算法插件的唯一依赖。宿主 `@morning-start/dsh-context-forge` 在 apply 里用 `ctx.provide("contextForge", createProviderService({ registry }))` 暴露注册面；第三方把已有算法按契约包一层、用 `defineAlgorithmPlugin` 导出成普通 DSH 插件即可：

```js
// 第三方插件 index.mjs —— 只依赖 SDK
import { defineAlgorithmPlugin } from "@morning-start/dsh-context-forge-sdk";

const compressor = { id: "acme-summarize", version: 1, title: "ACM 摘要压缩", deterministic: false, usesModel: true, run: async (input) => ({ /* 返回 contract 的 digest */ }) };
const recaller  = { id: "acme-recall", version: 1, title: "ACM 召回", deterministic: true, usesModel: false, run: ({ claims, query, scopeKey, budgetTokens, limit, now }) => ({ /* 合法 Recall */ }) };

export const { name, apply } = defineAlgorithmPlugin({
  name: "acme-context-algos",                       // 第三方插件自己的 DSH 插件名
  compression: [compressor],
  memory: [recaller],
  // extraction: [ … ] 也可以
});
```

- `defineAlgorithmPlugin` 在创建期就把每个 def 过 `defineCompressionAlgorithm` / `defineMemoryAlgorithm` / `defineExtractionAlgorithm`（不合格立刻 `provider/invalid`）。
- `apply(ctx)`：有 `contextForge` 服务 → `service.register(kind, def)` 进宿主的**同一个 registry**；还没出现 → `ctx.inject(["contextForge"], cb)` 等宿主后加载。没装宿主则静默返回（第三方自己的独立功能不受影响）。
- 注册成功后：设置页「压缩算法 / 记忆算法 / 记忆提取」目录自动多出你的条目、可被选中；选中后自动压缩（`agent/pre-step`）、自动召回（`agent/pre-step`）、自动提取（`agent/turn-stopping`）与写库，全部沿用同一套契约/一致性闸门/编排，无需改宿主代码。
- 卸载/热重载：`ctx.effect` 清理里逐个 `handle.unregister()`（注册表恢复）；注册撞已有 id → `provider/duplicate` 并回滚本插件已注册的条目。
- 只要契约校验/一致性（不接入编排）：直接子路径 `…-sdk/contract/validate.mjs`、`…-sdk/contract/conformance.mjs` 等（零依赖）；内置实现可作参考：本仓根主包的 `algorithms/…`（不属于 SDK 发布物）。
- **验收**：`defineAlgorithmPlugin` 的返回值除 `name`/`apply` 外还导出 `providers`（v1.9）；第三方在仓库里跑 `npm run conformance -- <模块路径>`（`scripts/conformance.mjs`）对三类算法各跑一遍 `check*Conformance`（记忆一致性 v1.9 起是 async，支持 `deterministic:false` 的异步/调模型实现）。示例：`examples/acme-context-algos/index.mjs`（只依赖 SDK；三端口全过）。

### 不接宿主，直接用 SDK 的基础流程

SDK 的 kit 层（`contract` / `ports` / `infra` / `engine` / `flows` / `testing`）不依赖宿主，普通 Node 里就能跑。注入 registry 与端口即可：

```js
import { createRegistry } from "@morning-start/dsh-context-forge-sdk/contract/registry.mjs";
import { createContextForgeEngine } from "@morning-start/dsh-context-forge-sdk/flows";
import { createFileStateStore } from "@morning-start/dsh-context-forge-sdk/infra";

const engine = createContextForgeEngine({
  registry: createRegistry({ compression: [...], memory: [...], extraction: [...] }),
  config: { selection: { compression: "my-compressor", memory: "my-recall", extraction: "my-extractor" } },
  ports: {
    clock: { now: () => Date.now() },
    state: createFileStateStore({ dir: "/path/to/state" }), // 或 createMemoryStateStore()
    store: myClaimStore,                                    // { read(), write(claims,{at}) }
  },
});

await engine.beforeModelStep({ sessionId, session, events, usage: { promptTokens, windowTokens } }); // 自动压缩一步
await engine.compressNow({ sessionId, session, events, windowTokens });                             // 手动压缩一次
await engine.recall({ sessionId, query, scopeKey, claims });                                         // 召回
await engine.extract({ sessionId, events, scopeKey });                                               // 提取（有 store 就写）
```

可运行示例：`node examples/standalone-kit/run.mjs`（输出 `"ok": true, "dshLoaded": false`）。端口形状、状态键、原因码与逐文件归属见 [docs/SDK.md](docs/SDK.md)。

## 常用命令

```bash
npm test        # 327 条：契约校验、夹具、门禁 CLI、对账探针、插件 API/客户端/钩子/区间、写侧（提取器/extract:once/claimsGate）、自包含 claim store、召回注入、策略/诊断/记忆管理/写锁/生成式压缩/conformance、SDK 独立流程/端口/边界/领域服务、claim 生命周期状态机、新增内置算法、写侧对账/双时态/整合反思/原文回溯/分层摘要
npm run gate    # 接线闸门：扫真实棋谱，A–E 五段全绿才 exit 0（E 段 = 写侧能力 providers/callers）
npm run reconcile  # 只读对账：两侧根是否一致、图侧四数、记忆侧在不在
npm run reconcile:claims -- --claims <file.jsonl> [--root <棋谱根>]   # claim 侧：结构 + 回指 + 重复
npm run claims:from-store -- --store <记忆库根> --out <file.jsonl>   # 真实 claim → 信封
npm run algo:compress -- --session <sid前缀> [--budget 500]          # 内置压缩：失败优先抽取式（FFE）
npm run algo:recall -- --store <记忆库根> --query "<问题>" [--scope w:...] [--budget 300]  # 内置记忆：词面召回（LCR）
npm run extract:once -- --session <sid前缀> [--scope <scopeKey>] [--write] [--limit 12] [--json]   # 写侧：手动提取一次（默认只读预览不写库；--write 写库；--scope 可从 header.cwd 推）
npm run claims:gate -- --claims <claims.json> --events <events.json> --episode <ep-…> [--scope <w:...>] [--limit n] [--json]  # 写库前闸门（只读）
npm run contract                            # 契约目录：版本、形状、枚举、已注册算法、默认选择（--json 机读）
npm run status -- --session <sid 前缀> [--json]   # A3：按会话诊断「为什么没压 / 没召回 / 没写入」（只读；--home 可指定）
npm run memory -- search --cwd <dir> [--query <词>] [--json]          # B1：列/搜当前 scope 可见的记忆（含已失效）
npm run memory -- mark --cwd <dir> --id <claim id> --state <state>    # B1：改 claim.state（invalidated 等 → 不再召回）
npm run conformance -- <模块路径> [--json]                              # C2：第三方算法一致性验收；示例 examples/acme-context-algos
```

契约总纲在 [docs/contract.md](docs/contract.md)。三步走的进度：

| 步 | 状态 | 落在哪 |
|---|---|---|
| ① 完成契约 | ✅ v2.0（含 v1.7-b / v1.8 / v1.9） | 14 形状 / 13 枚举 / **87 码**；v1.9 多 11 个管理/策略/会话错误码、`checkMemoryConformance` 改 async 并支持 `deterministic:false`、`defineAlgorithmPlugin` 导出 `providers`；端口 `provider.mjs`（compression / memory / **extraction 写侧**）、注册表 `registry.mjs`、选择 `selection.mjs`、一致性 `conformance.mjs`；v1.6 加 `digest.covers`/`digestItem.ref`/role 六类/`guarantees`/`retention`/`mode`/`quoted`；v1.7 加 `extraction` kind + `checkExtractionConformance`；**v1.7-b** 加可选 `selection.extraction`、目录第三段、内置 `user-constraint-extractive`、`extract:once`、写库前闸门 `claimsGate`；**v1.8** 加 `packages/sdk/contract/scope.mjs`（`w:`/`u:` 作用域、可见性）、`SCOPE_KINDS`（12 枚举）、`scope/format`（75 码）、`checkExtractionConformance` 的 `allowedScopes`、一致性/召回按可见性、默认选择含 `extraction`（UCE）、`packages/sdk/contract/memory-auto.mjs`（10 轮/100 步/5 次压缩）、自动记忆写入钩子与 `memory_extract_now` 工具、`extract:once --write`；**v2.0** 加可选 `provider.settings`（每算法可调参数 schema）+ `contract/algorithm-settings.mjs`（normalize/validate）+ `settings/invalid`（87 码）+ `settingTypes`（13 枚举） |
| ② 补默认压缩与记忆能力 | ✅ | 内置 FFE/UCF/GFC/GRD/HS/SHS/TOC/OM（压缩）/ LCR/RPR/LGR/MER/HR（记忆读取）/ UCE/MEE（记忆写入）已按端口定义并注册进 `REGISTRY`；默认选择 = 三类各取 recommended（当前 GFC + HR + UCE） |
| ③ 多个算法、用户自选 | 🟡 机制就绪 + 示例第三方插件（`examples/acme-context-algos` 过 conformance；**未真机接入**） | `createRegistry(BUILTIN)` → `register` → `resolveSelection({compression, memory, extraction?}, reg)`；验收用 `npm run conformance -- <模块>` |

## 设置页插件（v1.6；v1.8 起两组：压缩 + 记忆；v1.9.10 起移到左侧导航）

本仓现在同时是一个 DSH bundle：`package.json` 里有 `dsh.bundle.patch`（`cordis.patch.yml`）与 `dsh.client`；
Host 半边（`index.js`）注册 `POST /context-forge/api`；Client 半边（`client.js`）注册左侧导航入口 `sidebar.panellist` + 全局主面板 `main`（key `context-forge`），页面标题「压缩与记忆」—— v1.9.10 起不再往 `settings.section` 注册。

- **页面**：两组 —— 「压缩算法」+ 「记忆」组（组内两个子块：**记忆算法 · 读取（召回）** / **记忆提取 · 写入（提取）**；同一份记忆的两个算法位）。每张卡有 标题 / id / 确定性·是否调模型 / 一句话介绍 / **擅长** / 详细说明；压缩算法还显示**保证保留**（`guarantees`）与自动触发阀位；「记忆提取」默认选内置 `user-constraint-extractive`（v1.8），另有「不提取（关闭记忆写入）」radio（保存 `extraction:null`）。**设置页只放设置**（v1.9.1 / D-123 起顶部不再展示任何状态行：状态只在 `state` API 的 `memoryAuto` / `lastExtraction` / `recall` / `lastRecall` 与磁盘状态文件里）。v1.9.4 起末尾新增 **「运行策略」区**（只放设置）：自动压缩（开关 / 压力阀 / 超时 / 是否允许调用模型的压缩算法）、自动召回（开关 / 预算 / 条数）、自动写入记忆（开关 / 每 N 轮），走 `POST {action:"savePolicy"}`；「恢复默认」只清算法选择、不再删这些策略（A1）。v1.9.10 起每张算法卡片可点开进入**算法详情页**（按 descriptor 的 `settings` schema 生成参数表单 → `saveAlgorithmSettings` / `resetAlgorithmSettings`）；改过的算法卡片显示「已自定义 N 项」。
- **推荐**：只有描述符里写了 `pairedWith` 的成套算法才显示「★ 推荐搭配：…」——今天只有 FFE ↔ LCR 这一对；
  `user-constraint-first` 与 `rule-recency-recall` 是普通算法，没有推荐，只展示擅长。
- **保存**：选择写入 `<DSH_HOME>/context-forge.json`（`{version:1, selection:{compression, memory, extraction?}}`；旧名 `compress-memory-container.json` 一次性兼容读，保存后迁移并删旧文件）；「恢复默认」只清掉 `selection`（**v1.9.4 / A1 起**保留 `autoPolicy` / `memoryAuto` / `recall` 等其它字段；没有其它字段时才删文件）。v1.9.10 起参数存 `algorithmSettings[kind][id]`（只存动过的算法；等于默认自动删条目），新 API action `saveAlgorithmSettings` / `resetAlgorithmSettings`；`state` 响应多 `algorithmSettings`（有效值），`catalog` 多 `settings`（schema）。策略区的保存走 `POST {action:"savePolicy", policy:{autoPolicy?,memoryAuto?,recall?}}`（partial 与当前值合并后校验）。
  `state` / `save` / `reset` / `savePolicy` / `saveAlgorithmSettings` / `resetAlgorithmSettings` / `extract` 全走同一个 POST 接口（只收 POST + application/json）。
- **自动压缩生效（已定）**：**替换式**——历史中段（头保护 system/developer、尾保护最近 N 轮、工具配对整对）换成一条 `digest` 清单消息；幂等键 `source.digestHash`；每会话状态（autoRuns/基线/增长/连败）存 `<DSH_HOME>/context-forge/auto/<sid>.json`。纯函数在 `packages/sdk/contract/digest-message.mjs`、`packages/sdk/contract/auto-range.mjs`、`plugin/auto-state.mjs`；设计见 [docs/design/05-自动压缩生效设计.md](docs/design/05-自动压缩生效设计.md)。**已接宿主 `agent/pre-step`**（`plugin/auto-hook.mjs`，经 `index.js` 用 `ctx.on` 注册；`autoPolicy.enabled` 默认开（2026-12-23 改），显式 `enabled:false` 时只透传、不写状态）；**已在沙盒 DSH 0.3.0-rc.4 实机验证**：真实 usage 触发 → 压缩算法 → `session.append("user/message", digest, {surfaceOp:{op:"replace",startSeq,endSeq}, sourceEventSeqs})` 原位替换 surface 并落盘；**v1.6 增量**：头部之后的 digest 当已折叠边界保护（每段只摘一次），digest 带 `covers`（头里也写 `covers="8-29"`，落进 `source.covers`）：surface 15 个节点 → 8 个，下一个请求 prompt 16092（不压约 18670；净丢 2578、新注入 2590）（2026-12-23，`docs/caption/sandbox-live-verify.md`）。
  实机修正了一条设计假设：`agent/pre-step` 的 `decision.messages` **只是本步新认领的消息**，不是完整历史 —— 替换走 `plugin/surface-range.mjs` 在 `session.surface.nodes` 上选区间、再用 `surfaceOp replace` 追加。
- **自动压缩边界**：设计见 [docs/design/04-自动压缩限制.md](docs/design/04-自动压缩限制.md)，可执行策略在 `packages/sdk/contract/auto.mjs`：**默认开**（2026-12-23 起；`enabled:false` 可显式关）；**压力阀默认 35%（每个压缩算法可自带 `autoTrigger.pressureThreshold` 覆盖）→ 增长闸 `min(绝对上限, 窗口×5%)`（绝对上限默认 40000，算法可自带 `autoTrigger.growthFloorTokens` 覆盖）→ 硬顶 50% 不等增长 → 80% 让路原生压缩**；目标压回 30%。设置页每个压缩算法卡上显示它的有效阀位。每算法可调参数（v1.9.10）见设计 21：描述符 `settings` schema → 详情页表单 → `algorithmSettings` → `run(input).settings`。
- **已验证（沙盒 DSH 0.3.0-rc.4，独立 DSH_HOME）**：设置页「压缩与记忆」真实 GUI 渲染；单选 UCF → 保存 → 配置文件落盘；自动压缩真实触发一次并落盘 replace 事件；下一轮步数冷却拦住重复压缩，会话正常。
- **真实 desktop profile（2026-12-23，v1.9.1 / `@morning-start/dsh-context-forge@0.1.2`，DSH 0.3.0-rc.4）**：从 npm registry 装进 desktop profile（`application:"applied"`；备份 `~/.dsh/backups/ab-smoke-20261223-205040/`）；设置页真实 GUI 校验（3 个子块、radio 选中正确、无状态行、无 `[data-forge-last]` 等元素）；`memoryAuto.afterTurns` 默认 10 → 真实会话第 10 轮触发自动提取，0.1.1（内置 claim store）后 `written:1`：`~/.dsh/memory-context/claims/x-cb895b2b97aef070.json`（rule，`提交前必须跑测试。`，episode `ep-fc5d77df` seq 9，scope `w:e:/Workplace/extension/dsh/dsh-compress-memory-container`）；随后**新会话**问「提交前必须做什么？请只回答一句话。」→ `recall-last.json` `ok:true, algorithm:"lexical-claim-recall", hits:1, claimIds:["x-cb895b2b97aef070"], tokensEstimate:14, budgetTokens:300`；新会话 `user/message` 事件（seq 10）是 `source:{kind:"dsh-context-forge", form:"recall"}` 的召回消息，模型答「提交前必须运行测试。」详见 `docs/caption/self-contained-recall.md`。
- **尚未验证 / 已知边界（v1.9.4 后）**：本机 desktop profile 的 `autoPolicy` 被设成 `enabled:false`（保险阀：压缩仍交给已装的 `dsh-gokifu-compact@1.21.1`，避免两个 `agent/pre-step` 同时 replace 的未测共存）⇒ **两个自动压缩同时开 / 连续多轮自动压缩 未实测**；`afterSteps` / `afterCompressions` 的真实触发、`agent/disposed`、`memory_extract_now` 工具的真机触发未单独验（单测有）；记忆管理有 host 工具 / CLI（`memory_search` / `memory_mark`，`npm run memory`）与**会话视图「压缩与记忆」里的列表/搜索/停用/恢复**（v1.9.5 已在沙盒真机验证）；`validity` 只核 `file-exists` 适用条件（双时态失效 / supersedes 未做）；写锁只串行化本包写入者（longmemory 自己的写入不走这把锁）；设置页的「运行策略」区仍未在沙盒里点过（`npm run status` 仍是 CLI 单测）；真实 desktop profile 仍装旧 `0.1.2`（新结构未发布）。`npm test` 261 条、`npm run gate` PASS。

从 npm 安装（已发布 `0.1.2`，`latest`；`plugin_manager install_bundle` 可热应用，升级需先 `remove_bundle` 再装）：

```bash
dsh plugin --profile desktop add @morning-start/dsh-context-forge
```

本地开发也可以直接装本仓目录：

```bash
dsh plugin --profile desktop add <本仓绝对路径>
```

仓库里今天自带 5 个算法：压缩 = `failure-first-extractive`（FFE，与 LCR 成套）/ `user-constraint-first`（UCF，独立）；
记忆 = `lexical-claim-recall`（LCR，与 FFE 成套）/ `rule-recency-recall`（RPR：规则·偏好 + 时间衰减，独立）；
写侧提取 = `user-constraint-extractive`（UCE v1：真人约束句 → rule/preference，逐字 quote，独立）。
默认选择是 GFC + HR + UCE（由生命周期 recommended 决定；v1.8 起 extraction 默认选中内置 UCE，老配置缺 extraction 字段也补默认；显式 `extraction:null` = 关闭）。

## 内置算法（v1.6 起按端口定义并注册；v1.7-b 加写侧）

本仓自带十二个可用的算法实现（根主包 `algorithms/`：压缩 7 · 记忆 5 · 写侧提取 2），注册表唯一一份在 `algorithms/index.mjs`。默认压缩/记忆仍为确定性、不调模型；`structured-handoff` / `hierarchical-summary` 与 `user-model-evidence-extraction` 声明 `usesModel:true`（有模型时更好，没有模型时前者退回逐字锚点、后者返回空数组）：

| 端口 | 内置实现 | 选什么 / 怎么排 | 不变量（可被退出码证明） |
|---|---|---|---|
| 压缩 | `failure-first-extractive`（FFE） | ① 图里的 failure 边（含 residue/candidate 悬空边）→ 用边 `evidence` 找到事件 → 取「错误行」（剔掉 PowerShell 样板行）；② **真人** `user/message`（`source.kind==='user'`）最近两条 | 每项 `text` 都是该 seq 事件原文（归一化后）的**逐字子串**；超预算先保 failure，丢掉的进 `dropped` |
| 记忆 | `lexical-claim-recall`（LCR） | ASCII 词 + 中文 2-gram，IDF 求和 × kind 权重（antipattern ×1.3、rule ×1.15）；作用域**严格相等**；`invalidated/stale/disputed` 不召回；按分数装进预算 | 每个命中带 `cite{episode,seq,quote}`；预算内、不跨域 |
| 写侧提取 | `user-constraint-extractive`（UCE v1） | **真人** `user/message`（`source.kind==='user'` 或缺省）按句切；硬约束词（必须/不要/禁止/只能/永远/never/must…）→ `rule`，只命中软约束词（记得/注意/最好/避免/remember…）→ `preference`；无约束词不产；从最新往前装到 `limit`（默认 12）；`scopeKey` 空 → 不产 | 每条 `support.quote` 逐字来自该 seq 事件（`normalizeText(eventText)` 子串、≤200 码点）；`claim.scopeKey === sample.scopeKey`；`claims.length ≤ limit`；同输入两次 JSON 相同；`checkExtractionConformance` 绿 |
| 压缩 | `structured-handoff`（SHS，生成式） | 确定性锚点（goal / user / constraint / failure / decision，全部 `quoted:true`）+ 可选模型概括句（`quoted:false`，仍挂真实 seq）；模型不可用/报错时只用锚点 | `digest.mode="generative"`；`quoted:true` 的项仍逐字；模型把非逐字文本标成 `quoted:true` 时自动降级；`guarantees:["goal"]` |
| 压缩 | `tool-output-compact`（TOC） | 长 `tool/result` 按「错误 → 退出码 → 摘要 → 头部 → 尾部」每个事件最多 `maxLinesPerEvent` 行；短于 `minEventChars` 不选；不调模型、不改写 | 抽取式逐字；`verifyDigest` 全项通过；失败行优先装预算 |
| 压缩 | `hierarchical-summary`（HS，生成式 / 对象会话） | 在 SHS 之上用 session state 维护摘要树：每次 compress 记 level 1 节点（带 covers/items），同层 3 条由模型（或截断拼接）合并成 level+1，最高 4 层；`reinject` 把 level 2+ 上层摘要补注入 | digest 仍为 generative；`quoted:true` 逐字；无模型退化；原文用 `context_restore` 取回 |
| 记忆 | `semantic-hybrid-recall`（HR） | 融合词面 IDF、证据（多出处/semantic）、新近（occurredAt 衰减）、图锚定（edgeId/nodeId）、`claim.importance`、`_store.links` 笔记链接；宿主提供 `embedding` / `rerank` 端口时再叠加向量相似度与重排；无端口时是确定性混合排序 | 只召回可见 scope 的 observed/candidate/semantic；cite 来自 support；预算超出记 `dropped.count`；没有 embedding 端口时不要求向量 |
| 写侧提取 | `user-model-evidence-extraction`（MEE，生成式） | 调用「记忆」角色模型从用户/助手/工具事件抽 fact / rule / preference / antipattern / pattern；每条必须带逐字 `quote`；可用 `op`（add/update/delete）、`targetClaimId`、`importance` 提示写侧对账与排序；无模型/输出非 JSON → `[]` | quote 必须是事件原文子串，不合格整条丢弃；scope/episode/limit 过 `checkExtractionConformance` |

两块输出都有契约形状与校验器：`digest`（`validateDigest` + `verifyDigest`）、`recall`（`validateRecall`）。
CLI 退出码 = 校验结果：`algo:compress` 红 ⇒ 引文不是原文；`algo:recall` 红 ⇒ 命中形状/cite 坏。
压缩已由 `plugin/auto-hook.mjs` 接宿主 `agent/pre-step`；写侧提取 v1.8 起**自动触发**（`agent/turn-stopping`：距上次成功记忆写入 10 轮 / 100 步 / 5 次压缩任一达到即增量提取；`extract:once --write` 手动保留）。旧 D-106「不做自动提取」被 v1.8 取代。

## 写侧（v1.7-b + v1.8 自动写入）：自动触发、手动命令、写库前闸门

- **`extract:once`**（`scripts/extract-once.mjs` + `plugin/extract-once.mjs`）：`--session <sid前缀> [--scope <scopeKey>] [--write] [--limit 12] [--provider <id>] [--home <DSH_HOME>] [--json]`。不给 `--scope` 时从会话 `header.cwd` 推 `w:<规范化 cwd>`（与自动同规则）；默认只读预览不写库，`--write` 走与自动同一条「提取→过检→写 longmemory claim store」；`plugin/api.mjs` 的 `action:"extract"` 返回同结构（也可传 `--provider` 指定）。
  读会话日志 → 取 `selection.extraction`（或 `--provider`）→ `run` → `checkExtractionConformance` → 输出
  `{provider, claims, accepted, errors[], elapsedMs}`；**只读、不写 claim store**，只把最近一次结果写到 `<DSH_HOME>/context-forge/extract-last.json`。
  `plugin/api.mjs` 的 `action:"extract"` 返回同结构；设置页显示最近一次。**会话查找（v1.7-b 修正）**：`<home>/sessions/<scope>/<sid>/session.v4.jsonl.zstd` 的 `<sid>` 认混合命名 —— 真实 `~/.dsh/sessions` 506 个会话目录里 `session-` 前缀 249、裸 UUID 182、其它 75，旧实现只认 `session-` 前缀会漏掉裸 UUID（如 `02cd0466-…`）；前缀按去掉可选 `session-` 的 id 匹配，episode = `ep-<前8位>`。
- **写库前闸门**（本仓侧）：`claimsGate(claims, sample)` 从 `@morning-start/dsh-context-forge/contract`（`package.json` 的 `exports["./contract"]`）导出 ——
  把一批已经产出的 claims 包成一次性 extraction provider 走同一个 `checkExtractionConformance`，返回 `{ok, errors, checked}`；
  只判别、不写库（不绿就不写由调用方决定）。CLI `npm run claims:gate -- --claims <claims.json> --events <events.json> --episode <ep-…> [--scope <w:...>] [--limit n] [--json]`，退出 0/1。
  **跨仓接线（longmemory 提交 `eddc3fa`）**：longmemory `scripts/archive.mjs` 在 `store.putMany("claims", …)` 之前调 `src/rooms/extraction-gate.mjs`（按 support-episode 投影调 `claimsGate`）→ 不绿 `summary.claimsGate.ok:false` 且本批 claims 不写；容器包解析不到时显式 `skipped`（`available:false`）、claims 照写。
- **事件原文口径（v1.7-b 修正，`eventTextsBySeq`）**：`tool/call` 的 `arguments`、`assistant/message` 里 `tool-call` 块的 `arguments`、`tool/result` 并入同一 `callId/toolCallId` 那次调用的 `arguments` 都算该事件的原文；否则 longmemory 的 fact（版本字面量）claim 会被误判 `extract/quote`。

- **沙盒实机（2026-12-23，`dsh_sandbox` 的 `verify` 沙盒 · port 3100 · DSH 0.3.0-rc.4）**：设置页第三组「记忆提取」渲染 UCE 卡、可点选（初始不默认选中）、保存后 `context-forge.json` 的 `selection.extraction = "user-constraint-extractive"`；把真实 415 事件会话日志（只读复制）放进沙盒 home 后，`POST /context-forge/api {action:"extract"}` 带/不带 provider 都 `ok:true · claims 4 · accepted 4 · errors:[]`（42–44ms）；刷新后设置页 `[data-cmc-last]` 显示「上次提取：user-constraint-extractive · accepted 4/4 · 42ms」；沙盒 home 没有 `memory-context/`（不写 claim store）。**沙盒没有长会话不是限制**：`extract` 的输入只是 `<home>/sessions/<scope>/<sid>/session.v4.jsonl.zstd` 日志文件 —— 复制真实会话进去或合成同格式 log 即可（沙盒聊天不参与写侧）。

### v1.9 · 自包含 claim store + 召回接线（设计 12）

- **为什么**：真实 desktop profile 从 npm 装 `@morning-start/dsh-context-forge@0.1.0`（v1.8）后，默认阈值（10 轮 / 100 步 / 5 次压缩）在真实会话里确实触发了自动提取，但写库失败：`Cannot find package 'dsh-gokifu-longmemory'`（longmemory 不是 npm 包，`engines.dsh` 也只声明到 `<0.3.0-0`；当前 DSH 0.3.0-rc.4）⇒ 只装本包 = 提取得出、写不进去、也没有召回注入（读了设置页的「读取（召回）」只被 CLI 用到）。
- **写库自包含**：新增 `plugin/claim-store.mjs`（`createClaimStore` / `readClaimsFromStore`）。`claims/<id>.json`（深排序 + 2 空格 + 结尾换行、`_store.createdAt/updatedAt`）+ `journal/archive.jsonl` + `manifest.json`（version/schemaVersion/schema/user/pathPolicy/counts/files/bytes/checksums）与 longmemory `src/rooms/persist.mjs` 同格式同字节：同内容重放 = `unchanged`（不写盘、时钟不漂、manifest 不重写）、原子写、旧文件坏 JSON 拒绝覆盖；`verify()` 能红（篡改 checksum / 缺 manifest / 坏 claim）。`plugin/memory-store.mjs` 默认用内置 store，不再 `import` longmemory 包；`LONGMEMORY_STORE_MODULE` 仍可显式覆盖。longmemory 装回来时它的 `verify/list` 能直接读同一个库（测试里交叉验证）。范围：不做 longmemory 的双时态失效 / 派生索引 / trials / bundle。
- **读侧召回注入**：新增 `plugin/recall-inject.mjs`；`index.js` 在 `agent/pre-step` 挂第三个监听。`next()` 得 `kind:"enter"` 后取本步最后一条真人 user 消息为 query → `registry.select("memory", selection.memory)`（LCR / RPR 随你选）→ 读 `<home>/memory-context` 的 claims → 命中按 `isScopeVisible` + 预算（默认 300 tokens / 5 条）装盘 → 追加一条 `role:"user"` 消息（`source:{kind:"dsh-context-forge", form:"recall", …}`，与 digest 同构；UCE 只认真人消息，不会把召回消息再提取一遍）→ 返回带 messages 的 decision。每会话同一 claim 只注入一次（状态 `<home>/context-forge/recall/<sid>.json`）；`context-forge.json` 的 `recall` 默认 `{enabled:true, budgetTokens:300, limit:5, perClaimOnce:true}`；没 cwd / 没库 / 没命中 / 出异常 → 原样返回 decision。最近一次召回写 `<home>/context-forge/recall-last.json`（**全局最后一条，谁最后跑谁覆盖**）；`state` API 增 `recall` / `lastRecall` 供诊断，**设置页不展示状态行**（顶部状态区整块移除：设置页只放设置）。
- **信息归属（别混）**：`context-forge.json` 的 `selection` / `memoryAuto` / `recall` / `autoPolicy` = **全局**（profile 级，`<DSH_HOME>`，所有会话/工作区共用）；`memory-auto/<sid>.json`（提取计数+游标）、`recall/<sid>.json`（已注入 claim）、`auto/<sid>.json` = **每会话**；`<home>/memory-context` = **全局一份库**，每条 claim 的 `scopeKey`（`w:<cwd>` / `u:<owner>`）才是工作区/全局的归属；`extract-last.json` / `recall-last.json` 只是**全局 last-writer-wins 的运行结果**，不代表某会话/某工作区 —— 不放在设置页展示。
- 当时契约版本仍是 1.8（不改形状/枚举/错误码；v1.9.4 起契约升为 1.9）；`packages/sdk/contract/wiring.json` 的 `memory.callers` 0 → 1（召回现在是生产调用）。
- 沙盒/真机读数见 `docs/caption/self-contained-recall.md`。

### 未发版 · 压缩与记忆策略扩展：4 个新算法 + 写侧对账 + 双时态 + 整合反思 + 原文回溯

- **新增内置算法（默认不变）**：
  - `structured-handoff`（SHS）：确定性逐字锚点（目标/约束/失败/决定）+ 可选模型概括句；模型不可用退回纯锚点；`mode:"generative"`。
  - `tool-output-compact`（TOC）：长工具输出只挑错误/退出码/摘要/头尾几行，逐字、不调模型。
  - `hierarchical-summary`（HS）：在 SHS 之上维护 session 级摘要树（level 1 每次压缩节点 → 同层 3 条合并 level+1，最高 4 层），`reinject` 补注入上层摘要；原文仍用 `context_restore` 按 episode/seq 取回。
  - `semantic-hybrid-recall`（HR）：词面 + 证据 + 新近 + 图锚定 + importance + 笔记链接融合；宿主提供 embedding/rerank 端口时叠加向量召回与重排，没有端口时确定性退化。
  - `user-model-evidence-extraction`（MEE）：模型抽事实/规则/偏好/踩坑/做法，quote 必须逐字，否则整条丢弃；无模型返回空。
- **模型接线**：提取流（`flows/memory-auto`）与 `extract-core` / `extract-once` / `api.extract` 都把「记忆」角色模型端口传进 provider；生成式压缩走自动路径需在策略里允许模型算法并调大超时（默认 80ms）。
- **写侧对账**：`infra/claim-reconcile.mjs` 纯函数 + `writeClaimsToStoreWithReconcile`：同 scope/kind 规范化文本完全一致 → NOOP 并合并证据；相似度 ≥0.6 且有差异 → UPDATE（旧 claim 置 invalidated/supersededBy/validTo）；显式 `op:"delete"` 才删除；ADD 时与相似旧 claim 建 `_store.links: related`；`extract-once --write` 与自动写入默认走对账。
- **双时态**：claim 可选 `validFrom` / `validTo`；`temporalValidity` 在召回前过滤未生效/已过期；生命周期失效时自动收尾 `validTo`，重新打开只撤销自动收尾值。
- **整合反思 + 原文回溯**：新增工具 `memory_consolidate`（同 kind 相近 claim 交模型合并为 `state:"candidate"` 结论，带 support 并集与 `derived_from` 链接，幂等）与 `context_restore`（按 episode/seq 从会话日志取回归一化原文）。host 工具从 7 个变 9 个。
- **暂不做**：embedding/rerank 宿主适配器（沿用 design 29）、HippoRAG 式图检索、LLMLingua-2 / KV 压缩 / MemGPT 分页。
- 详见 [design 32](docs/design/32-压缩与记忆策略扩展落地.md)；验证 327 pass / 0 fail、wiring gate PASS。

### 未发版 · 设置页首屏精简：卡片网格 + 特征标签；完整介绍移到算法详情

- 设置页首屏改为卡片网格：每张算法卡只保留标题 / id、特征标签（确定性、是否调用模型、抽取式 / 生成式、无损、对象会话、★ 有搭配）与一句简短介绍；不再在卡片里展开长说明、擅长清单、保证保留、触发阀位、推荐长文。
- 页面级的大段引导文案、分组长说明、section hint 全部收紧为短语（如「先选」「怎么找回」「可选」）；记忆组不再重复解释读取/写入概念。
- 完整介绍集中在点开后的算法详情页：简介、擅长、保证保留、自动触发阀位、推荐搭配、执行形态（函数式 / 对象会话与生命周期）、参数表单。
- 「不提取」伪卡片同步精简为「不提取 + 关闭记忆写入标签 + 一句简介」；真实沙盒验证首屏布局与 FFE 详情页。
- 全量测试 280 pass / 0 fail；wiring gate PASS；standalone example OK。

### 未发版 · SDK 缺口补齐：统一 pre-step、可调用的协同协议、claim 有效期端口

- **宿主 pre-step 收口到一条链**：新增 `plugin/pre-step.mjs` 并由 `index.js` 只挂它；调一次 `SessionContext.beforeStep`（压缩 → 压缩 reinject → 召回 → 记忆 inject → 合并），把全部 Injection 按 placement 插入 `decision.messages`。`usage` 缺失时压缩跳过但召回仍执行；保留 `recall-last.json` / 每会话 `last` 诊断。`auto-hook` 继续只服务手动压缩工具，旧 `recall-inject` 导出保留但不再重复挂载。
- **roots / settled / budget 从校验器变为运行时协议**：新增 `contract/protocols.mjs`（构造器 + 校验），`ports.createProtocolStore` 默认把值存在 StatePort 的 `cap:protocol:*`；`SessionContext.protocols` 提供 `roots.get/set`、`settled.get/list/set`、`budget.get/list/set`，对象 provider 可通过 `createSession(context).protocols` 使用。`beforeStep` 在未显式传预算时用 `budget[compact]` / `budget[memory]` 作为两侧注入上限。
- **claim 有效期可扩展**：新增 `ClaimValidityPort` 与 `checkClaimValidity`；默认 file-exists 行为不变，`validity.type:"file"` 在无同名 precondition 时也核验；commit/version 由调用方注入 validator，无 validator 按无法核验放行。
- **模型 / 检索端口**：新增可选 `ModelPort` / `EmbeddingPort` / `RerankPort`（暂无内置适配器）；`model` 进入压缩/提取 provider 输入与对象上下文，`embedding / rerank / graph` 进入记忆召回输入，宿主 pre-step 每步读取会话图并传给压缩/召回。详见 [design 26](docs/design/26-模型与检索端口补充.md)。
- **不越 SDK 边界**：折叠/checkpoint/LLM 摘要引擎仍属于压缩 provider，claim 的 supersede/invalidate/adjudication 状态机仍属于记忆 provider；SDK 只补共有的生命周期入口、端口与注入编排。详见 [design 25](docs/design/25-SDK缺口补齐.md)。
- **验证**：全量 289 pass / 0 fail；wiring gate PASS（unsettled=9 / todo=3）；standalone example OK（版本号留到发版时统一抬）。

### 未发版 · 设置页：模型配置 + 运行策略补全（左侧只留算法选择）

- **界面职责拆分**：左侧「压缩与记忆」主面板只保留算法选择卡片 / 算法详情 / 保存选择；新增 `settings.section`「压缩与记忆」放运行策略、模型配置、生命周期诊断。`package.json` 的 `dsh.client.inject` 补上 `@deepseek-ai/dsh-client-ui-settings`；会话视图的引导文案同步指向「设置 → 压缩与记忆」。
- **模型配置 UI**：设置页新增「模型配置」区：跟随当前 Agent 默认模型 / 固定 `provider + model`，可调 `maxTokens` 与 `temperature`；不保存 endpoint/API key，鉴权沿用 DSH 的 `llm` 服务。`plugin/model-port.mjs` 用 `ctx.llm.stream(...)` 实现 SDK `ModelPort`，`index.js` 把它注入 `SessionContext`，生成式压缩 / 模型提取 provider 的 `run(input).model` 因此可用。
- **运行策略补全**：压缩增加保留轮数 / 最小间隔；召回增加 `perClaimOnce`；记忆写入增加每 N 步 / N 次压缩 / N 分钟 / 会话结束补提取 / 允许 agent 主动提取。全部走现有 `savePolicy` 校验。
- **自动压缩不再有次数上限**：`shouldAutoCompress` 去掉 `maxPerSession` 与“连续两次无收益挂起”；`consecutiveNoBenefit` 只保留为诊断记录。防止连压由 `minStepsBetween`（最小压缩间隔）控制；压力阀 / 增长闸仍决定什么时候值得压。默认策略 / 设置页同步移除“每会话最多次数”。详见 [design 28](docs/design/28-去掉自动压缩次数上限.md)。
- **API**：`state` 返回 `model` 与 `modelInfo`（当前默认模型 + provider 列表）；新增 `saveModel`，只改 `model` 字段，保留 selection / 策略 / 算法参数。
- **仍缺**：`EmbeddingPort` / `RerankPort` 尚无宿主适配器（后置待办；DSH 当前只暴露 chat 的 `llm` 服务）；模型配置按压缩/记忆角色区分，但仍是全局配置（不按会话/单个算法）；在线模型探测按用户裁定不做。详见 [design 27](docs/design/27-设置页-模型配置与策略补全.md) 与 [design 29](docs/design/29-范围裁定-后置与不做.md)。
- **验证**：全量 293 pass / 0 fail；wiring gate PASS；standalone example OK。

### 未发版 · 模型按压缩/记忆分角色 + 记忆 claim 生命周期状态机

- **模型配置分角色**：`model` 改成 `{ compression, memory }` 两份角色配置，各自可 `follow`（复用 DSH 当前默认模型）或 `fixed`（provider/model + 输出参数）；旧版平铺 `model` 自动兼容并同时作用于两个角色。宿主 `createHostModelPorts` 生成两个 `ModelPort`，SDK 用 `modelPortFor(ports, role)` 路由：压缩 provider 拿 compression，提取/记忆 provider 拿 memory。
- **设置页**：模型配置区拆成「压缩模型」「记忆模型」两组，分别选择跟随/固定与参数；只改一个角色时另一个保留。`saveModel` 兼容部分角色提交。
- **claim 生命周期状态机**：新增 `contract/claim-lifecycle.mjs`（纯函数）：
  - `supersedeClaim`（旧 claim → `invalidated`，记 `supersededBy` / 时间 / 原因；同 by 幂等，不同替代者拒绝）；
  - `invalidateClaim`（无替代者失效；幂等）；
  - `adjudicateClaims`（winner 默认 `observed`、loser 默认 `invalidated`，产出 adjudication 记录）；
  - 状态迁移表 + 非法迁移拒绝；状态仍使用 `observed / candidate / semantic / disputed / invalidated / stale`。
- **宿主落库**：`plugin/memory-lifecycle.mjs` 在写锁内写 claim 与 `adjudications/<id>.json`，写后 `verify`；宿主工具新增 `memory_supersede` / `memory_invalidate` / `memory_adjudicate`（共 7 个工具），CLI 增加 `supersede / invalidate / adjudicate`。
- **后置/不做**：`EmbeddingPort` / `RerankPort` 宿主适配器后置；不做在线模型探测/生成预览；不适配旧棋谱 `roots.json` 布局。见 [design 29](docs/design/29-范围裁定-后置与不做.md)；状态机细节见 [design 30](docs/design/30-claim生命周期状态机.md)。
- **验证**：全量 307 pass / 0 fail；wiring gate PASS；standalone example OK。

### 未发版 · 扩展内置压缩与记忆算法

- **新增压缩**：
  - `goal-failure-constraint`（GFC，目标+失败+约束）：初始真人目标 + 失败/悬空边错误行 + 最近用户消息；逐字抽取、不调模型；`guarantees:["failure","user"]`。
  - `goal-and-recent-decisions`（GRD，目标+最近决定）：初始真人目标 + 最近 assistant/message 原文前缀（role=`decision`）；不保留失败行；`guarantees:["user"]`。
- **新增记忆**：
  - `lexical-graph-recall`（LGR，图锚定词面召回）：在词面 IDF 上加 `support.edgeId/nodeId` 当前图锚定加权；无图时退化为词面召回。
  - `multi-evidence-recall`（MER，多证据共识召回）：词面命中后按 support 条数 + semantic 状态加权；多出处/已确认的记忆更靠前。
- **按需接入对象会话生命周期**：
  - GFC / GRD 改为对象会话 provider（保留 `run` 兼容）：`observe` 记住初始目标 / 最近决定，`compress` 正常压缩，`reinject` 在 digest 缺少目标或决定时补注入，`dispose` 清理；状态走 `context.state`。
  - LGR 改为对象会话 provider（保留 `run`）：`recall` 按 graph 对象身份缓存索引，`refresh` / `consolidate` 清缓存，`dispose` 释放。
  - FFE / UCF / LCR / RPR / MER / UCE 仍为函数式：它们没有需要跨步维护的状态，不强行加生命周期钩子。
- **默认不变**：FFE + LCR + UCE；GFC ↔ MER 为推荐搭配。算法选择页自动出现新卡片（由 `buildCatalog` 从注册表生成）。
- **验证**：全量 307 pass / 0 fail；wiring gate PASS；8 个内置算法均过 `check*Conformance`。

### 未发版 · 插件层生命周期入口：设置页诊断区 + 会话视图重置按钮

- API 新增 `lifecycleInit` / `lifecycleResetSession`：写路径与 `/forge init`、`/forge reset-session` 共用 `initLifecycle` / `resetSessionRuntime`；reset 需要 sessionId，若该会话已有 `SessionContext` 则一并走 `session.reset()`（备份状态文件 → 释放对象 provider 会话 / 清 `cap:` 状态）。HTTP route 现在接收插件共享的 `sessionCache`。
- 设置页新增「生命周期诊断」区：`检查环境`（显式点击才读配置/主机前提/记忆库，不自动 verify 全库）与 `初始化环境`（幂等，不写 claim、不改配置）；会话视图新增「重置本会话状态」按钮（确认后备份状态文件并调用 reset，随后刷新状态与记忆列表）。
- 全部在插件层（`plugin/api.mjs` / `plugin/lifecycle.mjs` / `plugin/commands.mjs` / `plugin/route.mjs` / `index.js` / `client.js`），没有改 SDK 契约或算法实现。
- 全量测试 280 pass / 0 fail；wiring gate PASS；standalone example OK。

### 未发版 · 对象形态第三方算法示例（createSession → 生命周期 / 注入 / 整理钩子）

- 新增 `examples/object-session-algos/index.mjs`：只依赖 SDK 的对象形态第三方示例——压缩 provider 演示 `observe / shouldCompress / compress / reinject / turnEnd / idle / archive / dispose`，记忆 provider 演示 `observe / recall / inject / refresh / consolidate / dispose`，并从 `createSession(context)` 拿 `state / store / jobs` 等端口。
- `node scripts/conformance.mjs ./examples/object-session-algos/index.mjs` → PASS（2/2）；SDK 的对象形态契约因此有了**公开可跑示例**（不只是单测里的内联 provider）。
- 全量测试 279 pass / 0 fail；wiring gate PASS；standalone example OK。

### 未发版 · SDK 一致性验收支持对象形态 provider（面向未来算法）

- `contract/conformance.mjs`：`checkCompressionConformance` / `checkMemoryConformance` 现在同时支持两种 provider 形态——优先对象形态（`createSession` → 每次独立会话的 `compress` / `recall`，调用后 `dispose`），否则走简单形态 `run`；对象会话缺必需方法返回 `provider/invalid`，抽取式对象 `compress` 返回 Promise 仍按 `conformance/async-unsupported` 拒绝，`createSession` 抛错按 `conformance/throw`。
- 这是 SDK 层为未来第三方记忆/压缩算法做的能力，不涉及 DSH 宿主、内置算法或 UI；`npm run conformance -- <模块>` 无需改 CLI 即可验收对象形态 provider。
- 全量测试 278 pass / 0 fail（新增对象形态一致性用例）；wiring gate PASS；standalone example OK。

### 未发版 · memory.refresh / consolidate 从契约声明变为可调用

- `SessionContext` 的 `memory` 子服务新增 `refresh(input?)` / `consolidate(input?)`，调用对象 memory provider 的可选钩子；未实现时明确返回 `{ok:true, called:false, skipped:"no-refresh"|"no-consolidate"}`，抛错返回 `{ok:false, called:true, error}`。
- 语义是“调用方按需触发”（索引刷新/记忆整理属于调用方或宿主策略），SDK 不在 `beforeStep` / `turnEnd` 自动调用；契约里的可选方法因此不再是死声明。
- 全量测试 277 pass / 0 fail（对象 provider 用例覆盖 refresh/consolidate 调用与返回值；简单 provider 用例覆盖 skip 语义）；wiring gate PASS；standalone example OK。

### 未发版 · 设置页展示 provider 能力形态（对象会话 / 函数式）

- SDK `contract/catalog.mjs` 的算法条目新增 `session` 元数据：对象形态 provider 为 `{ form:"object", required:[…], optional:[…] }`（列出契约允许的生命周期方法；provider 实际实现由会话对象决定），函数式 provider 为 `{ form:"function" }`。
- 设置页卡片对对象会话加「对象会话」徽章；详情页新增「执行形态」行：函数式显示「run，无会话生命周期钩子」，对象会话显示必需方法 + 可选生命周期方法（observe / shouldCompress / … 按 kind 列全）。
- 真机沙盒（verify）已打开设置页算法详情验证：内置 FFE 显示「执行形态：函数式（run，无会话生命周期钩子）」；对象会话元数据由 `sdk-kit.test.mjs` / `catalog.test.mjs` 断言覆盖。
- 全量测试 277 pass / 0 fail；wiring gate PASS；standalone example OK。

### 未发版 · 归档信号与 reset-session 收口到生命周期契约

- **归档**：新增 `plugin/archive-signal.mjs`，监听 DSH 的 `domain/changed`（workspace 域全局状态 `put`，`value.archivedSessionIds` 新增 id）→ 只对已有 `SessionContext` 的会话调 `archive()`；同一批重复广播不重复触发，取消归档后再归档会再触发（归档不是销毁，不 evict 上下文）。
- **`/forge reset-session`**：先按既有行为备份并移走本会话状态文件，再对已有 `SessionContext` 调 `session.reset()`（释放对象 provider 会话、清 `cap:` 命名空间状态）；没有状态文件但存在上下文时也会 reset。
- **验证**：全量测试 277 pass / 0 fail；`node scripts/wiring.mjs --check` PASS；`node examples/standalone-kit/run.mjs` OK。

### 未发版 · 宿主事件与召回注入统一到能力契约

- **共享会话上下文**：`index.js` 为每个会话维护一个 `SessionContext`（auto-hook / recall-inject 共用，不再各建一份）：`session/event` → `observe`，`agent/status` idle → `idle`，`agent/turn-stopping` → `turnEnd`，`agent/disposed` → dispose，`agent/created` clear 只 evict 当前会话。状态仍落宿主既有文件布局：新增 `plugin/state-port.mjs` 分发 `auto:` / `recall:` / `memory:`，并给对象 provider 的 `cap:` 命名空间状态一个通用落盘位置。
- **简单形态记忆 provider 的注入**：`session.memory.inject(recallOutcome)` 在 provider 没有对象 `inject` 时用 SDK 默认渲染返回标准 Injection（`buildRecallInjection`）；宿主 recall-inject 优先使用 provider 注入结果，失败才回退旧 `buildRecallMessage` 渲染。
- **验证**：全量测试 275 pass / 0 fail；`node scripts/wiring.mjs --check` PASS；`node examples/standalone-kit/run.mjs` OK。

### 未发版 · 版本收敛：只保留插件版本与 SDK 版本

- **只保留两个包版本**：根包 `@morning-start/dsh-context-forge`（DSH 插件版本）与子包 `@morning-start/dsh-context-forge-sdk`（SDK 版本）。不再单独维护/对外展示“契约版本”：`contract/names.mjs` 的 `CONTRACT_VERSION`、`service.contractVersion`、`catalog.contractVersion`、客户端页脚与 `contract-report` 的 contract 版本行全部移除；`closed-set.json` 的 `version` 字段同步去掉（形状/枚举/错误码不变）。
- **版本节奏**：后续内部小步提交不再逐个抬包版本；只在真正发版时统一升插件版本 / SDK 版本。
- **验证**：全量测试保持 274 pass / 0 fail；`node scripts/wiring.mjs --check` PASS。

### v1.9.17 · 能力契约补强：JobsPort（后台任务）+ 契约/文档聚焦压缩与记忆能力

- **JobsPort**：`ports/index.mjs` 新增 `createJobBag()` —— `after / every / cancel / clear / pending`；回调异常吞掉并 warn；可注入假定时器（测试用）。
- **SessionContext**：对象形态 provider 的 `context.jobs` 是专属任务袋；`dispose()` / `reset()` / 选择切换时自动清理（不再要求每个 provider 自己保证清定时器）。
- **文档聚焦**：design 24 去掉参考插件的专有概念（棋谱 DAG、热清单、定式、引擎替换等）作为契约要素，明确它们只作领域启发；契约只描述压缩与记忆能力通用的生命周期、数据与注入形态。
- **测试**：`test/sdk-kit.test.mjs` +1 条 `createJobBag` 用例（含 provider 任务随 `session.dispose()` 清理断言）；全量 274 pass。
- **版本**：SDK `0.5.0 → 0.5.1`；根 `0.1.14 → 0.1.15`；契约 2.1 不变。
- **验证**：`node --test test/` → 274 pass / 0 fail；`node scripts/wiring.mjs --check` → PASS；`node examples/standalone-kit/run.mjs` → ok。

### v1.9.16 · 官方适配层吃自己的狗粮：auto-hook / recall-inject 走 SessionContext

- **自动压缩适配器**：`plugin/auto-hook.mjs` 改用 `createSessionRuntime` + `createSessionCache`，每步调 `session.compression.beforeStep` / `compress`；`autoPreStep.dispose()` 释放各会话 SessionContext。
- **召回注入适配器**：`plugin/recall-inject.mjs` 改用 `createSessionRuntime` + `createSessionCache`，召回走 `session.memory.recall`；`onPreStep.dispose()` 释放缓存。空 sessionId 仍走既有 `recallOnce` 兜底。
- **SDK 补充**：`flows/session.mjs` 新增 `createSessionCache(runtime, {max})` —— 同 sid + 同会话对象复用 SessionContext，会话对象变化重建，超限淘汰并 dispose（宿主适配层通用缓存）。
- **插件清理**：`index.js` 在 effect 清理与 `agent/created: clear` 时调用两个适配器的 `dispose()`，避免热重载/清会话后残留对象形态 provider 状态。
- **测试**：`test/sdk-kit.test.mjs` +1 条简单形态 `run` provider 经 `openSession` 兼容 + cache 淘汰用例；全量 273 pass。
- **版本**：根 `0.1.13 → 0.1.14`；SDK `0.5.0` 不变；契约 `2.1` 不变。
- **验证**：`node --test test/` → 273 pass / 0 fail；`node scripts/wiring.mjs --check` → PASS；`node examples/standalone-kit/run.mjs` → ok。

### v1.9.15 · 领域服务契约：SessionContext + 对象形态 provider + Injection

- **设计**：新增 [docs/design/24-领域服务契约-压缩与记忆的生命周期.md](docs/design/24-领域服务契约-压缩与记忆的生命周期.md) —— 面向压缩/记忆的领域对象、生命周期、数据需求与 provider 两种形态（纯算法 `run` 保持；对象形态 `createSession` 可选）。
- **契约 v2.1**：`contract/provider.mjs` 容许 compression / memory 用 `createSession(context)` 替代 `run`（extraction 暂只 `run`），新增 `validateProviderSession` 与必需/可选方法清单；`contract/injection.mjs` 定义 Injection（slot/priority/budget/source 标记）与 `makeInjection` / `validateInjection` / `mergeInjections`；错误码 +`injection/invalid`（88 码）。
- **SDK 流程**：`flows/session.mjs` 新增 `createSessionRuntime` / `openSession` —— `SessionContext` 聚合会话数据与端口，提供 `.compression`（beforeStep / compress / reinject）与 `.memory`（recall / extract / inject）以及 `observe` / `turnEnd` / `idle` / `archive` / `dispose` / `reset` / `snapshot`；`beforeStep` 串起压缩一步 → 压缩重注入 → 记忆召回 → 记忆注入 → 共享预算合并。
- **版本**：SDK `0.4.1 → 0.5.0`；根 `0.1.12 → 0.1.13`；契约 `2.0 → 2.1`。
- **测试**：`test/sdk-kit.test.mjs` +3 条独立用例（Injection 合并 / 对象形态描述符校验 / openSession 全流程与生命周期）；全量 272 pass。
- **验证**：`node --test test/` → 272 pass / 0 fail；`node scripts/wiring.mjs --check` → PASS；`node examples/standalone-kit/run.mjs` → ok。

### v1.9.13 / v1.9.14 · 记忆写侧自动流程下沉 SDK、召回注入与状态 lifecycle 走 flows

- **新增 SDK 流程**：`packages/sdk/flows/memory-auto.mjs` —— `createMemoryAutoFlow({ registry, config, ports, limit, writeClaims, storeRoot, onResult })`：
  `preStep` / `compression` / `turnStopping` / `sessionEnd` / `agentCall` / `runOnce`，包含计数、`memoryDue` 判定、游标、分批提取（limit 打满按 seq 往前扫 + 跨批去重）、写库与 `lastResult`/`lastDecision` 记账；状态走 `StatePort` 的 `memory:<sessionId>`，不 import DSH。
- **官方适配层**：`plugin/memory-auto.mjs` 改为薄适配器（payload → flow；`memory:<sid>` ↔ `memory-auto/<sid>.json`；`extract-last.json` 走 `onResult`；工具 `memory_extract_now` 走 `flow.agentCall`）。旧导出（`createMemoryAuto` / `readMemoryPolicy` / 状态读写函数）不变。
- **召回注入适配器**：`plugin/recall-inject.mjs#createRecallInjector` 的选算法 / 读库 / 已注入去重改走 `sdk/flows` 的 `engine.recall`；适配器只留 query/scope 提取、recall 消息插入 `decision.messages`、`recall-last.json` 与每会话 `last` 诊断。
- **生命周期流程**：`packages/sdk/flows/lifecycle.mjs` —— `STATE_KINDS` / `sessionStateFiles` / `resetSessionState`（备份式改名）/ `pruneSessionStates`（按 mtime 清过期）；`plugin/lifecycle.mjs` 的对应函数改为从 SDK 转发，DSH `probeHost` / `probeStore` / `/forge` 命令壳留在宿主。
- **测试**：`test/sdk-kit.test.mjs` 新增 memory-auto 独立用例（计数 / 到点 / 增量游标 / 写库 / 无新事件不重复写）；现有 `memory-auto-hook.test.mjs` 全部通过。
- **测试**：`test/sdk-kit.test.mjs` 新增 lifecycle 独立用例（状态文件清单 / 备份式重置 / 过期清理）。
- **门禁**：能力扫描的 extraction callers 2 → 3（新增 `packages/sdk/flows/memory-auto.mjs` 这一生产调用者），`wiring.json` 同步。
- **版本**：SDK `0.4.0 → 0.4.1`；根 `0.1.11 → 0.1.12`；契约不变。
- **验证**：`node --test test/` → 269 pass / 0 fail；`node scripts/wiring.mjs --check` → PASS · unsettled=9 · todo=3；`node examples/standalone-kit/run.mjs` → ok。

### v1.9.12 · SDK 模式优化：独立半（kit）+ 接入半（integration）

- **为什么**：v1.9.11 之后 SDK 只有契约 + 注册接入面；编排、流程、基础设施、生命周期几乎都在 `plugin/` 且绑着 DSH 的 `ctx` / `agent/pre-step` / `session`，第三方既难快速接入，也不能不装宿主直接用。
- **kit 新增/下沉**：`infra/`（paths / atomic / state-store / auto-state / algorithm-settings / claim-store / memory-store / claim-validity / claim-store-port）、`engine/`（surface-range / compress / extract / recall）、`ports/`（Clock/Logger/State/ClaimStore/HostPorts 形状 + 内存/文件默认实现）、`flows/`（`createContextForgeEngine`：`beforeModelStep` / `compressNow` / `recall` / `extract` / `resetSession`）、`testing/`（conformance 重导出 + fake session/host）；`contract/recall.mjs` 收拢召回策略形状。
- **官方实现改走公开面**：`plugin/compress-core.mjs`、`plugin/extract-core.mjs`、`plugin/recall-inject.mjs#recallOnce` 调 `sdk/engine/*`；`plugin/auto-hook.mjs` 变 DSH 适配器，自动压缩/手动压缩走 `sdk/flows` 的 `beforeModelStep` / `compressNow`（状态文件布局不变）；`plugin/{paths,auto-state,algorithm-settings,claim-store,claim-validity,memory-store,surface-range}.mjs` 保留为兼容 shim。
- **独立使用验证**：`examples/standalone-kit/run.mjs` 在普通 Node 跑通「自动压缩 → 召回 → 提取」，输出 `dshLoaded:false`；`test/sdk-kit.test.mjs` 覆盖 flows / ports / state-store / 引擎注入。
- **边界守卫**：`test/workspace-structure.test.mjs` 改为全 SDK 只允许 `node:`/包内相对导入，kit 不得 import 接入半；宿主侧子路径白名单加 `infra` / `engine` / `ports` / `flows` / `testing`。
- **门禁**：`scripts/wiring.mjs` 的 resolver 支持子路径指向目录（`…-sdk/flows` → `flows/index.mjs`）；能力扫描把 `packages/sdk/flows` 算进生产 caller，`wiring.json` 的 memory/extraction callers 1 → 2。
- **版本**：SDK `0.3.0 → 0.4.0`；根 `0.1.10 → 0.1.11`；契约 `CONTRACT_VERSION` 2.0 不变。文档：`docs/SDK.md`、`docs/design/23-SDK模式优化-独立半与接入半.md`。
- **验证**：`node --test test/` → 267 pass / 0 fail；`node scripts/wiring.mjs --check` → PASS · unsettled=9 · todo=3；`node examples/standalone-kit/run.mjs` → ok。

### v1.9.11 · SDK 边界修正：算法移出 SDK（算法 = 插件的内置 provider）

- **问题**：v1.9.3 的「契约 + 核心合成一个 SDK」把内置算法塞进了 `packages/sdk/algorithms/`，`sdk/index.mjs` 还重导出了 `REGISTRY`。SDK 的定位应是通用层（契约、编排/生命周期等通用能力、第三方接入面），算法实现属于本插件自己，不该随 SDK 给出去。
- **改法**：`packages/sdk/algorithms/` 整体迁回根主包 `algorithms/`（`git mv`，6 个文件）；算法只改用 SDK 的契约子路径 `@morning-start/dsh-context-forge-sdk/contract/*`。`sdk/index.mjs` 只重导 `contract` + `service` + `authoring`；`packages/sdk/package.json` 去掉 `./algorithms`、`./algorithms/*` 出口与 `files.algorithms`，SDK 版本 0.2.0 → **0.3.0**。
- **宿主**：`index.js` 的 `REGISTRY` 改为从根包 `./algorithms/index.mjs` 取；`createProviderService` / `CONTEXT_FORGE_SERVICE` 仍从 SDK 取。根包版本 0.1.9 → **0.1.10**，`package.json` 的 `files` 加 `algorithms`，exports 加 `./algorithms` / `./algorithms/*`。
- **边界守卫**：`test/workspace-structure.test.mjs` 改写为——SDK 目录只有 sdk、无 `algorithms/`、入口不得重导出算法；SDK 顶层与 contract 只 import node:/./ /自身 contract；根 `algorithms/` 只 import node:/./ /SDK contract；宿主/脚本/测试不得再出现 `…-sdk/algorithms`；SDK 裸包名只允许 `/index.mjs`、`/contract*`（`/algorithms*` 非法）。
- **门禁**：`scripts/wiring.mjs` 的 D 段生产文件集合补上根目录 `algorithms/`（仍要求入口可达）；能力扫描的数法不变。
- **验证**：`node --test test/` → 261 pass / 0 fail；`node scripts/wiring.mjs --check` → PASS · unsettled=9 · todo=3。

### v1.9.10 · 配置页移到左侧导航 + 每算法可调参数（UI 详情页）

- **配置页从设置移到左侧**：`client.js` 不再注册 `settings.section`；改为 `main`（keyed，`key:"context-forge"`）+ `sidebar.panellist`（`id:"context-forge"`、order 60、label「压缩与记忆」、inline SVG 图标），`conversation.view` 不变。`package.json` 的 `dsh.client.inject` 从 ui-settings 改为 `@deepseek-ai/dsh-client-ui-layout` + `@deepseek-ai/dsh-client-ui-sidebar`。会话视图里「设置 → 压缩与记忆」的提示全部改为左侧「压缩与记忆」。
- **每算法可调参数（契约 v2.0 / 87 码 / 13 枚举）**：新 `packages/sdk/contract/algorithm-settings.mjs`（`validateSettingsSchema` / `defaultAlgorithmSettings` / `normalizeAlgorithmSettings` / `validateAlgorithmSettings` / `sameAlgorithmSettings`）；描述符可选 `settings` schema（number / boolean / select，含 min/max/step/integer/unit/options/hint）；`names.mjs` 加 `SETTING_TYPES` 枚举与 `settings/invalid` 错误码；`CONTRACT_VERSION` 1.9 → 2.0（1.10 数值等于 1.1，故记 2.0）。内置 5 个算法声明参数：FFE `maxQuoteChars`(200)/`recentUserMessages`(2)、UCF `maxQuoteChars`(200)、LCR `maxTextChars`(200)、RPR `maxTextChars`(200)/`halfLifeDays`(14)、UCE `maxQuoteChars`(200)。
- **存储 / API**：配置新增顶层 `algorithmSettings: { [kind]: { [id]: {…} } }`（只存动过的算法；保存后与默认相等 → 删条目）。`saveAlgorithmSettings {kind,id,settings}`（严格校验 → `400 settings/invalid`；允许部分字段，与当前有效值合并；原子写盘保留 selection/autoPolicy 等）；`resetAlgorithmSettings {kind?,id?}`；`state.algorithmSettings`（有效值）与 `catalog…settings`（schema）。`reset` 仍只清 selection。
- **三条运行通道**：`compress-core.attemptCompression` / `recall-inject.recallOnce` / `extract-core.runExtractionCore`（新增可选 `home`）把 `effectiveSettingsFor(home, kind, descriptor)` 放进 `run(input).settings`；`extract-once` 与 `memory-auto.extractAll` 已传 home；extraction 的 `settings` 也进 conformance sample。
- **UI**：卡片整卡可点（`data-forge-open`）→ `AlgorithmDetail`（`data-forge-detail`）：按 schema 生成表单（`data-forge-setting`）、保存参数 / 恢复默认值 / 状态提示；改过的算法卡片头显示「已自定义 N 项」（`data-forge-customized`）；radio 仍只负责选中（stopPropagation，不打开详情）；详情页 footer 显示写入位置。
- 测试 +10（`test/algorithm-settings.test.mjs`：schema / normalize+validate / 5 算法读 settings / API / 三通道 / 宿主读取）+ 改写 `client-smoke`；`scope`/`host-entry`/`sdk-authoring` 的版本断言 1.9 → 2 → **261 pass / gate PASS**；root **0.1.9** / SDK **0.2.0**。
- 沙盒 verify 真机（`tmp/audit/ui-flow.mjs`，CDP 9222 持久页面）：左栏「压缩与记忆」→ main 面板（标题、5 张卡、运行策略）→ 点 FFE 卡 → 详情 200/2 → 改 `maxQuoteChars` 320 → 保存 → state API 回 `{maxQuoteChars:320,recentUserMessages:2}`（selection 与 timeoutMs 原样）→ 返回卡片「已自定义 1 项」→ 重进 320 → 恢复默认 200 → 徽标消失；RPR `halfLifeDays` 14→30 保存 → 恢复；UCF radio 只切选中不打开详情；页面 error/unhandledrejection 收集 `[]`；结束配置无 `algorithmSettings` 残留。设计 21、台账 `docs/caption/ui-algorithm-settings.md`。
- 边界：算法详情只管算法自身参数；自动触发阀位（`autoTrigger`）与全局策略仍在总览页；改参数下一次运行生效；无 string/多选设置类型；真实 desktop profile 仍 0.1.2（未发布）。

### v1.9.9 · 生命周期阶段 2：`agent/created`、状态 version、`init --prune`

- **`agent/created` 监听**（`createAgentCreatedHandler`；`index.js` 的 registerHook 里 `attach("agent/created", …)`）：
  - 先核实语义：DSH 0.3.0-rc.4 的 `SessionStartSource` 类型声明 `startup | resume | clear | compact`，但扫描 asar 的 `@deepseek-ai/*` 只有 `dsh-agent-loop` 发 `startup`（新建）/ `resume`（恢复）—— `clear` / `compact` **没有生产者**（类型级预留）。
  - `clear` → 复位本会话 3 个状态文件（同 reset-session，先备份）——前向兼容分支（有单测）；`startup` / `resume` / `compact` → 不动（compact 是往日志追加、seq 单调，游标/计数仍有效；状态每次懒读，无需 hydrate）。
- **状态 `version`**：`recall/<sid>.json` 写 `version: 1`（`RECALL_STATE_VERSION`）；`memory-auto/<sid>.json` 加 `version: 1`（`MEMORY_AUTO_STATE_VERSION`）。旧文件没有 version → 按 1 读；未知版本 → 当空状态重新开始。auto 原有 `version: 1` 不变。
- **`/forge init --prune`**：`pruneSessionStates({home, maxAgeDays=14})` 删三类目录（auto / recall / memory-auto）里 mtime 超期的 `*.json`；不碰 `.bak-*`、claims、store、配置；`maxAgeDays <= 0` 拒绝。`/forge status --prune` 报错（只有 init 收 `--prune`）。
- 测试 +4（`lifecycle.test.mjs` +3：state version / agent/created / prune；`host-entry.test.mjs` +1：index 挂了 agent/created）→ **251 pass / gate PASS**；root **0.1.8** / SDK 0.1.3；契约 1.9 未变。设计 19 §9；台账 `docs/caption/lifecycle-stage2.md`。
- 沙盒真机：`/forge init --prune` → `init：已就绪（无需改动）` + `prune：清理 0 个超过 14 天没更新过的会话状态文件（.bak-* / claims 不碰）`；再发一条普通消息重建状态：auto / recall / memory-auto 三个文件都是 `version: 1`（recall `lastAt`、memory-auto `lastSeq 13802`），模型回「好」。
- 边界：`clear` 分支没在真机触发（宿主不发该 source）；prune 只看 mtime；`.bak-*` 不自动删。

### v1.9.8 · 生命周期阶段 0+1：`/forge`（init / status / verify / reset-session）+ 工具注册修复

- **真机抓到两个注册 bug（v1.9.4 起就在，`/forge status` 的「主机前提 tools ✗」把它照出来）**：
  - `index.js` 的 `inject` 只有 `["webServer"]`。DSH 的 cordis 上下文只允许访问**已注入**的服务 —— 读 `ctx.tools` 抛 `cannot get property "tools" without inject`，被 `registerHook` 的外层 try 吞掉：**4 个 host 工具（memory_search / memory_mark / memory_extract_now / context_compress_now）与后面的 `ctx.provide(contextForge)` 从未注册上**。现在 `inject = ["webServer", "tools"]`，并把钩子 / 工具 / provide 拆成三段各自 try/catch。修后 sandbox 的 `request/header.tools` 33 → 37，四个工具都在。
  - `ctx.tools.register(tool)` 的返回值（disposer）被丢 → 插件禁用/重载后工具不释放；现在收进 `offs`，effect 清理时逐个调。
- **另一个 cordis 坑**：`ctx.inject(["commands"], cb)` 给的 `commandCtx` 只注入 `commands` —— 读 `commandCtx.tools` 同样抛 `without inject`。所以命令里的宿主探测用外层插件 ctx（`registerForgeCommands(ctx, {home, registry, ctx})`），`probeHost` 每项各自 try。
- **`/forge` 会话命令**（`ctx.inject(["commands"], …)` 可选注入；文本由 UI 渲染、不进模型上下文）：
  - `/forge status` 只读：配置 / 主机前提（tokenMeter · hooks · tools）/ 长期记忆库（claims · manifest · 本工作区可见）/ 本会话三块（压缩计数、召回去重、提取游标）
  - `/forge init` 幂等：建 `<home>/context-forge/{auto,recall,memory-auto}` 目录、`memory-context` 库目录 + 缺 `manifest.json` 时补一份（空库 verify 过）；不改配置、不写 claim
  - `/forge verify` 只读：配置校验（坏 selection / 坏策略 → 报，不改）+ 记忆库 verify 明细
  - `/forge reset-session`（`reset` 为别名）：本会话 3 个状态文件改名备份 `.bak-<ts>`（新名 + 旧名回退目录都算）；重置自动压缩计数 / 重新召回；不删 claims、不改配置
  - `tokenMeter:false` 时明说「没有 tokenMeter → 自动压缩不会触发」，不再是静默的「还没有判定记录」
- **`plugin/lifecycle.mjs`**（`lifecycleReport` / `initLifecycle` / `resetSessionState` / `probeStore` / `probeHost` / `readLifecycleConfig`，纯逻辑可单测）+ **`plugin/commands.mjs`**（解析 / 排版 / 注册）。HTTP 新增只读 `action:"lifecycle"`（可带 `sessionId`）返回同一份报告；`state` 响应不动。
- 测试 +12 → **247 pass / gate PASS**；root **0.1.7** / SDK 0.1.3（SDK 未改）；契约 1.9 未变。设计：`docs/design/19-生命周期与初始化.md`；台账：`docs/caption/lifecycle-init.md`。
- 沙盒真机：`/forge status` → `tokenMeter ✓ · hooks ✓ · tools ✓`、`claims 16 · manifest ok · observed 16 · 本工作区可见 12`；`/forge verify` → 配置校验通过 · 记忆库校验通过（16 claims · 16 files）；`/forge init` → 已就绪（无需改动）；`/forge reset-session` → 3 个文件 → `.bak`、claims 未动。
- **尚未做（阶段 2）**：`agent/created` 的校验/复位（clear/compact 语义未验证）、recall/memory-auto 状态 `version`、`init --prune`（`pruneAutoStates` 仍没接线）。


### v1.9.7 · 记忆侧修复：RPR 时间衰减 / UCE 去噪 / limit 分批游标 / scope 回退

- **同款 `covers-mismatch` 不存在**：记忆代码只用事件日志的 seq（`seq > lastSeq` 游标、倒序找真人 user），不读 `session.surface`。沙盒真机这轮 memory-auto 跑通：turns 到点 → `claims 10 / accepted 10 / written 10`，`lastSeq` 推到 13710；recall 也走了（query「请只回复一个字：好。」→ 未命中 → 跳过）。
- **RPR 时间衰减是死代码 → 修**：`memory-rule-recency` 只读顶层 `claim.occurredAt`，但契约把 `occurredAt` 定义在 `support[]` 项上（schema.json），UCE 也不写它 —— 沙盒 16 条 + 真库 27 条 claim 的 occurredAt 出现 0 次。现在 `claimOccurredAt(claim)`：顶层优先，否则取 `support[].occurredAt` 的最大值；UCE 写 `support[0].occurredAt = ev.time`。实测（新 1 天 / 旧 60 天）修前 **1.328 / 1.328**，修后 **1.282 / 0.673**。
- **UCE 过召 → 收窄**：问句（`?？` / 要不要 / 是不是 / 为什么 / 什么 / 怎么 …）不是约束 → 跳过；`>` 开头的引用行（转述别人的话）→ 跳过；切句改成逐行（跨行拼出来的片段不保证是原文子串）。真机这局长会话 `limit=1000` 跑 UCE：**10 条 → 2 条**（`这个信息展示面板不要放在设置上面。` rule + `…我们应该借鉴。` preference）；「还应该做什么」「应该是两部分吗？」「如果不能，是因为什么」「> 不能直接接进现在的契约。」「…要不要…」都不再产 claim。
- **limit 打满 + lastSeq 推到 maxSeq 会漏更早的句子 → 分批**：`memory-auto.extractAll` 打满 limit 就取本批产出最旧的 seq 作下一批上界（只喂更早的事件），直到某批不足 limit；跨批按 quote 去重。真机 `limit=1` 重放仍拿全 2 条（修前只拿 1 条，且不同 seq 的同句会重复写）。批边界那条消息里没装下的句子会随本批被越过（已知边界）。
- **scope 回退对齐**：`memory-auto` 用 `session?.header?.cwd ?? session?.cwd`（与 recall-inject 同）。
- 测试 +4（`algorithms.test.mjs`：RPR 衰减、UCE 去噪；`memory-auto-hook.test.mjs`：limit 分批 + 跨批去重、scope 回退）→ **235 tests / gate PASS**；root **0.1.6** / SDK **0.1.3**；契约 1.9 未变。设计：`docs/design/18-记忆侧修复.md`；台账：`docs/caption/memory-side-fix.md`。

### v1.9.6 · 长会话自动压缩修复：covers 按 seq 跨度（不再误报 `covers-mismatch`）

- **真机发现**：把真实 13.6 MB 长会话（13688 events，surface 762 节点）迁进 `verify` 沙盒，发「请只回复一个字：好。」一测 —— 自动压缩**触发了**（usage 595508 / 1,000,000 = 59.55% ≥ 硬顶 50%，`autoRuns:1`）却 2 ms 就回 `covers-mismatch`（`lastDigestHash:null`）。
- **根因**：那局早先有一次宿主原生 compaction（seq 11581 的 `user/message` replace 掉 9185..11570）——surface 上 11581 之后跟着更早 append、seq 更小的节点（11573…）；`plan.startSeq=11581`（surface 位置边界）≠ `min(shadowedSeqs)=11573`。FFE 按输入事件 min/max 算 `covers {11573,13581}`；`compress-core` 却拿它跟 `plan.startSeq/endSeq` 比 → 拒。`covers` 是 seq 跨度，`surfaceOp` 才是位置边界。
- **修**：`plugin/compress-core.mjs` 的 covers 校验 / 宿主补值都改用 `shadowedSeqs` 的 min/max 跨度（`span`）；`surfaceOp` 与 `sourceEventSeqs` 不变；`covers` 与 span 不符（如 `{1,99}`）仍拒。
- **复验**（verify 沙盒真机，同一局）：`lastDecision.reason "compressed"`、`removedTokens 393472 / digestTokens 92 / droppedTokens 393380`、`replacedSeqs` 723、`covers {11573,13581}`、`lastDigestHash 46aff04dc2196a5c`；seq 13699 的 digest（`source.form:"digest"`，`surfaceOp replace 11581..13581`，723 个 `sourceEventSeqs`）落盘 → 下一请求 `inputTokens 30446 / totalTokens 38271`（压前 595508）→ 模型回「好」、`turn/end completed`；surface 762 → 40（+本步新消息 48）。会话视图卡显示「已压缩 · 1 分钟前 / 无收益 · 净省 393380 tokens / 自动 1 次 · 冷却 0 步 · 连续无收益 1」。
- **注意**：这次 `benefit:false` 是 `recordAutoRun` 的记账（dropped/compressible 66% > `maxDropRatio 0.50`，保留 < `minRetainRatio 0.40` → `drop-cap-exceeded` + `retain-floor-broken`）；压缩照样生效。是否调这两个默认值是另一件事，未动。
- 单测 +1（v1.9.6 回归：先 replace 再压，surface 非数值序）；**231 tests / gate PASS**；root **0.1.5**；SDK 0.1.2；契约 1.9 未变。设计：`docs/design/17-covers跨度修复.md`；台账：`docs/caption/covers-span-fix.md`。

### v1.9.5 · 会话视图「压缩与记忆」（`conversation.view`）

- DSH 会话顶部的视图标签栏（对话 / 轨迹 / …）新增 **压缩与记忆** 页签（`conversation.view` slot，id `context-forge`，order 50）。**全局**算法 / 策略仍在「设置 → 压缩与记忆」；页签里只放**本会话状态 + 工作区可见的记忆**。
- **本会话三张卡**（数据在 `<home>/context-forge/{auto,recall,memory-auto}/<sid>.json`）：
  - 自动压缩：当前算法、开关 / 压力阀 / 超时、最近判定（`below-pressure-threshold` / `model-algorithm-not-allowed` / `timeout` / `compressed` … 带中文说明与必要提示）、上次执行收益与净省、上次手动压缩、本会话计数；
  - 自动召回：算法、开关 / 预算 / 条数、最近一次（命中数 / 跳过原因 / tokens / ms）、命中 claimIds、上次 query、已注入条数；
  - 记忆写入：提取器、开关与每 N 轮 / 步 / 压缩阈值、最近判定（`not-due` 显示 turns/steps/compressions 计数）、上次结果 claims / accepted / written、距上次成功写入计数；
  - 旧会话没有 `lastDecision` / `last` / `lastResult`（v1.9.4 起才写）就显示「还没有判定记录」。
- **工作区记忆**（`<home>/memory-context`，服务端按 `sessionId` → 会话日志 header.cwd 解析 `w:<cwd>`，不信任前端 scope）：搜索框（文本包含）、按 state 过滤、每条显示 state 徽标 / kind / id / 文本 / scope / 出处 / 更新时间；可召回的「停用」（→ invalidated）、已停用的「恢复」（→ observed），写入走同一 `markClaimState`（写锁 + manifest / verify）。
- **新增 API**（同一 `POST /context-forge/api`）：`sessionStatus {sessionId}`、`memorySearch {sessionId, query?, state?, limit?}`、`memoryMark {sessionId, id, state, reason?}`（async）。`plugin/status.mjs` 增 `readSessionReportForId`；`plugin/session-meta.mjs` 只解日志头部取 cwd（状态文件里有 scopeKey 时优先用）。
- **数据放置**：全局配置只在 `context-forge.json`；会话级只在 `context-forge/*/<sid>.json`；工作区 / 用户级只认 `claim.scopeKey`；全局 `extract-last.json` / `recall-last.json` 不读。设置页只放全局设置（不再放状态）。
- **验证**：沙盒 `verify`（port 3100，本地 link 本仓）真机 — 标签栏出现「压缩与记忆」、三张卡与工作区记忆渲染（2 条 claim）；点「停用」→ invalidated + 按钮变「恢复」→ 点「恢复」→ observed，页面即时刷新。截图读数见 `docs/caption/session-view.md`。契约 1.9（+`session/not-found` → **86 码**）；root **0.1.4** / SDK **0.1.2**；`node --test test/` → **230 pass**；gate PASS。

### v1.9.4 · 可控 / 记忆管理 / 第三方可用（design 15 的 A–C）

- **A 可控**：`reset` 只清 `selection`（保留 `memoryAuto` / `recall` / `autoPolicy`）；`state` 带 `autoPolicy`（partial 配置与默认合并后校验）；`savePolicy` API + 设置页「运行策略」区（只放设置）；每条链路写每会话决策：auto `lastDecision`、recall `last`（`recall/<sid>.json` 里）、memory-auto `lastDecision` + `lastResult`；`npm run status -- --session <前缀>` 只读诊断（不读全局 last）。
- **B 记忆管理**：host 工具 `memory_search`（列/搜当前 scope 可见 claims，含已失效）与 `memory_mark`（改 `state`：observed / candidate / semantic / disputed / invalidated / stale；不可见 / 不存在 / 非法 state 拒绝；同 state 幂等；写后 manifest + verify）；CLI `npm run memory -- search|mark`；召回前核验 `file-exists` 适用条件（`plugin/claim-validity.mjs`，与 longmemory `fileExistsPreconditionOk` 同口径：`expect` exists/missing 方向感知、旧记录推断、无法核验放行）；store 写锁 `.write.lock`（`withStoreLock`，串行化本包写入者；`writeClaimsToStore` 与 `memory_mark` 都走）。
- **C 第三方可用**：模型 / 生成式压缩通路——`timeoutMs` 真执行（AbortSignal 传给 `run`；超时 / 抛错不改 surface）、真实 `elapsedMs`、`autoPolicy.modelAlgorithmsAllowed` 可在设置页开；手动工具 `context_compress_now`（不看阈值 / 开关 / 模型闸门，仍走同一套校验 / 净省 / 替换，结果写 `lastManualOutcome`）；`defineAlgorithmPlugin` 返回值多 `providers`；`npm run conformance -- <模块>`（`scripts/conformance.mjs`）+ 示例 `examples/acme-context-algos`；`checkMemoryConformance` 改 **async** 支持 `deterministic:false`；契约 **1.9 / 86 码**。
- **未验证 / 边界**：策略区 UI（运行策略）、`context_compress_now` 仍只经过单测 / CLI 测试；`status` / `memory_search` / `memory_mark` 的服务端已在 v1.9.5 会话视图里经沙盒真机验证（见 v1.9.5 节）；第三方示例过了 conformance 与假 ctx 注册，**没有真机接入**；写锁不覆盖 longmemory 自己的写入；`validity` 只做 `file-exists` 前置条件（双时态失效 / supersedes 未做）。读数：227 tests、gate PASS（v1.9.4 当时；v1.9.5 为 230）。

### v1.8 · 记忆自动写入与作用域（设计 10）

- **自动触发**：`index.js` 把 `plugin/memory-auto.mjs` 挂到 `agent/turn-stopping`（轮次收尾执行）/ `agent/pre-step`（只给步数 +1）/ `agent/disposed`（`onSessionEnd` 兜底）；自动压缩成功时压缩计数 +1（`auto-hook.mjs` 的 `onCompressed`）；host 工具 `memory_extract_now`（agent 主动调用）。策略在 `context-forge.json` 的 `memoryAuto`：默认 `{enabled:true, afterTurns:10, afterSteps:100, afterCompressions:5, afterMinutes:0, onSessionEnd:true, onAgentCall:true}`；**按「距上次成功记忆写入」的累计量 OR 触发**，只处理 `seq > lastSeq` 的新事件（游标状态 `<home>/context-forge/memory-auto/<sid>.json`）；成功（含 0 条）清零计数并前移游标，失败不清零/不前移；任何异常吞掉，不弄坏会话。
- **作用域（v1.8 契约）**：`packages/sdk/contract/scope.mjs` 是唯一实现 —— `w:<规范化 cwd>`（工作区，默认写层）与 `u:<user>`（用户/全局，默认 `u:owner`）；**同一份 claim store**（`<DSH_HOME>/memory-context`，不在工作区建 `.memory/` 文件夹，scope 是 `claim.scopeKey` 字段）；`s:` 会话层不落长期库。可见性：同 scope / `u:` 对任何 `w:` / `w:` 祖先对子路径；反向、跨域、未知哨兵不可见。`checkMemoryConformance` 与 LCR/RPR 按可见性；`checkExtractionConformance` 支持 `allowedScopes`（`w:` + longmemory 跨工作区晋升的 `u:`）。`SCOPE_KINDS` 进闭集（12 组枚举）、`scope/format` 码（75）；longmemory 的 `extraction-gate` 传 `allowedScopes:[u:<user>]`；`walk.isScopeVisible` 与 `inject-gate` 统一到同一条规则。
- **一个写路径**：提取 → `checkExtractionConformance` → `plugin/memory-store.mjs` 的 `writeClaimsToStore`：v1.8 经 longmemory `"./store"` 导出（`dsh-gokifu-longmemory/store` → `src/rooms/persist.mjs`）；**v1.9 起默认改用内置 store（见上）**，`LONGMEMORY_STORE_MODULE` 可显式覆盖。都是 `ensureDirs() → putMany("claims") → writeManifest() → verify()`；UCE 的 id 是内容 hash（`x-…`）→ 重跑 `unchanged`、不重复写；覆盖解析不到 → 显式 skipped（`available:false`）。
- **手动命令**：`npm run extract:once -- --session <sid前缀> [--scope <scopeKey>] [--write]`；默认预览不写库，`--write` 与自动同一条写库路径。
- **沙盒实机 v1.8（2026-12-23，`verify` 沙盒 · port 3100）**：把沙盒 `memoryAuto.afterTurns` 设 1（沙盒配置，测试用）→ 发一句带约束的消息「提交前必须跑测试。请只回复两个字：收到」→ `agent/turn-stopping` 自动提取 → `<sandbox home>/memory-context/claims/x-a6e33e392a104b34.json`（rule，"提交前必须跑测试。"，support episode `ep-7fcf4078` seq 9，scope `w:c:/.../verify/workspace`）；再发一句无约束消息 → 不新增（claims 仍 1 个、`extract-last` claims 0 written 0、lastSeq 20→28、sinceLast 全 0）；`extract:once --write`（真实 02cd0466 日志、不传 `--scope`）→ claims 4 accepted 4 written 4，store `verify ok`（5 files / 5 claims）；设置页显示两组 +「自动写入记忆：开 · 距上次记忆写入 1 轮 / 0 步 / 0 次压缩」+「上次提取：… · accepted 4/4 · 64ms」、契约 v1.8。**产品默认仍是 10 轮 / 100 步 / 5 次压缩**，沙盒只是调小来验触发。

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

样本：`packages/sdk/contract/fixtures/claims/valid.jsonl`（2 条，带完整可选字段）与 `bad.jsonl`（1 条合法 + 11 条缺陷，覆盖 10 个错误码）。

**生产者**：`claims:from-store` 直接读长记忆仓建出的 `<store>/claims/*.json`，导出信封 v1.1：
必填 `id/kind/scopeKey/support[{episode,seq,quote}]`，另带真实记录里有的 `text/state/preconditions/validity` 与
出处坐标 `support[].edgeId/nodeId/occurredAt/threadId`（去掉 `_store/counters` 等簿记字段）。
`scopeKey` 是真实工作区（例如 `w:e:/Bireturn/dsh-bireturn-worker`）。

> **已退役**：早先的 `claims:from-graph`（图 → 信封）把边的 action / verify.summary 当引文。真实 claim 证明
> `support.seq` 是会话事件 seq、`quote` 是消息原文的归一化子串——边文本不是消息原文，该生成器语义错误，已删除。

## 边界

- 只读：`gate` / `reconcile` / `reconcile:claims` 不写棋谱、不建记忆库、不动配置。
- 写侧 v1.8：`extract:once` 默认只读预览、不写库；`--write` 与自动触发都经 longmemory 的 `store.putMany` 写 claim store（一个写路径）；`claims:gate` 只读两个 JSON、不写任何文件；`extract-last.json` 只是最近一次结果的展示副本。
- 不依赖另一个仓：`packages/sdk/contract/classify.mjs` 是从 compact **移植**的判据，不是 import。
- 契约的枚举只有一个来源：`packages/sdk/contract/names.mjs`；`schema.json` 用 `$ref` 引用，不复制。

## 跨仓修复（2026-12-22）

- `dsh-GOkifu-longmemory`（本地克隆 `E:/Workplace/providers-aaaa/dsh-GOkifu-longmemory`，提交 `d78cdcc`）：
  `extractSignals` 的失败引文改用 `clipQuote`（去省略号），并在 `errorSnippet` 不是事件原文子串时回退到原文错误行；
  新增回归用例 `test/t67b-extract-quote-verbatim.test.mjs`。修复后同一临时库导出复核：**8/8 PASS**。
- 其余设计批次（B2 roots.json / B4 中断结算 / B5 共存预算）仍未做；台账 `docs/caption/` 里有各自入口。
- 功能缺口审计与下一批（2026-12-23，v1.9.3 之后）：[docs/design/15-功能缺口审计与下一批.md](docs/design/15-功能缺口审计与下一批.md)（**计划，不是交付**：能力五态表、3 张 P0 场景卡、批次 A–E）。
- 生命周期与初始化（2026-12-24，v1.9.8–v1.9.9 阶段 0+1+2 已实现）：[docs/design/19-生命周期与初始化.md](docs/design/19-生命周期与初始化.md) —— 参考 dsh-context-enhance 的五层模型；本插件缺的是显式 `/forge init`/`status`/`verify`/`reset-session`、工具 disposer 释放、`agent/created` 与状态版本/清理。

- 待完善清单（backlog，2026-12-24，v1.9.9 之后）：[docs/design/20-待完善清单.md](docs/design/20-待完善清单.md) —— 已确认存在但本轮没做/没验证的项（A 生命周期 / B 自动压缩 / C 记忆 / D 发布与真机 / E 文档），按 P1–P3 排。

- 下一批策略落地与配置/小模型边界（2026-12-25）：[docs/design/33-下一批策略与配置边界.md](docs/design/33-下一批策略与配置边界.md) —— 观测掩码、核心记忆（pinned）、HR 实体 + 2 跳链接传播、可选 SQLite FTS5 适配器、LightMem-lite 自动离线整合与感官过滤；以及后续配置能力增强、小模型 Wasm/外部 API 的边界记录。

- 算法生命周期与标签（2026-12-25）：[docs/design/34-算法生命周期与标签.md](docs/design/34-算法生命周期与标签.md) —— 五态生命周期（实验/稳定/推荐/弃用/退役）、目录与设置页展示、默认选择改为优先 recommended、7 个旧算法 deprecated 与迁移目标；日常默认 = GFC + HR + UCE。
