/**
 * @morning-start/dsh-context-forge-sdk 入口 —— 一个 SDK 包、面向第三方算法插件与宿主：
 *   · ./contract/   —— 契约层：封闭集/校验/schema/作用域/端口/注册表/选择/一致性/自动策略（零依赖，不 import 本包其它层）
 *   · ./algorithms/ —— 内置算法（核心实现）：FFE/UCF（压缩）、LCR/RPR（召回）、UCE（提取）+ REGISTRY（只 import ../contract/…）
 *   · ./service.mjs —— 宿主的 `contextForge` 服务（注册表对外面）：createProviderService / CONTEXT_FORGE_SERVICE
 *   · ./authoring.mjs —— 第三方接入：defineAlgorithmPlugin（把已有算法的插件快速改造成可接入的 DSH 插件）
 *
 * 默认入口 "."：契约一致性面 + 内置算法面 + 第三方 Authoring API。
 * 细粒度按子路径：`…-sdk/contract/names.mjs`、`…-sdk/algorithms/memory-lexical.mjs`、`…-sdk/service.mjs`、`…-sdk/authoring.mjs`。
 */
export * from "./contract/index.mjs";
export * from "./algorithms/index.mjs";
export * from "./service.mjs";
export * from "./authoring.mjs";
