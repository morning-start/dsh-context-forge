# 25 · SDK 缺口补齐：统一注入、协同协议、有效期端口

> 2026-12-25。承接 [24](24-领域服务契约-压缩与记忆的生命周期.md) 的“明确还没做”与上一轮功能审计。
> 本轮只补 **SDK 这一类实现共有的能力面**；不把某一种算法（折叠策略、LLM 摘要、claim 状态机）
> 搬进 SDK。

## 1 · 本轮补的三件事

### 1.1 宿主 pre-step 真正走完整流水线

问题：`auto-hook` 与 `recall-inject` 是两个独立监听器。前者只调 `compression.beforeStep`，
`reinject` 没进 `decision.messages`；后者自己调一次 `memory.recall / inject`，只取第一条注入。
`SessionContext.beforeStep` 的完整流水线在产品里实际没跑。

做法：新增 `plugin/pre-step.mjs`，由 `index.js` 只挂这一条 pre-step 入口：

```
next() → decision
→ 读 session / usage / 本步真人 query / recall policy
→ SessionContext.beforeStep({
     events, usage, query, recallPolicy
   })  // 压缩 → 压缩 reinject → 召回 → 记忆 inject → mergeInjections
→ 把合并后的全部 Injection 按 placement 插入 decision.messages
→ 写 recall-last.json / 每会话 recall/<sid>.json 的 last
```

- `usage` 缺失时压缩自然返回 `usage-unavailable`，但记忆召回仍会执行（与旧链路兼容）。
- `applyInjections` 只做 placement 分组：`prepend`、`after-claimed`、`append`；不改原数组。
- `auto-hook` 继续负责手动压缩工具（`compressNow`）；`recall-inject` 保留原有导出与
  `recordRecallOutcome` 供诊断/兼容，但不再由宿主重复挂载。

### 1.2 roots / settled / budget 从“只有校验”变成可调用协议

- `contract/protocols.mjs`：`makeRoots / makeSettled / makeBudget` 补时间戳与默认 version，
  并复用 `validate.mjs` 的形状校验；失败抛 `ContractError`（沿用具体错误码/path）。
- `ports.createProtocolStore({state})`：`get/list/set`，默认把值落在 StatePort 的
  `cap:protocol:roots:all` / `cap:protocol:settled:all` / `cap:protocol:budget:all`；
  第三方可替换成文件、数据库或旧协议文件的适配器。
- `SessionContext.protocols`：
  - `roots.get()` / `roots.set({graphRoot,dshHome,version?,writtenAt?})`
  - `settled.get(edgeId)` / `settled.list()` / `settled.set({edgeId,by,episode,settledAt?})`
  - `budget.get(owner)` / `budget.list()` / `budget.set({owner,stepCapTokens,updatedAt?})`
  - 返回 `{ok, ...}`；非法形状 `{ok:false,error:"invalid",errors}`；写失败 `storage/write-failed`。
- 对象 provider 的 `createSession(context)` 也能拿到 `context.protocols`。
- `beforeStep` 在未显式传 `reinjectBudgetTokens` / `recallBudgetTokens` 时，会读取
  `budget[compact]` / `budget[memory]` 的 `stepCapTokens` 作为两侧注入上限；最终仍受
  `injectionBudgetTokens` 总截断。何时写 roots、何时结算仍由算法/宿主策略决定。

### 1.3 claim 有效期从“只会 file-exists”扩成端口

- 保留默认：`fileExistsPreconditionOk` 的 file-exists 方向感知行为不变。
- 新增 `checkClaimValidity(claim,{baseDir,validators,now})`：
  - `validity.type:"file"` 在没有同名 precondition 时也做核验；
  - `commit / version` 等实现特定类型调用 `validators[type]`；
  - 没有 validator / validator 抛错时按“无法核验放行”，不误杀。
- `runRecall` / `engine.recall` / `SessionContext.memory.recall` 接受
  `claimValidity`（函数或 `{check, validators}`）或 `ports.claimValidity`；
  commit/version 的具体实现由宿主/记忆算法注入。

## 2 · 明确不做（不是遗漏）

- **折叠 / checkpoint / LLM 摘要引擎**：`compress` 的具体策略、是否分层、折叠几代、是否调模型
  是压缩 provider 的实现；SDK 只保证 `compress / shouldCompress / reinject / observe` 与替换编排。
- **claim 生命周期的自动治理与存储链**：何时触发 supersede / invalidate / adjudication、如何合并与治理
  仍由记忆 provider/宿主决定；SDK 后来补了纯状态机（design 30）与 `refresh / consolidate` 入口、
  有效期端口，但不替实现决定何时触发、怎么写库。
- **旧棋谱的 `roots.json` 等具体文件布局**：本轮给的是通用 `protocols` 端口；旧路径适配属于产品/适配层。

## 3 · 验收

- 新增 `test/pre-step.test.mjs`：统一流水线、压缩重注入、记忆注入、usage 缺失仍召回、placement。
- 新增 `test/sdk-protocols.test.mjs`：协议读写/校验/跨会话共享/对象 provider 上下文。
- `test/claim-validity.test.mjs` + `test/sdk-kit.test.mjs`：file + 注入 validator 的召回过滤。
- 全量 `node --test test/`、`node scripts/wiring.mjs --check`、`examples/standalone-kit/run.mjs`、
  `scripts/conformance.mjs` 继续通过。
