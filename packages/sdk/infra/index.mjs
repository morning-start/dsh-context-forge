/**
 * SDK 基础设施层入口（独立半）：纯机械件 + 默认存储/状态/配置实现，不读 DSH、不 import Cordis。
 *
 *   paths                —— 可配置 home 下的路径约定（config / state，旧名只读回退）
 *   atomic               —— 原子写（tmp + rename）、JSON 读写
 *   state-store          —— 状态端口默认实现：内存版 / 文件版（带 key 消毒与可选版本封装）
 *   auto-state           —— 自动压缩每会话状态（tick / observeUsage / applyRunOutcome / prune）
 *   algorithm-settings   —— 每算法可调参数：schema 默认值 ← 配置里的合法值
 *   claim-store          —— 自包含 claim store（与 longmemory 同字节格式）
 *   memory-store         —— 写 claims 到 store（带跨进程写锁）+ 位置解析
 *   claim-provenance     —— claim 的记录算法溯源（_store.recordedBy）
 *   claim-validity       —— 召回前 file-exists 适用条件核验
 */
export * from "./paths.mjs";
export * from "./atomic.mjs";
export * from "./state-store.mjs";
export * from "./auto-state.mjs";
export * from "./algorithm-settings.mjs";
export * from "./claim-store.mjs";
export * from "./memory-store.mjs";
export * from "./claim-provenance.mjs";
export * from "./claim-validity.mjs";
export * from "./claim-store-port.mjs";
