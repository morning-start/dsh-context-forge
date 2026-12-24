# 14 · SDK 与第三方算法插件接入（v1.9.3）

> **已被 [22-SDK边界修正-算法移出SDK.md](22-SDK边界修正-算法移出SDK.md)（v1.9.11）修正**：SDK 不再含 `algorithms/`；内置算法回到根主包 `algorithms/`，`sdk/index.mjs` 不再重导出 `REGISTRY`。本文其余内容保留为 v1.9.3 当时的记录。
>
> 2026-12-23。用户：参考 dsh-factory 把契约和核心合成一个 SDK；「SDK 主要是为第三方插件服务。有可能一些人使用了我们的契约，自己写了独立的插件，但也想接入我们的契约。这种时候，可以让他人快速地进行改造，统一接入到同一个契约和编排流程当中，从而构建一个能把所有压缩和记忆插件都接入进来的生态。」

## 1 · 结论

- `@morning-start/dsh-context-forge-core` → **`@morning-start/dsh-context-forge-sdk`**（目录 `packages/sdk`，0.1.0，零第三方依赖）。
- 一个 SDK 包、两层 + 两个接入面：`contract/`（契约）、`algorithms/`（内置算法/核心实现）、`service.mjs`（宿主对第三方的注册服务）、`authoring.mjs`（第三方接入助手 `defineAlgorithmPlugin`）。
- 第三方**只依赖 SDK**：把自己的压缩/记忆/提取实现包成 contract 描述符，经 `defineAlgorithmPlugin` 导出为普通 DSH 插件；装不装宿主由 SDK 自己处理；装了宿主 = 注册进宿主同一个 registry，设置页可选、自动压缩/召回/提取都走同一套编排；没装宿主 = 静默不做事（它自己原有的独立功能照旧）。

## 2 · 包结构与入口

```
packages/sdk/                     @morning-start/dsh-context-forge-sdk 0.1.0
├─ index.mjs                      export * from contract/index + algorithms/index + service + authoring
├─ service.mjs                    CONTEXT_FORGE_SERVICE="contextForge"、PROVIDER_SERVICE_API_VERSION=1、createProviderService({registry})
├─ authoring.mjs                  defineAlgorithmPlugin({name, compression?, memory?, extraction?}) → {name, apply}
├─ contract/                      契约层（names/validate/schema/scope/conformance/provider/registry/selection/catalog/…）
└─ algorithms/                    内置算法（FFE/UCF/LCR/RPR/UCE）+ REGISTRY
```

exports：`.`、`./index.mjs`、`./service.mjs`、`./authoring.mjs`、`./contract`、`./contract/*`、`./algorithms`、`./algorithms/*`、`./package.json`。
根 `@morning-start/dsh-context-forge` 只依赖 `…-sdk: workspace:*`；`contract-shim.mjs`（旧 `./contract` 出口）转发到 `…-sdk/contract/index.mjs`。

## 3 · 契约层小改：`registry.unregister(kind, id)`

第三方插件卸载/热重载必须能把注册撤掉（否则 registry 残留、同名 id 重新注册 `provider/duplicate`）。
`createRegistry` 增 `unregister(kind,id): boolean`（kind 不合法抛 `provider/unknown-kind`；没有返回 false）。其余 API 不变。
`effectiveSelection` 对「已保存但已注销」的 selection 本来就 try/catch 回退默认（saved:false）→ 卸载后设置/自动编排不会炸。

## 4 · 宿主服务：`ctx.provide("contextForge", service)`

根 `index.js` 在 `apply` 的 effect 里 `ctx.provide(CONTEXT_FORGE_SERVICE, createProviderService({ registry: REGISTRY }))`（失败只跳过这一项，不影响内置编排）。服务形状（apiVersion 1）：

| 成员 | 说明 |
|---|---|
| `apiVersion` / `contractVersion` / `pluginVersion` | `1` / `CONTRACT_VERSION`（1.8）/ 可为 null |
| `register(kind, def)` | 调 `registry.register`（先 `define*` 校验）；返回 `{ kind, id, version, unregister() }`（`unregister` 幂等） |
| `unregister(kind, id)` | 布尔 |
| `list(kind)` / `get(kind,id)` / `ids(kind)` | 只读视图（`get` 不存在的返回 null） |

用 Cordis 服务对象（结构化接口）而不是模块级单例：第三方的 SDK 副本与宿主的副本可能不是同一版本/同一模块实例；服务对象 + `apiVersion`/`contractVersion` 才是对接面。
注意：register 进的就是宿主 `index.js` 正在用的那个 `REGISTRY` 实例 —— 所以「注册了但设置页看不到 / 自动编排不用」这种分叉不会发生。

## 5 · 第三方接入：`defineAlgorithmPlugin`

```js
import { defineAlgorithmPlugin } from "@morning-start/dsh-context-forge-sdk";
export const { name, apply } = defineAlgorithmPlugin({
  name: "acme-context-algos",              // 第三方 DSH 插件自己的 name
  compression: [{ id: "acme-summarize", version: 1, title: "…", deterministic: false, usesModel: true, run }],
  memory: [{ id: "acme-recall", version: 1, title: "…", deterministic: true, usesModel: false, run }],
  extraction: [ … ],                        // 可选
});
```

`apply(ctx)` 流程：
1. 若 `ctx.get("contextForge")` 已有服务 → 立即对每个 def `service.register(kind, def)`；
2. 否则若 `ctx.inject` 存在 → `ctx.inject(["contextForge"], (child) => …)`（宿主后加载也能接上）；
3. 都没有（没装宿主）→ 静默返回，不抛；
4. 注册过程中任一失败（如 `provider/duplicate`）→ 逆序回滚本插件已注册的条目并抛出（加载失败原因可见）；
5. 成功后用 `ctx.effect(() => off, "context-forge-sdk:<name>")` 挂清理：卸载/热重载时每个 `handle.unregister()`。
- 创建期即 `defineCompressionAlgorithm` / `defineMemoryAlgorithm` / `defineExtractionAlgorithm` 校验（`provider/invalid` 早发现）；`name` 必填；至少要有一个算法。

**注册后的效果（同一编排）**：`buildCatalog(registry)` 每次按 registry 实时生成 → 设置页三个区块（压缩算法 / 记忆算法 / 记忆提取）自动出现第三方条目可点选；
选中保存经 `validate("selection")` + `resolveSelection(selection, registry)`（第三方 id 合法）；运行期
`createAutoPreStep`（`agent/pre-step` 自动压缩）/`createRecallInjector`（`agent/pre-step` 自动召回）/`createMemoryAuto`（`agent/turn-stopping` 自动提取）都从同一 registry `select(kind, selection[kind])` 取 provider，
过同一套 `validateDigest`/`validateRecall`/`checkExtractionConformance` 闸门 → 编排流程零改动接入。

**边界**：
- 第三方 `run` 在宿主机进程内执行（与内置算法同权限），没有沙箱隔离；
- 无 per-provider 配置/凭据管理、无第三方自己的设置页卡片扩展（只能利用描述符现有字段：summary/description/bestFor/pairedWith/autoTrigger/…）；
- 默认选择 = registry 该类按 id 排序第一个：若第三方 id 排在前面、且用户**从未保存过** selection，会影响默认选择（已保存的配置不受影响）；
- `defineAlgorithmPlugin` 处理的是「接入」不是「独立运行」：没装宿主时静默，它自己原本的独立功能是否保留由第三方插件自己决定；
- 没有真实第三方 DSH 实机验证（仅单测 + 假 ctx；真机验证需要发布 SDK + 写一个示例第三方插件）。

## 6 · 验证

- `test/sdk-authoring.test.mjs` 4 条：registry.unregister + service（register/handle.unregister 幂等 / unknown kind）；宿主在时三类注册 → catalog 出现、effectiveSelection saved:true、resolveSelection 选到第三方；宿主后加载（inject 回调）与没装宿主；描述符非法/撞 id 回滚。
- `test/workspace-structure.test.mjs` 更新为 SDK 断言（packages 只有 sdk、exports 含 service/authoring、index 四段重导出、files `*.mjs` 等）。
- `pnpm test` → **206 pass / 0 fail**；`pnpm run gate` → PASS · unsettled=9 · todo=3；`pnpm pack`（临时）→ 见台账。
- **未发布**（用户：暂时不发布契约和核心→SDK）。

## 7 · v1.9.4 补充（design 15 的 C 批）

- `defineAlgorithmPlugin` 的返回值多 `providers`（按 kind 的已校验描述符；给 CLI / 测试用，DSH 只读 `name`/`apply`）：
  `export const { name, apply, providers } = defineAlgorithmPlugin({...})`。
- 新增 `scripts/conformance.mjs`（`npm run conformance -- <模块路径>`）与 `examples/acme-context-algos`（三端口全过）。
- `checkMemoryConformance` 改 **async** 并支持 `deterministic:false`（记忆算法可以是调模型的异步实现；旧同步调用方要 `await`；契约 1.9）。
- 生成式 / `usesModel` 压缩器现在能真的运行：`autoPolicy.modelAlgorithmsAllowed:true` 进自动通道（受 `timeoutMs` 限制；超时 / 抛错不改 surface）或 `context_compress_now` 手动触发（不看阈值 / 开关 / 模型闸门；仍走同一套校验 / 净省 / 替换）。
- 边界：示例过 conformance 与假 ctx 注册，**没有在真实 DSH 里接入**；无沙箱 / 无 per-provider 配置仍未做。
