/**
 * SDK 引擎层入口（独立半）：一次动作怎么跑完 —— 选区间/组输入/超时/校验/判定/落盘。
 *
 *   surface-range —— 在 session.surface（nodes/eventAt/deriveEventMessage）上选可压区间（纯函数）
 *   compress      —— attemptCompression（超时 → 校验 → covers → 幂等 → 净省 → applyReplacement）
 *   extract       —— runExtraction（provider.run + checkExtractionConformance）
 *   recall        —— runRecall（适用条件过滤 + 去重 + provider.run + validateRecall）
 *
 * 引擎不读配置/文件/DSH、不选算法：这些从参数/端口进（flows 与宿主适配层负责）。
 */
export * from "./surface-range.mjs";
export * from "./compress.mjs";
export * from "./extract.mjs";
export * from "./recall.mjs";
