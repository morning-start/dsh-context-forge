/**
 * @morning-start/dsh-context-forge-core 入口。
 *
 * 一个包、两层的"共享核心"：
 *   · ./contract/   —— 契约层：封闭集/校验/schema/作用域/端口/注册表/选择/一致性/自动策略（零依赖，不 import 本包其它层）
 *   · ./algorithms/ —— 内置算法：FFE/UCF（压缩）、LCR/RPR（召回）、UCE（提取）+ REGISTRY（只 import ../contract/…）
 * 根主包（@morning-start/dsh-context-forge，DSH 插件）依赖本包；第三方实现算法也可只依赖本包。
 * 本文件只做重导出：默认面 = 内置算法那面（REGISTRY / BUILTIN / DEFAULT_* / compressSession / recall …）。
 */
export * from "./algorithms/index.mjs";
