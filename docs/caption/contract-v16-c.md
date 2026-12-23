# Caption: 契约 v1.6-c —— 生成式压缩的位置：mode extractive|generative + digestItem.quoted + 双轨 async conformance（第十八轮）

- Task: 用户「继续」—— 落地 `docs/design/06-契约v1.6-借鉴清单.md` 的 **P0-③**（让用模型的摘要器也能进压缩端口；之前 usesModel 与"同步两次+逐字"互斥把它们全挡在门外）。
- Approved: 「继续」；Gate: `npm test && npm run gate`；Flow: changing code。

## 改了什么

| 文件 | 改动 |
|---|---|
| `contract/names.mjs` | + `DIGEST_MODES = ["extractive","generative"]`；新码 `digest/mode`、`conformance/async-unsupported`、`conformance/mode-mismatch`（64 → 67）；`closedSet().enums` + `digestModes`（枚举 10 → 11 组）；版本仍 1.6。 |
| `contract/closed-set.json` | `npm run names:write` 重生成。 |
| `contract/provider.mjs` | 压缩描述符可选 `mode`：必须是 `extractive|generative`，否则 `provider/invalid` path `mode`。缺省 = extractive。 |
| `contract/validate.mjs` | `validateDigest`：`digest.mode` 可选、必须是 DIGEST_MODES（→ `digest/mode`）；`item.quoted` 可选布尔（非布尔 → `digest/item`；`quoted:false` 只允许出现在 `mode:"generative"` 的 digest 上 → 否则 `digest/item`）；`verifyDigest` 按 mode 分轨：extractive 全项逐字；generative 只查 `quoted:true` 的项逐字，其余概括句只要求 `seq` 是存在的事件 seq。 |
| `contract/conformance.mjs` | `checkCompressionConformance` → **async**，按 `provider.mode` 双轨：extractive 必须同步（返回 Promise → `conformance/async-unsupported`）+ 连跑两次 JSON 相同；generative 可 async、不要求确定性（只跑一次）；两轨都：`digest.mode` 必须与 provider.mode 一致（否则 `conformance/mode-mismatch`）、`validateDigest`、`verifyDigest`（分轨）、covers 范围检查。`checkRetentionConformance` → async（await provider.run）。`checkMemoryConformance` 仍同步。 |
| `plugin/auto-hook.mjs` | `algorithm.run(...)` → `await algorithm.run(...)`（generative 的 Promise 也能被等；extractive 同步返回无害）；verifyDigest 自动按 digest.mode 分轨；头注释。 |
| `contract/catalog.mjs` | 压缩算法条目 + `mode`（缺省 extractive）；记忆无。 |
| `client.js` | 徽标追加 `· 抽取式 / · 生成式`（由 catalog 的 `mode`）。 |
| `algorithms/index.mjs` | 未改（内置仍是 extractive 缺省；catalog 给 `mode:"extractive"`）。 |
| 测试 | 现有 conformance 调用点改 `await`（contract.test / catalog.test 的 async 测试）；**新增 5 条**（136 → 141）：validateDigest mode/quoted + verifyDigest 分轨（algorithms）；provider `mode` 校验；generative 双轨 conformance（async 提取式 → async-unsupported；async generative 非确定也过；quoted:true 改字 → digest/quote；缺 digest.mode → mode-mismatch；extractive 却写 generative → mode-mismatch）；auto-hook await async generative 并落盘；catalog mode。 |
| 文档 | `docs/contract.md`（11 枚举 / 67 码；§3 端口加 mode；§2 digest 行加 mode/quoted；§5 改 async 双轨；§7 版本行；§9 await 示例）、`README.md`、`docs/design/05`、`docs/design/06` 进度。 |

## Evidence

```
npm test      tests 141 · pass 141 · fail 0   （136 → 141：+5）
npm run gate  PASS · unsettled=9 (max 9) · todo=3 · 50 可达 · closed-set 无漂移
npm run contract → contract v1.6 · enums 11 组 · errorCodes 67
```

## 语义要点

- 缺省 `mode: "extractive"` → **旧提供方行为不变**（仍同步、确定性、全项逐字）。
- generative 的 digest 必须写 `mode:"generative"`（否则 conformance/mode-mismatch；否则 verifyDigest 按 extractive 查逐字会失败）。
- generative 的概括句：`quoted` 不写或 `false` → 不查逐字（`seq` 必须存在）；标 `quoted:true` → 必须逐字。
- extractive 里写 `quoted:false` 是错的（`digest/item`）——提取式的根本承诺不能被开关掉。
- `usesModel:true` 仍受 `modelAlgorithmsAllowed` 门控（自动通道默认不进）——这轮没改 auto policy。
- 生成式的"不许编造"没有机检（只能靠 quoted:true 逐字 + seq 存在）；文档已说明这是下限不是全部。
- 未再实机跑；未做：P1-④ ledger 第三类端口（v1.7）、P2-⑥ 职责边界/⑦ memory.extract。
