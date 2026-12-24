# Context Forge SDK

`@morning-start/dsh-context-forge-sdk` —— 本仓上下文增强体系的**通用层**。它同时服务两件事：

- **目标 A · 快速接入**：第三方插件只依赖 SDK，按契约实现算法（压缩 / 记忆召回 / 记忆提取），
  经一小段注册代码接到宿主 `@morning-start/dsh-context-forge`（服务名 `contextForge`），
  就能出现在设置目录、被选中、参与自动压缩 / 召回 / 提取，和内置算法走同一条路径。
- **目标 B · 独立使用**：SDK 的**基础流程**不装宿主、不装 DSH、不跑 Cordis 也能用。
  开发者只 import 公开子路径，注入自己的 registry / 端口（clock、logger、state、store），
  就能跑一次压缩、一次召回、一次提取。宿主是加分项，不是运行前提。

> 内置算法（FFE / UCF / LCR / RPR / UCE + `REGISTRY`）**不在 SDK 里**：它们是根主包
> `@morning-start/dsh-context-forge` 自己的 provider（`algorithms/`），是公开契约的第一个消费者。

---

## 1. 分层与包边界

```
packages/sdk/                     @morning-start/dsh-context-forge-sdk
├─ contract/      契约：封闭集/校验/schema/作用域/注册表/选择/一致性/自动策略/召回策略/settings schema/夹具
├─ infra/         基础设施：路径/原子写/状态端口/claim-store/memory-store/适用条件核验/算法参数解析
├─ engine/        编排（一次动作）：surface 规划 / 压缩尝试 / 提取 / 召回
├─ ports/         端口形状 + 默认实现：Clock / Logger / State / ClaimStore / HostPorts / JobsPort（createJobBag）
├─ flows/         流程（多步、有状态）：createContextForgeEngine
│                   beforeModelStep / compressNow / recall / extract / resetSession
│                   + createMemoryAutoFlow（preStep / compression / turnStopping / sessionEnd / agentCall / runOnce）
│                   + lifecycle（STATE_KINDS / sessionStateFiles / resetSessionState / pruneSessionStates）
│                   + session（openSession：SessionContext 领域服务，.compression / .memory / 生命周期 / Injection 合并）
│                   + createSessionCache（宿主适配层：按 sessionId + 会话对象复用 SessionContext）
├─ testing/       测试支撑：conformance 重导出、fake session、fake host
├─ service.mjs    接入半：宿主对第三方的 `contextForge` 服务（register / unregister / list / get / ids）
├─ authoring.mjs  接入半：`defineAlgorithmPlugin`（注册 → 回滚 → effect 清理）
└─ index.mjs      稳定默认入口：contract 一致性面 + service + authoring（不含算法）
```

| 层 | 回答什么 | 在 SDK 的哪里 | 不属于它 |
|---|---|---|---|
| 契约 | 数据长什么样、什么叫合法 | `contract/*` | 业务实现、内置算法 |
| 端口 | 核心与宿主之间只认什么 | `ports/index.mjs` | DSH / Cordis 对象 |
| 编排 | **一次动作**怎么跑完 | `engine/compress.mjs`（超时 → 校验 → covers → 幂等 → 净省 → apply）、`engine/extract.mjs`、`engine/recall.mjs`、`engine/surface-range.mjs` | 默认启用哪些算法 |
| 流程 | 多步、跨事件、有状态 | `flows/create-engine.mjs`（自动压缩一步、手动压缩、召回、提取、清会话状态）；`flows/memory-auto.mjs`（记忆自动提取的计数/到点/游标/分批/写库） | DSH 事件绑定 |
| 生命周期 | 注册/注销、状态版本迁移、重置 | `authoring.mjs`、`service.mjs`、`infra/state-store.mjs`（version + migrate）、`flows.resetSession`、`flows/lifecycle.mjs`（状态文件清单/备份式重置/过期清理） | DSH 的 agent/created、`/forge` 命令 |
| 基础设施 | 纯机械件 + 默认存储 | `infra/*`、`ports/index.mjs` | 产品文案、UI、CLI |
| 测试支撑 | 别人不装宿主也能验 | `testing/index.mjs`、`contract/conformance.mjs`、`contract/fixtures/` | 只有官方测试才用的工具 |

**`plugin/` 保留的是 DSH 适配层**：`agent/pre-step` / `agent/turn-stopping` / `agent/disposed` 的 payload
与 `ctx` 读取、`session` surface 适配、HTTP 路由、host 工具、`/forge` 命令、DSH 默认路径探测、`client.js`。
`algorithms/` 是内置 provider，不属于 SDK。

---

## 2. 依赖方向（测试守住）

```
第三方插件 ──(可选)──> 接入半（service / authoring） ──> 宿主运行时（根主包 plugin/）
     └──────────────────────────────> kit（contract / infra / engine / ports / flows / testing）
官方内置实现 ──走同一条公开契约──> 接入半 / kit
```

铁律：

- `contract`、`infra`、`engine`、`ports`、`flows`、`testing` 只 import `node:` 或**包内相对路径**；
  不得 import 接入半（`service.mjs` / `authoring.mjs` / `index.mjs`）、DSH、Cordis、任何第三方包。
- `service` / `authoring` 可以 import kit；`index.mjs` 只重导出 contract + service + authoring。
- 根主包 `plugin/`、`algorithms/`、`scripts/`、`test/` 可以通过公开子路径（`…-sdk/flows`、`…-sdk/contract/*` 等）
  引用 SDK；不得再出现 `…-sdk/algorithms`。
- import 时无副作用：不读 env、不读路径、不起单例、不改全局；一切从参数 / 端口进。

边界由 `test/workspace-structure.test.mjs` 断言（全 SDK 文件的 import 白名单 + kit → 接入半越层检查 +
宿主侧子路径白名单）。

---

## 3. 两种用法

### A · 第三方算法插件接入宿主（可选）

```js
import { defineAlgorithmPlugin } from "@morning-start/dsh-context-forge-sdk";

export const { name, apply, providers } = defineAlgorithmPlugin({
  name: "my-plugin",
  compression: [{ id: "my-compressor", version: 1, title: "…", deterministic: true, usesModel: false, run: myRun }],
  memory: [/* … */],
  extraction: [/* … */],
});
```

- 宿主在：`apply(ctx)` 经 Cordis 服务 `contextForge` 把算法注册进宿主同一个 registry，
  随后设置目录、选中、自动压缩 / 召回 / 提取都会走它；卸载/热重载自动逆序注销。
- 宿主不在：`apply` 静默（不报错）；`providers` 仍可给 conformance CLI / 测试用。
- 校验：`defineAlgorithmPlugin` 在创建期就过 `define*`（不合格直接抛）；
  `npm run conformance -- <模块路径>` 对三类各跑一遍 `check*Conformance`。
  compression / memory 同时支持两种形态：对象形态（`createSession` → 独立会话的 `compress` / `recall`，每次调用后 `dispose`）
  与简单形态（`run`）；extraction 仍只 `run`。

### B · 不接宿主，独立跑基础流程

```js
import { createRegistry } from "@morning-start/dsh-context-forge-sdk/contract/registry.mjs";
import { createContextForgeEngine } from "@morning-start/dsh-context-forge-sdk/flows";
import { createFileStateStore } from "@morning-start/dsh-context-forge-sdk/infra";

const registry = createRegistry({ compression: [...], memory: [...], extraction: [...] });
const engine = createContextForgeEngine({
  registry,
  config: { selection: { compression: "my-compressor", memory: "my-recall", extraction: "my-extractor" } },
  ports: {
    clock: { now: () => Date.now() },
    state: createFileStateStore({ dir: "/path/to/state" }),  // 或内存版
    store: myClaimStore,                                     // { read(), write(claims, {at}) }
  },
});

await engine.beforeModelStep({ sessionId, session, events, usage: { promptTokens, windowTokens } }); // 自动压缩一步
await engine.compressNow({ sessionId, session, events, windowTokens });                             // 手动压缩
await engine.recall({ sessionId, query, scopeKey, claims });                                         // 召回
await engine.extract({ sessionId, events, scopeKey });                                              // 提取（有 store 就写）
engine.resetSession({ sessionId });                                                                  // 清本会话状态
```

完整可运行示例：`examples/standalone-kit/run.mjs`（`node examples/standalone-kit/run.mjs`，输出
`ok:true, dshLoaded:false`），对应测试在 `test/sdk-kit.test.mjs`。

---

## 4. 端口（`ports/index.mjs`）

| 端口 | 形状 | 默认实现 |
|---|---|---|
| ClockPort | `{ now() }` | `Date.now` |
| LoggerPort | `{ debug, info, warn, error }` | 静默（`createNullLogger`）；`createLogger({sink})` 可接 console |
| StatePort | `{ load(key), save(key,value), remove?(key), keys?() }` | 内存版 `createMemoryStateStore()`；文件版 `createFileStateStore({dir, version?, migrate?})` |
| ClaimStorePort | `{ read() → {ok,claims,total}, write(claims,{at}) → {ok,written,…}, verify?() }` | `createClaimStorePort({root})`（内置 claim store + 写锁；第三方可换成自己的存储） |
| HostPorts | `{ clock, logger, state, store, session? }` | `createHostPorts({...})` 补齐缺省 |

流程状态键：`auto:<sessionId>`（自动压缩状态）、`recall:<sessionId>`（已注入 claimId）、`memory:<sessionId>`（自动记忆计数/游标）。
宿主适配器可以把这些 key 映射回自己的文件布局（官方 `plugin/auto-hook.mjs` 就是映射到
`<home>/context-forge/auto/<sid>.json`）。

---

## 5. 结构化结果与原因码

核心/流程不写 `console`，不返回面向人的长文案，统一结构化结果：

- 压缩：`{ok:true, digest, digestMessage, plan, removedTokens, digestTokens, droppedTokens, elapsedMs, mode}`；
  失败：`{ok:false, reason, planReason?, error?, elapsedMs?, droppedTokens?, …}`。
  原因码都在 `contract/names.mjs` 的封闭集里：`timeout`、`algorithm-error`、`digest-invalid`、`covers-mismatch`、
  `digest-empty`、`duplicate-digest`、`not-enough-net-saving`、`apply-failed`、`no-events`、`plan-unavailable`、
  `no-scoped-events`、`algorithm-invalid`、`selection-unknown`、`usage-unknown` 等。
- 召回：`{ok, skipped?, error?, algorithm?, totalClaims?, candidates?, hits?, result?, selection?, policy?}`；
  `skipped` 含 `disabled` / `no-query` / `no-scope` / `no-store` / `empty-store` / `no-usable-claims` /
  `all-injected` / `algorithm-error` / `invalid-recall`。
- 提取：`{ok, provider, episode, scopeKey, limit, claims, accepted, errors, written?, error?}`。
- 自动压缩一步：`{ok, ran, reason, state?, decision?, outcome?, outcomeRecord?, benefit?, saved?}`。

---

## 6. 生命周期

- **算法注册**：`defineAlgorithmPlugin` / `registry.register` → 返回 `handle.unregister()`（幂等）；
  宿主 `ctx.provide("contextForge", service)`，`service.apiVersion` 协商；
  `ctx.effect` 清理时逆序注销。
- **状态版本**：`infra/state-store.mjs` 支持 `version` 封装与 `migrate({version,data})`；
  旧无 version 文件按 legacy 迁移，迁移失败/版本不认识 → `null`（当空状态），不抛。
- **会话状态**：`flows.resetSession` 清三类流程状态；`flows/memory-auto.mjs` 的 `createMemoryAutoFlow` 负责自动记忆的计数/游标/状态；官方宿主的 `agent/created`（仅 `clear`）与
  `/forge reset-session` 做备份式复位（在 `plugin/lifecycle.mjs`）。
- **共享会话上下文**：宿主为每个会话维护一个 `SessionContext`（压缩适配器与召回适配器共用）；`session/event` 转 `observe`，
  `agent/status` idle 转 `idle`，`agent/turn-stopping` 转 `turnEnd`，`agent/disposed` 与 `agent/created` clear 释放上下文。
  对象 provider 的命名空间状态 `cap:<kind>:<id>:<sid>:<key>` 走同一 state 端口（宿主实现于 `plugin/state-port.mjs`）。
- **记忆注入**：`session.memory.inject(recallOutcome)` 对对象形态 provider 调它的 `inject`；对简单形态（`run`）记忆 provider
  用 `buildRecallInjection` 渲染标准召回消息。宿主召回消息插入优先用该 Injection，provider 侧失败才回退本地渲染。
- **归档 / 复位**：宿主用 DSH 的 `domain/changed`（workspace 域 `archivedSessionIds` 新增）转发到 `session.archive()`；
  归档不销毁会话、不 evict 上下文，取消归档后可再次触发。`/forge reset-session` 先备份状态文件，再走 `session.reset()`
  （引擎状态 / 对象 provider 会话 / `cap:` 命名空间状态一起清）。
- **设置页能力展示**：`buildCatalog` 为每个算法条目加 `session` 元数据（`form:"object"` + 契约允许的
  `required` / `optional` 生命周期方法，或 `form:"function"`）；设置页据此显示「对象会话」徽章与执行形态、
  生命周期能力行。它展示的是契约允许的能力面，provider 实际实现哪些可选钩子以它的会话对象为准。
- **记忆整理钩子**：对象 memory provider 可选实现 `refresh(input)` / `consolidate(input)`；通过
  `session.memory.refresh(input?)` / `session.memory.consolidate(input?)` 按需调用（SDK 不在步前/轮末自动调用）。
  provider 未实现时返回 `{ok:true, called:false, skipped:"no-refresh"|"no-consolidate"}`；钩子抛错返回 `{ok:false, error}`。

---

## 7. 不进 SDK 的清单

- 内置算法实现与默认选择（`algorithms/`、`REGISTRY`、`BUILTIN`、`DEFAULT_SELECTION`）。
- DSH 适配：`plugin/auto-hook.mjs`（事件绑定）、`plugin/recall-inject.mjs`（消息注入 + 诊断文件）、
  `plugin/extract-once.mjs`（会话日志查找）、
  `plugin/lifecycle.mjs`（probeHost/probeStore/命令实现）、`plugin/api.mjs` / `route.mjs` / `commands.mjs`、
  `plugin/status.mjs`、`plugin/session-meta.mjs`、`plugin/memory-tools.mjs`、`plugin/compress-tool.mjs`。
- 客户端 UI（`client.js`）、设置页、HTTP 路由、host 工具声明。
- 某个商店 / 某个产品专属规则、模板、文案。

> 说明：`contract/session-log.mjs`、`contract/scan-graphs.mjs`、`contract/classify.mjs` 带 DSH / 棋谱领域色彩，
> 目前作为「领域基础设施」留在 contract（文件头有说明）；它们是零依赖纯函数，第三方不用也不受影响。

---

## 8. 打包与导出

一个包、多个子路径（根 `.` 保持稳定小集合）：

```json
"./contract/*": "./contract/*",
"./infra": "./infra/index.mjs",
"./engine": "./engine/index.mjs",
"./ports": "./ports/index.mjs",
"./flows": "./flows/index.mjs",
"./testing": "./testing/index.mjs"
```

- 独立半入口（`contract` / `infra` / `engine` / `ports` / `flows` / `testing`）零 peer、零第三方依赖；
  宿主插件需要的 Cordis/DSH 只在接入半的适配器里（由宿主注入，SDK 自己不 import DSH）。
- `sideEffects` 语义：所有模块 import 时无副作用。

---

## 9. 怎么验收（对应 `dsh-plugin-sdk` 技能清单）

```bash
node --test test/                      # 全量（含 sdk-kit 独立流程 + 边界测试）
node scripts/wiring.mjs --check        # 接线门禁
node examples/standalone-kit/run.mjs   # 不装 DSH 的独立流程
node scripts/conformance.mjs ./examples/acme-context-algos/index.mjs  # 第三方契约验收
```

| 检查 | 现状 |
|---|---|
| 第三方不装宿主能跑独立半 + conformance | `test/sdk-kit.test.mjs` + `examples/standalone-kit` |
| 装了宿主只加一段注册就出现在目录/流程 | `test/sdk-authoring.test.mjs` |
| 内置实现、第三方实现、测试走同一公开契约 | 内置 `algorithms/` 只 import `contract/*`；官方 `plugin/auto-hook.mjs` 调 SDK `flows`/`engine` |
| kit import 闭包里没有宿主/DSH/Cordis/第三方依赖 | `test/workspace-structure.test.mjs`（全 SDK + kit 越层检查） |
| SDK 里没有内置算法 / 内置配方 / UI | 边界测试 + 文件列表 |
| 产品默认值可覆盖；import 无副作用；无全局单例 | `ports`/`flows` 全部参数/端口注入；`createRegistry` 每宿主自建 |
| 结构化返回 + 原因码 + `CONTRACT_VERSION` | `contract/names.mjs` + 各 flow 返回形状 |
| 旧导出还在 | `plugin/paths.mjs`、`auto-state.mjs`、`algorithm-settings.mjs`、`claim-store.mjs`、`claim-validity.mjs`、`memory-store.mjs`、`surface-range.mjs` 均为兼容 shim |

---

## 10. 现状与后续

已下沉（v1.9.12 / v1.9.13）：

- `plugin/{paths,auto-state,algorithm-settings,claim-store,claim-validity,memory-store}.mjs` → `sdk/infra/`（原文件变 shim）；
- `plugin/surface-range.mjs` → `sdk/engine/`；`plugin/compress-core.mjs` / `plugin/extract-core.mjs` / `plugin/recall-inject.mjs` 的核心 → `sdk/engine/`（宿主包装保留旧签名）；
- `plugin/auto-hook.mjs` → DSH 适配器，编排走 `sdk/flows` 的 `beforeModelStep` / `compressNow`；
- `plugin/memory-auto.mjs` → DSH 适配器，计数/判定/游标/分批/写库走 `sdk/flows` 的 `createMemoryAutoFlow`（v1.9.13）；
- `plugin/recall-inject.mjs#createRecallInjector` → 选算法/读库/去重走 `sdk/flows` 的 `engine.recall`，适配器只留 query/scope 提取、消息插入与诊断文件（v1.9.13）；
- `plugin/lifecycle.mjs` 的 `sessionStateFiles` / `resetSessionState` / `pruneSessionStates` / `STATE_KINDS` → `sdk/flows/lifecycle.mjs`，plugin 只转发；probeHost / probeStore / `/forge` 命令仍在宿主；
- 新增 `ports`、`flows`、`testing`、`contract/recall.mjs`；`test/sdk-kit.test.mjs` 覆盖独立使用。

仍在宿主侧（设计上属于适配/产品层）：

- `recall-inject` 的 recall 消息渲染/插入位置与 `recall-last.json` 诊断（选算法/读库/去重已走 `sdk/flows`）；
- `lifecycle.mjs` 的 DSH 探测/命令实现（通用状态版本与重置已在 `infra/state-store` + `flows.resetSession`）。

后续若要让第三方复用更多流程，可按同样方式把 recall 消息生成（`renderRecallText` / `buildRecallMessage`）与
插入位置逻辑沉到 `flows`，宿主只留 payload/事件翻译与诊断文件。
