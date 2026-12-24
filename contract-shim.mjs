/**
 * 兼容出口：`@morning-start/dsh-context-forge/contract`（v1.7-b 起 longmemory 等外部消费者用它拿到 `claimsGate` 等）。
 * 契约层是通用 SDK `@morning-start/dsh-context-forge-sdk` 的 `contract/`；内置算法属根主包自己的 `algorithms/`（v1.9.11 起不再在 SDK 里）。
 * 这里只是转发旧出口，不是第二份实现。新代码请直接依赖 SDK 契约（`…-sdk/contract/…`）。
 */
export * from "@morning-start/dsh-context-forge-sdk/contract/index.mjs";
