# Caption: 契约 v1.6-b —— role 扩六类 + guarantees/retention 重注入契约 + checkRetentionConformance（第十七轮）

- Task: 用户「继续」—— 落地 `docs/design/06-契约v1.6-借鉴清单.md` 的 **P0-②**（借 gokifu 的「重注入契约」：哪些东西该保）。
- Scope:
  - `digestItem.role` 由 `failure|user` 扩成 6 类封闭集 `DIGEST_ROLES`（`names.mjs` + `closed-set.json` 新枚举 `digestRoles`）；
  - 压缩描述符可声明 `guarantees?: string[]`（互异、来自 DIGEST_ROLES）——「**至少保一条**」的下限（存在性下限，不是全量保证）；
  - `digest.retention?: { required: role[], counts: {role:n} }`：required 每类必须 counts≥1；counts 必须与 items 实际计数**完全一致**（新码 `digest/retention`）；
  - `checkRetentionConformance(provider, sample, expectations?)`（`conformance.mjs`）：样本存在（expectations[role]>0）且 provider 声明了该 guarantee 但 items 里没有该 role → `conformance/retention-missing`；
  - 内置声明：FFE `guarantees:["failure","user"]`，UCF `["user"]`；catalog 每个压缩算法条目带 `guarantees:[]`，设置页卡片显示「保证保留：…」。
- Gate: `npm test && npm run gate`；Flow: changing code；Approved: 「继续」。

## 改了什么

| 文件 | 改动 |
|---|---|
| `contract/names.mjs` | + `DIGEST_ROLES`（goal/constraint/failure/unverified/decision/user）；新码 `digest/retention`、`conformance/retention-missing`（62 → 64）；`closedSet().enums` + `digestRoles`（枚举 9 → 10 组）；版本仍 1.6。 |
| `contract/closed-set.json` | `npm run names:write` 重生成。 |
| `contract/validate.mjs` | `validateDigest`：role 用 `DIGEST_ROLES`；新增 `retention` 校验（required 互异合法 role；counts 键合法/非负整数；counts 逐 role 与 items 实际计数相等；required 的 role counts≥1）。 |
| `contract/provider.mjs` | `validateAlgorithmDescriptor`：压缩 kind 的 `guarantees`（数组、互异、都是 DIGEST_ROLES）→ 否则 `provider/invalid` path `guarantees`。 |
| `contract/catalog.mjs` | 压缩算法条目 + `guarantees`（缺省 → `[]`）；记忆算法无此字段。 |
| `contract/conformance.mjs` | 新导出 `checkRetentionConformance(provider, sample, expectations=null)` → `{ok, errors, guaranteed, missing}`；省略 expectations 时每个 guarantee 当作存在。 |
| `algorithms/index.mjs` | FFE `guarantees:["failure","user"]`；UCF `guarantees:["user"]`。 |
| `client.js` | `ROLE_LABELS`（goal→目标 / constraint→约束 / failure→失败教训 / unverified→未验证 / decision→已定结论 / user→用户原话）；压缩算法卡在「擅长」下面多一行 `保证保留：失败教训 · 用户原话`；CSS `.cmc-guarantees`。 |
| `test/*` | +4 条（132 → 136）：validateDigest 六类 role + retention 正反例（algorithms.test）；provider guarantees 校验 + checkRetentionConformance 正/反/期望 0/省略 expectations/throw（contract.test 2 条）；catalog guarantees（catalog.test）；client-smoke 仍过（未改断言）。 |
| 文档 | `docs/contract.md`（10 枚举 / 64 码；§3 端口加 guarantees；§5 加 covers 第 5 条 + checkRetentionConformance；§6 guarantees 说明）、`README.md`、`docs/design/05`、`docs/design/06` 进度。 |

## Evidence

```
npm test      tests 136 · pass 136 · fail 0   （132 → 136：+4）
npm run gate  PASS · unsettled=9 (max 9) · todo=3 · 50 可达 · closed-set 无漂移
npm run contract → contract v1.6 · enums 10 组（含 digestRoles×6）· errorCodes 64
```

## 语义要点

- `guarantees` = **至少保一条**的下限：`role` 在样本里存在（expectations>0）时，digest.items 里必须有 ≥1 条该 role 的项；不承诺"全量"。
- `retention.counts` 是**对账账**：必须与 items 里各 role 的实际条数逐项相等（不是自说自话）。
- 只给词表与下限，不硬造语义：内置 FFE/UCF 只声明它们真产出的 role（`user` / `failure`），不会把 user 消息冒充成 constraint/goal。
- `retention` 是 digest 的可选字段：内置算法暂时不发（没有外部"必须保"的输入时，required 没有独立的真值来源）；由调用方/评测用 `checkRetentionConformance` 的 expectations 去校验。
- 未再实机跑（纯离线 + 单测）；**未做**：P0-③ `mode:"generative"`、P1-④ ledger（v1.7）、P2-⑥⑦。
