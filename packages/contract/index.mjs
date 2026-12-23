/**
 * 契约包入口（@morning-start/dsh-context-forge-contract）。
 *
 * 只重导出 conformance 的命名导出 —— 与旧出口 `@morning-start/dsh-context-forge/contract`
 *（历史上直接指向 contract/conformance.mjs）等面。其余模块按子路径引用，例如
 * `@morning-start/dsh-context-forge-contract/names.mjs`。
 */
export * from "./conformance.mjs";
