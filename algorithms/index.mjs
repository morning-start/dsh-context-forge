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
 * 内置十四个：压缩 = FFE（与 LCR 成套）/ UCF / GFC（目标+失败+约束，与 ECR 成套）/ GRD（目标+最近决定）
 *                      / SHS（结构化交接，生成式+确定性锚点，与 HR 成套）/ HS（分层递归摘要）
 *                      / TOC（工具输出压缩）；
 *            记忆 = LCR（与 FFE 成套）/ RPR / GAR（图锚定）/ ECR（多证据共识，与 GFC 成套）
 *                  / HR（混合召回：词面+向量+证据+新近+图+链接+可选重排）；
 *            提取 = UCE（用户约束抽取）/ MEE（模型证据抽取）。
 */
import { defineCompressionAlgorithm, defineMemoryAlgorithm, defineExtractionAlgorithm } from "@morning-start/dsh-context-forge-sdk/contract/provider.mjs";
import { createRegistry } from "@morning-start/dsh-context-forge-sdk/contract/registry.mjs";
import { defaultSelection } from "@morning-start/dsh-context-forge-sdk/contract/selection.mjs";
import * as compressionFailureFirst from "./compression-failure-first.mjs";
import * as compressionUserFirst from "./compression-user-constraint-first.mjs";
import * as compressionGoalFailure from "./compression-goal-failure-constraint.mjs";
import * as compressionGoalDecisions from "./compression-goal-recent-decisions.mjs";
import * as compressionStructuredHandoff from "./compression-structured-handoff.mjs";
import * as compressionHierarchical from "./compression-hierarchical-summary.mjs";
import * as compressionToolOutput from "./compression-tool-output-compact.mjs";
import * as memoryLexical from "./memory-lexical.mjs";
import * as memoryRuleRecency from "./memory-rule-recency.mjs";
import * as memoryGraphAnchored from "./memory-graph-anchored.mjs";
import * as memoryEvidenceConsensus from "./memory-evidence-consensus.mjs";
import * as memoryHybrid from "./memory-hybrid-recall.mjs";
import * as extractionConstraint from "./extraction-constraint.mjs";
import * as extractionModel from "./extraction-model.mjs";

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
    defineCompressionAlgorithm({
      id: "hierarchical-summary",
      version: compressionHierarchical.version,
      title: "分层递归摘要（HS）",
      summary: "在结构化交接摘要之上维护摘要树：每次压缩产出一层摘要，同层 3 条合并成上层摘要，重注入上层摘要；原文仍可用 context_restore 取回。",
      description: "适合超长会话：单次摘要在反复压缩后会越压越薄。HS 用对象会话 state 保存一棵摘要树（level 1 来自每次 compress，同层 3 条由模型或确定性拼接合并成 level+1），reinject 把 level 2+ 的上层摘要补注入；digest 本身与 structured-handoff 相同（逐字锚点 + 可选概括句）。没有模型或模型失败时退化为确定性锚点与截断拼接。",
      bestFor: ["超长会话", "不希望反复压缩丢掉早期阶段", "有模型时想要多层摘要"],
      pairedWith: "semantic-hybrid-recall",
      deterministic: false,
      usesModel: true,
      mode: "generative",
      lossless: false,
      guarantees: ["goal"],
      settings: compressionHierarchical.SETTINGS,
      run: compressionStructuredHandoff.compressStructuredHandoff,
      createSession: compressionHierarchical.createHierarchicalSummarySession,
    }),
    defineCompressionAlgorithm({
      id: "structured-handoff",
      version: compressionStructuredHandoff.version,
      title: "结构化交接摘要（SHS）",
      summary: "逐字锚点保住目标、约束、失败和最近决定；有模型时再用概括句补充已完成与未决事项，模型不可用时退回纯锚点。",
      description: "适合长任务交接：最怕丢的不是 token 而是最早目标、后来的硬约束和失败尝试。SHS 先以确定性规则逐字抽取这些锚点（goal/user/constraint/failure/decision），再可选地让模型写概括句（quoted:false，仍挂真实 seq）。没有模型或模型失败时，产出的仍是可用的逐字交接摘要。",
      bestFor: ["长任务交接", "目标/约束/失败容易丢", "有模型时想要可读摘要"],
      pairedWith: "semantic-hybrid-recall",
      deterministic: false,
      usesModel: true,
      mode: "generative",
      lossless: false,
      guarantees: ["goal"],
      settings: compressionStructuredHandoff.SETTINGS,
      run: compressionStructuredHandoff.compressStructuredHandoff,
    }),
    defineCompressionAlgorithm({
      id: "tool-output-compact",
      version: compressionToolOutput.version,
      title: "工具输出压缩（TOC）",
      summary: "给长工具输出挑出错误行、退出码、摘要行、头尾，逐字保留关键行，不调模型、不改写。",
      description: "适合构建/测试日志很长、容易被整段塞进上下文的会话。每个超过门槛的 tool/result 按「错误 → 退出码 → 摘要 → 头部 → 尾部」最多保留若干行，每条都是事件原文的逐字子串，能用 (episode, seq) 回查。它不负责用户消息或助手结论，那些交给 FFE/GRD/SHS。",
      bestFor: ["构建/测试日志很长", "工具输出刷屏", "需要逐字出处"],
      deterministic: true,
      usesModel: false,
      mode: "extractive",
      lossless: false,
      settings: compressionToolOutput.SETTINGS,
      run: compressionToolOutput.compressToolOutput,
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
    defineMemoryAlgorithm({
      id: "semantic-hybrid-recall",
      version: memoryHybrid.version,
      title: "混合召回（HR）",
      summary: "融合词面、证据、新近、图锚定、笔记链接；宿主提供 embedding/rerank 端口时再叠加向量相似度与重排。",
      description: "适合想让「换个说法也能找回来」的会话。没有向量端口时退化为确定性的词面+证据+新近+图锚定+链接混合排序；宿主补齐 EmbeddingPort/RerankPort 后无需改算法即可启用向量召回与重排。只召回可见 scope 内 observed/candidate/semantic 的记忆。",
      bestFor: ["想按语义找记忆", "综合多种可信信号", "宿主已提供向量/重排端口"],
      pairedWith: "structured-handoff",
      deterministic: true,
      usesModel: false,
      settings: memoryHybrid.SETTINGS,
      run: memoryHybrid.recallHybrid,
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
    defineExtractionAlgorithm({
      id: "user-model-evidence-extraction",
      version: extractionModel.version,
      title: "模型证据抽取（MEE）",
      summary: "让模型从用户消息、助手结论和工具报错里抽取事实/规则/偏好/踩坑/做法，每条都必须带逐字引文；没有模型就不产出。",
      description: "写侧（提取）算法的生成式版本：调用「记忆」角色的模型，把值得跨会话记住的 claim 写成 JSON；引文 quote 必须逐字来自对应 seq 的事件原文，不合格整条丢弃。可用 op/targetClaimId 提示写侧对账（add/update/delete），importance 参与召回排序。没有模型或输出不是 JSON 时返回空数组，不会编造记忆。",
      bestFor: ["从长会话里抽事实与决定", "需要逐字引文把关", "已配置模型并希望更全的抽取"],
      deterministic: false,
      usesModel: true,
      settings: extractionModel.SETTINGS,
      run: extractionModel.extractWithModel,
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
