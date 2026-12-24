/**
 * @morning-start/dsh-context-forge-sdk 入口 —— 通用层，面向第三方算法插件与宿主：
 *   · ./contract/   —— 契约层：封闭集/校验/schema/作用域/端口/注册表/选择/一致性/自动策略纯函数/每算法可调参数（settings schema）；零依赖，不 import 本包其它层
 *   · ./service.mjs —— 宿主的 `contextForge` 服务（注册表对外面）：createProviderService / CONTEXT_FORGE_SERVICE
 *   · ./authoring.mjs —— 第三方接入：defineAlgorithmPlugin（把已有算法的插件快速改造成可接入的 DSH 插件）
 *
 * 边界（v1.9.11）：SDK 只放通用能力（契约 + 接入面 + 通用编排策略纯函数），**不放任何算法实现**。
 * 内置算法（FFE/UCF/LCR/RPR/UCE + REGISTRY）是根主包 @morning-start/dsh-context-forge 的内置 provider，
 * 位于仓库根部 `algorithms/`，依赖 SDK 的 contract 子路径，不属于 SDK 发布物。
 *
 * 默认入口 "."：契约一致性面 + 第三方 Authoring API + 宿主服务。
 * 细粒度按子路径：`…-sdk/contract/names.mjs`、`…-sdk/service.mjs`、`…-sdk/authoring.mjs`。
 */
export * from "./contract/index.mjs";
export * from "./service.mjs";
export * from "./authoring.mjs";
