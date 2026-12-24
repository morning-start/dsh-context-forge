/**
 * SDK 流程层入口（独立半）：多步、跨事件、带状态的基础流程。
 *
 *   createContextForgeEngine({ registry, config?, ports?, selection?, ... })
 *     · beforeModelStep  —— 自动压缩一步（usage → 判定 → 压缩 → 记账）
 *     · compressNow      —— 手动压缩一次（不看阈值/开关）
 *     · recall           —— 召回一次（选算法 → 读库 → 去重 → validateRecall）
 *     · extract          —— 提取一次（选 provider → runExtraction → 可选写库）
 *     · resetSession     —— 清本会话状态
 *   全部通过 ports（clock/logger/state/store）注入宿主能力；默认内存实现，import 无副作用。
 */
export * from "./create-engine.mjs";
export { default } from "./create-engine.mjs";
export * from "./memory-auto.mjs";
export * from "./lifecycle.mjs";
export * from "./session.mjs";
