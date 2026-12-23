/**
 * 契约层入口（@morning-start/dsh-context-forge-core 的 contract/ 层）。
 *
 * 只重导出 conformance 的命名导出 —— 与旧出口 `@morning-start/dsh-context-forge/contract`
 *（历史上直接指向 contract/conformance.mjs）等面。其余契约模块按子路径引用，例如
 * `@morning-start/dsh-context-forge-core/contract/names.mjs`；根主包里的 `contract-shim.mjs`
 * 就是转发到本文件，供 longmemory 等仍用旧出口的消费者。
 */
export * from "./conformance.mjs";
