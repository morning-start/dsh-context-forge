/**
 * 兼容出口：`@morning-start/dsh-context-forge/contract`（v1.7-b 起 longmemory 等外部消费者用它拿到 `claimsGate` 等）。
 * v1.9.2 起契约层拆成独立 workspace 包 `@morning-start/dsh-context-forge-contract`（packages/contract）；
 * 这里只是转发旧出口，不是第二份实现。新代码请直接用契约包。
 */
export * from "@morning-start/dsh-context-forge-contract";
