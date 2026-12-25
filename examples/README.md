# examples · 第三方算法插件示例（`acme-context-algos`）

> 只依赖 `@morning-start/dsh-context-forge-sdk`；不是内置算法、不发布。用来给第三方作者一个**最小可跑模板**。

`acme-context-algos/index.mjs` 里三个确定性算法（不调模型）：

| kind | id | 做什么 |
|---|---|---|
| compression | `acme-first-verbatim` | 取中段里最新一条真人 user 的消息原文前缀（逐字，≤200 字）作 digest |
| memory | `acme-lexical-recall` | 按 query token 命中数给可见 claims 打分，遵守 scope / state / 预算 / limit |
| extraction | `acme-constraint-extractive` | 把真人 user 消息里含「必须/不要/禁止/never/must」的句子变成 `rule` claim |

```js
import { defineAlgorithmPlugin } from "@morning-start/dsh-context-forge-sdk";
// 把自己的 run 按契约包一层（compression / memory / extraction 的 input/output 见 docs/contract.md）
export const { name, apply, providers } = defineAlgorithmPlugin({
  name: "acme-context-algos",
  compression: [/* … */],
  memory: [/* … */],
  extraction: [/* … */],
});
```

- 装进宿主（用户装了 `@morning-start/dsh-context-forge`）：`apply(ctx)` 经 `contextForge` 服务把算法注册进宿主同一个 registry → 设置页三区块出现条目、选中后自动压缩 / 自动召回 / 自动提取都会走它。
- 没装宿主：`apply` 静默（`providers` 仍可被 conformance CLI 读）。
- `providers` 是 v1.9 新增的导出字段（给 CLI 用；DSH 只读 `name` / `apply`）。

## 验收

```bash
npm run conformance -- ./examples/acme-context-algos/index.mjs
# 或：node scripts/conformance.mjs <你的模块> [--json]
```

## 对象形态示例（未来算法需要跨步状态 / 生命周期 / 注入时看这个）

`object-session-algos/index.mjs` 只依赖 SDK，演示 `createSession(context)` 对象会话形态：

| kind | id | 做什么 |
|---|---|---|
| compression | `acme-object-compression` | 会话对象里记观察步数，`compress` 取最新真人原话前缀；演示 observe / shouldCompress / reinject / turnEnd / idle / archive / dispose |
| memory | `acme-object-recall` | 会话对象里做词面召回；演示 observe / recall / inject / refresh / consolidate / dispose |

```bash
node scripts/conformance.mjs ./examples/object-session-algos/index.mjs
# → PASS（2/2）
```

简单形态（`run`）看 `acme-context-algos`，对象形态（`createSession`）看 `object-session-algos`；两者都由同一套 conformance 验收。

## 另一条路：不接宿主，直接用 SDK 的基础流程

`standalone-kit/run.mjs` 演示目标 B：只 import SDK 的 `contract/`、`flows`、`testing`，
注入 registry 与端口（clock/state/store），在普通 Node 里跑完自动压缩判定 → 召回 → 提取写库，
不装 DSH、不装宿主、不读环境变量：

```bash
node examples/standalone-kit/run.mjs
# → { "ok": true, "dshLoaded": false, "steps": [ ... ] }
```

分层与端口说明见 [docs/SDK.md](../docs/SDK.md)。

CLI 对三类分别跑 `checkCompressionConformance` / `checkMemoryConformance`（async，支持 `deterministic:false`）/ `checkExtractionConformance`，
用内置合成样本（一条真人约束消息 + 一条 assistant + 一条 tool/result；3 条 claim，含一个跨 scope 与一个已失效的）。
它只证明「合契约」，不评价算法质量。

## 真实插件接入的边界

- 第三方 `run` 在宿主进程内执行（与内置算法同权限），无沙箱。
- 没有 per-provider 配置/凭据管理：需要配置时由第三方插件自己读环境/自己的配置，再闭包进 `run`。
- `usesModel: true` 的压缩算法：默认不进自动通道（`autoPolicy.modelAlgorithmsAllowed` 须显式开）；手动 `context_compress_now` 总是允许。
  单次上限看 `autoPolicy.timeoutMs`（默认 80ms 只适合确定性算法；调模型请调大，例如 15000）。
- 记忆召回器可以是 async / `deterministic:false`（v1.9 起 conformance 支持）；压缩器 `mode:"generative"` 同理。
