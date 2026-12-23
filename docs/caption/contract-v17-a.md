# Caption: 契约 v1.7-a —— 记忆写侧：第三类 provider kind `extraction`（事件 → claims[]）+ checkExtractionConformance（第十九轮）

- Task: 用户「继续，准备写侧支持」。落地 06 清单 P2-⑦ 的**写侧**部分：现在 memory 只有读（claims → recall），补上「记什么」的端口（`extraction`，即 06 里说的 `memory.extract`）。
- Approved: 「继续，准备写侧支持」；Gate: `npm test && npm run gate`；Flow: changing code。

## 改了什么

| 文件 | 改动 |
|---|---|
| `contract/names.mjs` | `CONTRACT_VERSION 1.6 → 1.7`；6 个新错误码 `extract/claims`、`extract/quote`、`extract/source`、`extract/scope-leak`、`extract/duplicate-id`、`extract/limit`（67 → 73）；枚举仍 11 组，形状仍 14 种（写侧输出复用既有 `claim` 形状）。 |
| `contract/closed-set.json` | `npm run names:write` 重生成。 |
| `contract/provider.mjs` | `PROVIDER_KINDS = ["compression","memory","extraction"]`；新 `defineExtractionAlgorithm(def)`（描述符校验同基础：id/version/title/description/summary/bestFor/pairedWith/run/deterministic/usesModel）。头注释三种端口。 |
| `contract/registry.mjs` | DEFINE 加 `extraction`；tables 由 `PROVIDER_KINDS` 生成（不再写死 compression/memory 两张表）；seed 支持 `extraction: []`；`ids/list/get/select` 对第三类照常工作；**selection（{compression,memory}）、defaultSelection、catalog 两段不变**（写侧暂不进设置页）。 |
| `contract/conformance.mjs` | 新导出 **async** `checkExtractionConformance(provider, sample)`：deterministic!==false 跑两次 JSON 一致（否则 conformance/nondeterministic）/ false 只跑一次；输出必须是数组（extract/claims）；每条 claim 过 `validateClaim`（claim/* 原样带出）；同批 id 不重复（extract/duplicate-id）；scopeKey 严格相等（extract/scope-leak）；每条 support.episode===sample.episode、seq 在 sample.events（extract/source）、quote 是 seq 事件原文 normalize 后的逐字子串（extract/quote）；sample.limit 给了则 claims.length ≤ limit（extract/limit）；抛错 conformance/throw。 |
| `test/contract.test.mjs` | +3 条（141 → 144）：好提供方（同步/async）过检；负例全套（quote/source/episode/scope-leak/duplicate-id/limit/非数组/claim.kind 坏/非确定/throw；deterministic:false 不查两次）；defineExtractionAlgorithm + registry 第三类 kind（重复/坏 id）。 |
| 文档 | `docs/contract.md` → v1.7（73 码；§3 三种端口 + 写侧形状与逐字规则；§5 checkExtractionConformance 五条；§7 版本行）；`README.md`（v1.7 / 73 码 / extraction）；`docs/design/06` 标 v1.7-a 已落地、ledger 待做。 |

## Evidence

```
npm test      tests 144 · pass 144 · fail 0   （141 → 144：+3）
npm run gate  PASS · unsettled=9 (max 9) · todo=3 · 50 可达 · closed-set 无漂移
npm run contract → contract v1.7 · enums 11 组 · errorCodes 73
```

## 语义要点 / 边界

- 写侧输出 = **claim 数组**（既有 claim 形状：id/kind/scopeKey/support[{episode,seq,quote}]，可选 text/state/…）；不发明新形状，`validateClaim` 直接用。
- 「无源不入」的机检：每条 support.quote 必须是该 seq 事件原文（去 ANSI+空白折叠后）的**逐字子串**，episode/seq 要在本批 sample 里 → extract/quote / extract/source。
- 写侧的 scope 闸：claim.scopeKey 必须 === sample.scopeKey（写错域比召回串域更糟）。
- 与读侧对账对称：读侧 `hit.cite` 必须对得上 claim.support；写侧 `support` 必须对得上事件原文。
- `deterministic:false` 的提取器（可用模型）不要求两次一致；`deterministic!==false` 的必须一致。`usesModel` 只是声明，写侧**没有**自动通道门控（写侧还没接任何自动调用）。
- **还没做**：内置 extraction 算法（没接 longmemory 的 extract/promoteClaim）、写侧的 selection/目录/设置页（catalog 仍两段：压缩/记忆）、`ledger` 第三类端口（06 的 P1-④ 是另一个东西，别混）——ledger 是压缩产物可见性，extraction 是记忆写侧。
- 未实机跑（纯离线 + 单测）。
