/**
 * 兼容出口：`@morning-start/dsh-context-forge/contract`（v1.7-b 起 longmemory 等外部消费者用它拿到 `claimsGate` 等）。
 * v1.9.3 起契约层与核心（内置算法）合成一个 SDK：`@morning-start/dsh-context-forge-sdk`（packages/sdk 的 contract/ 与 algorithms/ 两层）；
 * 这里只是转发旧出口，不是第二份实现。新代码请直接依赖 SDK（`…-sdk/contract/…` 或 `…-sdk/algorithms/…`）。
 */
export * from "@morning-start/dsh-context-forge-sdk/contract/index.mjs";
