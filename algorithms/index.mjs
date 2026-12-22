/**
 * algorithms/index.mjs —— 内置算法的注册表（唯一一份）。
 *
 * v1.3 起，每个内置实现都是一个**契约提供方**：
 *   · 用 `defineCompressionAlgorithm` / `defineMemoryAlgorithm` 定义（声明 deterministic / usesModel / lossless）；
 *   · 注册进一个 `REGISTRY`（createRegistry）；宿主可以用同一个契约注册第三方实现，用户按 id 选择。
 *
 * 两个内置实现都是确定性的：同样的输入永远同样的输出，无网络、无模型、无随机。
 */
import { defineCompressionAlgorithm, defineMemoryAlgorithm } from "../contract/provider.mjs";
import { createRegistry } from "../contract/registry.mjs";
import { defaultSelection } from "../contract/selection.mjs";
import * as compressionFailureFirst from "./compression-failure-first.mjs";
import * as memoryLexical from "./memory-lexical.mjs";

/** @type {readonly any[]} */
export const BUILTIN = Object.freeze({
  compression: Object.freeze([
    defineCompressionAlgorithm({
      id: "failure-first-extractive",
      version: compressionFailureFirst.version,
      title: "失败优先抽取式压缩（FFE）",
      description: "从一局里挑出 failure 边对应的错误行 + 最近真人指令；每条保留项都是事件原文的逐字子串；不调模型、不摘要。",
      deterministic: true,
      usesModel: false,
      lossless: false,
      run: compressionFailureFirst.compressSession,
    }),
  ]),
  memory: Object.freeze([
    defineMemoryAlgorithm({
      id: "lexical-claim-recall",
      version: memoryLexical.version,
      title: "词面召回（LCR）",
      description: "ASCII 词 + 中文 2-gram + IDF + kind 权重；作用域严格相等；invalidated/stale/disputed 不召回。",
      deterministic: true,
      usesModel: false,
      run: memoryLexical.recall,
    }),
  ]),
});

/** 内置算法的注册表：宿主可直接用它；要加自己的实现就再 createRegistry(...) 把内置的 seed 进去。 */
export const REGISTRY = createRegistry(BUILTIN);

/** 默认选择：每类按 id 排序的第一个（今天各只有一个）。 */
export const DEFAULT_SELECTION = Object.freeze(defaultSelection(REGISTRY));

export const DEFAULT_COMPRESSION = REGISTRY.select("compression", DEFAULT_SELECTION.compression);
export const DEFAULT_MEMORY = REGISTRY.select("memory", DEFAULT_SELECTION.memory);

export { compressSession, pickQuoteLine } from "./compression-failure-first.mjs";
export { recall, tokenize } from "./memory-lexical.mjs";