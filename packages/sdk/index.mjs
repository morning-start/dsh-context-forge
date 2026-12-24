/**
 * @morning-start/dsh-context-forge-sdk 入口 —— 稳定默认面（契约一致性面 + service + authoring）。
 *
 * 两半布局（v1.9.12，详见 docs/SDK.md）：
 *   独立半（kit，不装宿主也能用；只 import node:/包内相对，不 import DSH/Cordis/第三方包）：
 *     · ./contract/  —— 契约：封闭集/校验/schema/作用域/注册表/选择/一致性/自动策略/召回策略/settings schema/夹具
 *     · ./infra/     —— 基础设施：paths / atomic / state-store / auto-state / algorithm-settings / claim-store / memory-store
 *     · ./engine/    —— 一次动作：surface-range / compress / extract / recall
 *     · ./ports/     —— Clock / Logger / State / ClaimStore / HostPorts 形状 + 内存/文件默认实现
 *     · ./flows/     —— 基础流程：createContextForgeEngine（beforeModelStep / compressNow / recall / extract / resetSession）
 *     · ./testing/   —— conformance 重导出 + fake session/host
 *   接入半（第三方插件接入宿主 `contextForge` 服务）：
 *     · ./service.mjs / ./authoring.mjs（defineAlgorithmPlugin）；本入口重导出它们。
 *
 * 边界：SDK 只放通用能力，**不放任何算法实现**。内置算法（FFE/UCF/LCR/RPR/UCE + REGISTRY）是根主包
 * @morning-start/dsh-context-forge 的内置 provider（仓库根部 `algorithms/`），只依赖 SDK 的 contract 子路径。
 * 细粒度按子路径：`…-sdk/contract/names.mjs`、`…-sdk/flows`、`…-sdk/engine/compress.mjs`、`…-sdk/infra`、
 * `…-sdk/ports`、`…-sdk/testing`、`…-sdk/service.mjs`、`…-sdk/authoring.mjs`。
 */
export * from "./contract/index.mjs";
export * from "./service.mjs";
export * from "./authoring.mjs";
