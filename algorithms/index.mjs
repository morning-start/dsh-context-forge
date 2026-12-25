/**
 * algorithms/index.mjs —— 内置算法的注册表（唯一一份）。
 * 归属：根主包 @morning-start/dsh-context-forge 的内置 provider（**不属于 SDK**）；
 * 只依赖 `@morning-start/dsh-context-forge-sdk/contract/*` 与 node:，不 import DSH 运行时。
 *
 * v1.4：每个内置实现都是一个**契约提供方**（defineCompressionAlgorithm / defineMemoryAlgorithm），
 * 除了 deterministic / usesModel 之外还带设置页要用的元数据：
 *   summary    —— 一句话介绍（用户先看这句）
 *   bestFor    —— 擅长处理的内容（短标签数组）
 *   pairedWith —— 若与另一类的某个算法**成套匹配**，写对方的 id（设置页据此显示"推荐搭配"）；
 *                 普通算法不写这个字段，设置页就不会给它挂推荐。
 *
 * 内置八个：压缩 = FFE（与 LCR 成套）/ UCF / GFC（目标+失败+约束，与 ECR 成套）/ GRD（目标+最近决定）；
 *          记忆 = LCR（与 FFE 成套）/ RPR / GAR（图锚定）/ ECR（多证据共识，与 GFC 成套）。
 */
import { defineCompressionAlgorithm, defineMemoryAlgorithm, defineExtractionAlgorithm } from "@morning-start/dsh-context-forge-sdk/contract/provider.mjs";
import { createRegistry } from "@morning-start/dsh-context-forge-sdk/contract/registry.mjs";
import { defaultSelection } from "@morning-start/dsh-context-forge-sdk/contract/selection.mjs";
import * as compressionFailureFirst from "./compression-failure-first.mjs";
import * as compressionUserFirst from "./compression-user-constraint-first.mjs";
import * as compressionGoalFailure from "./compression-goal-failure-constraint.mjs";
import * as compressionGoalDecisions from "./compression-goal-recent-decisions.mjs";
import * as memoryLexical from "./memory-lexical.mjs";
import * as memoryRuleRecency from "./memory-rule-recency.mjs";
import * as memoryGraphAnchored from "./memory-graph-anchored.mjs";
import * as memoryEvidenceConsensus from "./memory-evidence-consensus.mjs";
import * as extractionConstraint from "./extraction-constraint.mjs";

/** @type {readonly any[]} */
export const BUILTIN = Object.freeze({
  compression: Object.freeze([
    defineCompressionAlgorithm({
      id: "failure-first-extractive",
      version: compressionFailureFirst.version,
      title: "失败优先抽取（FFE）",
      summary: "从失败记录中挑出错误行，并带上最近一条用户指令；每条都逐字来自事件原文，不调用模型、不做摘要。",
      description: "适合长任务里失败、报错多且需要逐字出处的时候。会优先保留失败线索，能与「词面召回（LCR）」成套使用：这边记住失败原文，那边下次按关键词找回来。",
      bestFor: ["失败/报错多的长任务", "需要逐字出处", "有失败记录的长会话"],
      pairedWith: "lexical-claim-recall",
      deterministic: true,
      usesModel: false,
      lossless: false,
      guarantees: ["failure", "user"],
      settings: compressionFailureFirst.SETTINGS,
      run: compressionFailureFirst.compressSession,
    }),
    defineCompressionAlgorithm({
      id: "user-constraint-first",
      version: compressionUserFirst.version,
      title: "用户约束优先（UCF）",
      summary: "只保留真人说过的话（最新的优先装入预算），不挑错误行；按原文前缀逐字保留。",
      description: "适合需求、约束、偏好写得多的会话：它保证最初的要求和后续补充都还在，但不会压缩工具输出与报错。",
      bestFor: ["需求/约束/偏好多", "只靠用户消息也能用", "保留用户原话"],
      deterministic: true,
      usesModel: false,
      lossless: false,
      guarantees: ["user"],
      settings: compressionUserFirst.SETTINGS,
      run: compressionUserFirst.compressUserConstraintFirst,
    }),
    defineCompressionAlgorithm({
      id: "goal-failure-constraint",
      version: compressionGoalFailure.version,
      title: "目标+失败+约束（GFC）",
      summary: "先保最初目标，再保错误行，再保最近用户补充；三类都按逐字抽取装入同一份预算。",
      description: "适合长任务：代理容易忘记最早目标，也容易忽略后来补充的约束。GFC 把 initial-goal、失败原文和最近用户消息放在一起，不调用模型；每一项仍是事件原文的逐字前缀。",
      bestFor: ["长任务目标容易丢", "失败多且约束多", "需要逐字出处"],
      pairedWith: "multi-evidence-recall",
      deterministic: true,
      usesModel: false,
      lossless: false,
      guarantees: ["failure", "user"],
      settings: compressionGoalFailure.SETTINGS,
      run: compressionGoalFailure.compressGoalFailureConstraint,
      createSession: compressionGoalFailure.createGoalFailureSession,
    }),
    defineCompressionAlgorithm({
      id: "goal-and-recent-decisions",
      version: compressionGoalDecisions.version,
      title: "目标+最近决定（GRD）",
      summary: "保最早一条真人目标，再保最近几条助手消息的原文前缀；适合恢复现场，不保留失败行。",
      description: "适合需要快速接上上次结论的会话：只保留最初目标和最近 assistant/message（role=decision），不会被失败输出刷满；没有失败行保留，失败优先请选 FFE/GFC。",
      bestFor: ["接上上次结论", "只关心目标与最近助手输出", "不想被失败输出刷屏"],
      deterministic: true,
      usesModel: false,
      lossless: false,
      guarantees: ["user"],
      settings: compressionGoalDecisions.SETTINGS,
      run: compressionGoalDecisions.compressGoalRecentDecisions,
      createSession: compressionGoalDecisions.createGoalRecentDecisionsSession,
    }),
  ]),
  memory: Object.freeze([
    defineMemoryAlgorithm({
      id: "lexical-claim-recall",
      version: memoryLexical.version,
      title: "词面召回（LCR）",
      summary: "按关键词找回记忆：ASCII 词 + 中文 2-gram，IDF 加权，失败教训（antipattern）优先；每条都带 (episode, seq) 出处。",
      description: "适合按关键词找「之前踩过的坑」。作用域严格相等、不跨工作区；被推翻/过期的记忆不召回。与「失败优先抽取（FFE）」成套：FFE 记下失败原文，LCR 下次把它找回来。",
      bestFor: ["按关键词找失败教训", "同一工作区内的召回", "要求带出处"],
      pairedWith: "failure-first-extractive",
      deterministic: true,
      usesModel: false,
      settings: memoryLexical.SETTINGS,
      run: memoryLexical.recall,
    }),
    defineMemoryAlgorithm({
      id: "rule-recency-recall",
      version: memoryRuleRecency.version,
      title: "规则与偏好·近因召回（RPR）",
      summary: "只找回规则、偏好和事实（不召回失败教训），按词面命中 × 类型权重 × 时间衰减排序，新近的决定更靠前。",
      description: "适合找回「定过的规矩」「用户的偏好」「近期确认的事实」。不召回 antipattern（那是词面召回 LCR 的活）；词面不重叠时同样召不回。",
      bestFor: ["硬规则与用户偏好", "新近做过的决定", "不想被失败教训刷屏"],
      deterministic: true,
      usesModel: false,
      settings: memoryRuleRecency.SETTINGS,
      run: memoryRuleRecency.recallRuleRecency,
    }),
    defineMemoryAlgorithm({
      id: "lexical-graph-recall",
      version: memoryGraphAnchored.version,
      title: "图锚定词面召回（LGR）",
      summary: "词面命中之外，优先当前图里仍挂着的出处（support 的 edgeId/nodeId）；没有图时退化为词面召回。",
      description: "适合图还在、想让「仍挂在当前图上的证据」优先被找回来的会话。用 edgeId/nodeId 做锚定加权；不跨 work scope、不召回失效状态。",
      bestFor: ["按关键词找当前图上的证据", "失败/节点仍存在时优先召回", "要求带出处"],
      deterministic: true,
      usesModel: false,
      settings: memoryGraphAnchored.SETTINGS,
      run: memoryGraphAnchored.recallGraphAnchored,
      createSession: memoryGraphAnchored.createGraphAnchoredSession,
    }),
    defineMemoryAlgorithm({
      id: "multi-evidence-recall",
      version: memoryEvidenceConsensus.version,
      title: "多证据共识召回（MER）",
      summary: "词面命中后，额外按 support 条数和 semantic 状态加权；多条出处 / 已被提升为 semantic 的记忆更靠前。",
      description: "适合记忆库里同一条结论有多条出处、或经过多轮确认的情况。仍要求词面命中；不召回失效状态，不跨 work scope。",
      bestFor: ["多出处/高可信记忆", "被多轮确认过的 semantic 决定", "按关键词找结论"],
      pairedWith: "goal-failure-constraint",
      deterministic: true,
      usesModel: false,
      settings: memoryEvidenceConsensus.SETTINGS,
      run: memoryEvidenceConsensus.recallEvidenceConsensus,
    }),
  ]),
  // v1.7-b：第三类 kind —— 记忆写侧（会话事件 → claims[]）。
  extraction: Object.freeze([
    defineExtractionAlgorithm({
      id: "user-constraint-extractive",
      version: extractionConstraint.version,
      title: "用户约束抽取（UCE）",
      summary: "从真人 user 消息里挑出带约束词的句子（必须/不要/禁止/永远…），逐字变成待写入的 claim；不调模型、不凑数。",
      description: "写侧（提取）算法的第一个内置实现：只认 source.kind==='user' 的 user/message，按句切分、硬约束→rule、软约束→preference，quote 是原文逐字；没有约束词就不产 claim（不凑数）。",
      bestFor: ["把用户说过的约束变成记忆", "只靠用户消息也能用", "写入前要逐字出处"],
      deterministic: true,
      usesModel: false,
      settings: extractionConstraint.SETTINGS,
      run: extractionConstraint.extractUserConstraints,
    }),
  ]),
});

/** 内置算法的注册表：宿主可直接用它；要加自己的实现就再 createRegistry(...) 把内置的 seed 进去。 */
export const REGISTRY = createRegistry(BUILTIN);

/** 默认选择：每类按 id 排序的第一个（今天：FFE + LCR，两者成套）。 */
export const DEFAULT_SELECTION = Object.freeze(defaultSelection(REGISTRY));

export const DEFAULT_COMPRESSION = REGISTRY.select("compression", DEFAULT_SELECTION.compression);
export const DEFAULT_MEMORY = REGISTRY.select("memory", DEFAULT_SELECTION.memory);

export { compressSession, pickQuoteLine } from "./compression-failure-first.mjs";
export { recall, tokenize } from "./memory-lexical.mjs";
