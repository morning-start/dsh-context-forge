/**
 * algorithms/index.mjs —— 内置算法的注册表（唯一一份）。
 *
 * 契约 v1.2 的"端口"：压缩一个输入形状（events + graph → digest），记忆一个（claims + query → recall）。
 * 两个内置实现都是确定性的：同样的输入永远同样的输出，无网络、无模型、无随机。
 */
import * as compressionFailureFirst from "./compression-failure-first.mjs";
import * as memoryLexical from "./memory-lexical.mjs";

export const BUILTIN = Object.freeze({
  compression: [
    {
      id: "failure-first-extractive",
      version: compressionFailureFirst.version,
      title: "失败优先抽取式压缩（FFE）",
      why: "每条保留项都是事件原文的逐字子串；不调模型、不改写",
      run: compressionFailureFirst.compressSession,
    },
  ],
  memory: [
    {
      id: "lexical-claim-recall",
      version: memoryLexical.version,
      title: "词面召回（LCR）",
      why: "ASCII 词 + 中文 2-gram + IDF + kind 权重；作用域严格相等；遮蔽态不召回",
      run: memoryLexical.recall,
    },
  ],
});

/** 默认用哪个：两个列表今天各只有一个实现，取第一个。 */
export const DEFAULT_COMPRESSION = BUILTIN.compression[0];
export const DEFAULT_MEMORY = BUILTIN.memory[0];
export { compressSession, pickQuoteLine } from "./compression-failure-first.mjs";
export { recall, tokenize } from "./memory-lexical.mjs";