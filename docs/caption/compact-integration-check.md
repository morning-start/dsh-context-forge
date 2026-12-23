# Caption: dsh-gokifu-compact 能不能接进契约（第十四轮，只评估）

- Task: 「看一下 dsh-gokifu-compact 能被接入吗？如果不能，是因为什么」
- 结论: **不能直接当压缩/记忆算法接**。它是**同层的另一个压缩后端**（继承 `BasicCompactionEngine` 的 cordis Service，自己挂 `agent/pre-step`、走原生 `compactRegion`），
  不是 `run({events, graph, episode, budgetTokens}) → digest` 的纯函数；产出是 summary 文本（默认 hybrid 要调模型），不是 digest；
  规则兜底是私有函数产出的 markdown 字符串（含派生标签/截断），过不了 `verifyDigest` 的逐字子串。**它的棋谱数据能接**：我们的 FFE 已读 `chess-context/sessions/<sid>/graph.json`。

## 证据（E:/Workplace/providers-aaaa/dsh-GOkifu-compact，v1.21.1，提交 cee9e4d）

| 观察 | 出处 |
|---|---|
| exports 只有 `.`(src/ui.mjs) / `./engine` / `./client` / `./graph`(kifu-model) / `./persist` —— 没有 `run`／`digest` 形状的导出 | `package.json` `exports`（L15-25） |
| `export default class ChessCompactionEngine extends BasicCompactionEngine`（cordis Service） | `src/engine.mjs:401` |
| 自己 `ctx.on("agent/pre-step", async (payload, next) => …)` | `src/engine.mjs:1494` |
| 走原生压缩：`async compactRegion(start, end, agent, signal)` → `super.compactRegion(...)` → 原生 `compaction/summary` + checkpoint | `src/engine.mjs:1888-1901`、`1600` 注释 |
| `async summarize(input, agent, signal)`：默认 `summaryMode: "hybrid"`（规则事实+模型润色），调 `this.ctx.llm.stream`；返回 `{summary:[{type:"text", text}], rawOutput, llmStreamCall, provider, model}` | `src/engine.mjs:1590`、`1684`；`src/rooms/config-schema.mjs:88` |
| 规则兜底 `function ruleSummary(g, range)` —— **私有**（不在 export 列表），返回一段 markdown（`## 目标`、`…[truncated n chars]`、`(evidence seq 12-15)`、`→` 拼出的行） | `src/engine.mjs:3992+` |
| 自带阈值：`thresholdRatio 0.35`、`growthFloorTokens 40000`、`minFoldTokens 8000`、`summaryMode hybrid` | `src/rooms/config-schema.mjs:46-53,88,90-96` |
| 独立 import 失败：`Cannot find package '@deepseek-ai/schemastery'`；依赖 `@deepseek-ai/dsh-compaction-basic`、`@deepseek-ai/dsh-compaction`、`@deepseek-ai/dsh-llm` | `src/engine.mjs:16-45`；实测 `node -e import('./src/engine.mjs')` |

## 为什么不合我们的压缩端口

我们的 `compression` provider：`run({events, graph, episode, budgetTokens}) → digest`
（`algorithm, version, episode, budgetTokens, tokensEstimate, items[{seq, role:"failure"|"user", text, reason}], dropped{failures,users,count}`），
`checkCompressionConformance` 同步调两次要求 JSON 相同、过 `validateDigest`、`verifyDigest`（每项 `text` 是 seq 原文逐字子串）。

gokifu 对不上：**没有该函数**；summary 是文本不是 items（没有逐项 seq/role）；规则摘要混了派生标签与截断 → `digest/quote` 必红；
hybrid/llm 要模型、异步、非确定 → `conformance/nondeterministic`；还带 graph 持久化副作用（写 chess-context 三层树）。

记忆端口也不合：它的 `rooms/query-recall.mjs`（`collectQueryRecall` 等）是对**棋谱图**的机械证据召回，
不是 claim 信封召回；无 `claimId` + `cite{episode,seq,quote}`，且不在 package exports 里。

**角色冲突**：它本身就是一个压缩后端，`agent/pre-step` 阈值同为 0.35。若把它当"算法"再挂进我们的 autoPolicy → 同一水位两边各压一次；
我们的 `yieldWatermark 0.80` 只给原生 compaction 让路，管不到它 0.35 的钩子（这一条之前就标为未实测的冲突）。

## 能接的部分 / 出路

1. **数据面已接**：FFE 的 `readGraph(home, sid)` 读 `<DSH_HOME>/chess-context/sessions/<safe(sid)>/graph.json`（与 `kifu-persist.mjs:68-79` 的 `sessionPaths()` 一致），
   用 failure 边 / evidence 产 digest 的 failure 项。沙盒当时没装 compact、没 graph → 走了 user fallback。
2. 想把它变成可注册算法：另写抽取向 provider（用它的图 `./graph` kifu-model 的 `failureEdges/fromJSON` 等）产合规 digest —— 本质是 FFE 换皮，不是接它的压缩引擎。
3. 想接它的压缩引擎：得给契约加第三种端口（如 `compaction-backend`：async、可用模型、输出 summary/原生 checkpoint），并改 validate/conformance/catalog/auto-hook 的自动路径 —— 是新设计，不是现有端口能容纳的。

（本轮只评估，无代码改动。）
