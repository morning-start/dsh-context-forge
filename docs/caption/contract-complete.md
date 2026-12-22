# Caption: 完成契约 v1.3 —— 端口 / 注册表 / 选择 / 一致性（第七轮）

- Task: 按用户定的三步走，**先把契约做完**：把"算法可插拔、用户可选"的那一层从口头约定变成可执行契约 ——
  `provider`（算法描述符与端口）、`registry`（注册表）、`selection`（用户选择与默认）、`conformance`（一致性验收），
  并把上一轮的两个内置算法按新端口重新定义、注册进去；写契约总纲 `docs/contract.md` 与 `npm run contract` 目录。
- Criteria:
  - C1 `contract/provider.mjs`：`defineCompressionAlgorithm` / `defineMemoryAlgorithm` 校验描述符并冻结；
    坏描述符抛 `ContractError(code=provider/invalid, path=字段)`；`deterministic/usesModel` 必填。
  - C2 `contract/registry.mjs`：`createRegistry(seed)`、`register/list/get/ids/select`；重复注册 `provider/duplicate`、
    未知 kind `provider/unknown-kind`、未知 id `selection/unknown`；宿主之间互不污染、list 按 id 排序。
  - C3 `contract/selection.mjs` + `validate("selection", …)`：`{compression, memory}` 形状校验 → `resolveSelection` 解析出描述符；
    `defaultSelection` = 每类按 id 排序第一个；加实现不改默认。
  - C4 `contract/conformance.mjs`：两个 check 函数；内置提供方通过；5 种坏提供方（不确定/抛错/篡改引文/跨域泄漏/幽灵 claim）各被点名。
  - C5 内置 FFE/LCR 按新端口定义并注册进 `REGISTRY` / `DEFAULT_SELECTION`；`npm test` 全绿、`npm run gate` PASS、
    `npm run contract` 输出 v1.3、`algo:compress` / `algo:recall` 仍 exit 0。
  - C6 `docs/contract.md` 写完；README 写明三步走进度；台账闭合。
- Gate: `npm test && npm run gate && npm run contract && npm run algo:compress -- --session 02cd0466`
- Flow: changing code
- Approved: 「先完成这个项目的契约，然后补上默认的压缩和记忆能力，然后再去补充多个这样的压缩和记忆能力，让用户可以自行选择。」

## 方案

**这一轮是第①步（完成契约）**，顺带把上一轮已落地的第②步（默认 FFE + LCR）接到新契约上并回归验证；
第③步（多个算法可选）这一轮只交付**机制**（注册表 + 选择 + 一致性验收），不硬凑第二个算法。

**做什么**

| 文件 | 内容 |
|---|---|
| `contract/provider.mjs` | `ContractError`；`defineCompressionAlgorithm/defineMemoryAlgorithm`；`validateAlgorithmDescriptor`；描述符字段 `id,version,title,description?,deterministic,usesModel,lossless?,run`；`Object.freeze` |
| `contract/registry.mjs` | `createRegistry(seed)`；按 kind 分表；`register` 先 define 校验再查重；`select` 未命中抛 `selection/unknown` 并列出已知 id |
| `contract/selection.mjs` | `resolveSelection(selection, registry)`、`defaultSelection(registry)` |
| `contract/validate.mjs` | + `validateSelection`、switch `case "selection"` |
| `contract/conformance.mjs` | `checkCompressionConformance`、`checkMemoryConformance`（确定性两次一致 + 形状 + 逐字/出处/作用域） |
| `contract/names.mjs` | `CONTRACT_VERSION 1 → 1.3`；`REQUIRED.selection`；新码 10 个（provider×3、selection×3、conformance×4） |
| `algorithms/index.mjs` | 用 define* 定义两个内置并注册进 `REGISTRY`；导出 `DEFAULT_SELECTION / DEFAULT_COMPRESSION / DEFAULT_MEMORY` |
| `scripts/contract-report.mjs` + `npm run contract` | 打印契约目录（版本、形状、枚举、码数、算法、默认选择） |
| `docs/contract.md` | 契约总纲：形状、端口、注册与选择、一致性、版本政策、加算法的三步 |
| `test/contract.test.mjs` | 7 条用例（见条目） |

**不做什么**：不自造第二个压缩/记忆算法凑数；不做配置持久化（选哪个 id 存到哪）与 DSH 外壳；不改上一轮的 FFE/LCR 行为。

## Plan

- [x] 1. `provider.mjs`：描述符与 define* 校验 | check: `node --test test/contract.test.mjs` 的 define 条 | deps: 0
- [x] 2. `registry.mjs` + `selection.mjs` + `validateSelection` | check: registry/selection 两条用例 | deps: 1
- [x] 3. `conformance.mjs`：两个一致性检查 | check: 一致性正反两条用例 | deps: 2
- [x] 4. `names.mjs` 加码/加 selection → 重新生成 closed-set；`algorithms/index.mjs` 按端口重写 | check: `npm run names -- --check` | deps: 3
- [x] 5. `scripts/contract-report.mjs` + npm script + `docs/contract.md` + README | check: `npm run contract` 输出 v1.3 | deps: 4
- [x] 6. 全量回归：`npm test`、`npm run gate`、两条 algo 真命令 | check: 条目 6 | deps: 5
- [x] 7. 台账 + 提交 | check: 本文件 Close | deps: 6

## Entries

## 1. provider：算法描述符的契约

- Saw: 上一轮 `algorithms/index.mjs` 的注册项只有 `{id, version, title, why, run}`；没有 `deterministic/usesModel` 的声明，
  也没有任何地方校验"第三方给的描述符是不是合法"。
- Decided: 描述符字段固定为 `id(kebab-case), version(正整数), title, description?, deterministic, usesModel, lossless?(仅压缩), run(fn)`；
  `deterministic`/`usesModel` 必须显式声明（用户选算法先看这两个）；`define*` 返回 `Object.freeze` 的副本；错误统一 `ContractError(code, message, path)`。
- Did: `contract/provider.mjs`（`validateAlgorithmDescriptor` + 两个 define + `ContractError`）。
- Evidence: `test/contract.test.mjs` 的 define 条：7 种坏描述符各自抛 `provider/invalid` 并指出正确字段；未知 kind 是 `provider/unknown-kind`。
- Outcome: done

## 2. registry + selection

- Saw: "用户自选"需要一个地方把 id 解析成实现；并且默认不能被"多注册了一个"悄悄改掉。
- Decided: `createRegistry(seed)` 每个宿主一个（不共享模块级单例）；`register` 先 define 再查重；
  `select` 未命中抛 `selection/unknown` 并列出已知 id；`defaultSelection` = 每类按 id 排序第一个。
  `validate("selection", …)` 只验形状（两个 kebab-case id），"存在与否"交给 registry。
- Did: `contract/registry.mjs`、`contract/selection.mjs`、`contract/validate.mjs` 加 `validateSelection` + switch。
- Evidence: registry 条（排序、重复 `provider/duplicate`、未知 kind、未知 id 报错信息含已知 id、与内置 REGISTRY 不互相污染）；
  selection 条（形状两条错码、解析到同一 run 函数、未知 id → `selection/unknown`、默认等于 `DEFAULT_SELECTION`）。
- Outcome: done

## 3. conformance：宿主验收一个提供方的判据

- Saw: 有形状校验不等于"合契约"：一个提供方可能输出格式对但引文不是原文、或命中了作用域外的 claim、或同一输入两次结果不同。
- Decided: 两个 check 函数，只证明"合不合契约"，不评价"选得好不好"：
  压缩 = 两次一致 + validateDigest + verifyDigest(events)；记忆 = 两次一致 + validateRecall + claimId 存在 + 作用域严格相等 + cite 等于该 claim 某条 support。
- Did: `contract/conformance.mjs`。
- Evidence: 内置两条都 PASS；坏提供方 5 种各自命中：`conformance/nondeterministic`、`conformance/throw`、`digest/quote`、
  `conformance/scope-leak`、`conformance/cite-unknown`。
- Outcome: done

## 4. 封闭集与内置注册

- Saw: 新码共 10 个要进封闭集；`REQUIRED` 要加 `selection`；`CONTRACT_VERSION` 从 1 升到 1.3（三小步都只加不改）。
- Decided: 内置 FFE/LCR 用 define* 重新定义（补 `deterministic:true, usesModel:false, lossless:false`、description），
  注册进 `REGISTRY = createRegistry(BUILTIN)`；导出 `DEFAULT_SELECTION`，`DEFAULT_COMPRESSION/DEFAULT_MEMORY` 改为从注册表 select 得到。
- Did: 改 `contract/names.mjs`、重写 `algorithms/index.mjs`；`npm run names:write`。
- Evidence: `npm run names -- --check` → `closed-set: ok`；`npm run gate` D 段 `30 个可达`（新文件全被接上）。
- Outcome: done

## 5. 契约目录与文档

- Saw: 契约散在模块里，没有一页能回答"现在契约到哪一版、有哪些形状/码/算法、怎么加一个算法"。
- Decided: `scripts/contract-report.mjs` 打印目录（`npm run contract`，`--json` 可机读）；`docs/contract.md` 写总纲。
- Did: `scripts/contract-report.mjs`、`package.json` 加 `contract`、`docs/contract.md`、README 三步走进度表。
- Evidence: `npm run contract` → `contract v1.3`、`shapes (14)`、`errorCodes: 51`、两个内置算法与 `defaultSelection`。
- Outcome: done

## 6. 全量回归

- Evidence: `npm test` → `tests 66 · pass 66 · fail 0`（59 → 66，新增 contract 7 条）；
  `npm run gate` → `PASS · unsettled=9 (max 9) · todo=3`；`npm run contract` → v1.3；
  `npm run algo:compress -- --session 02cd0466` → exit 0（`kept=7/7`）；`algo:recall -- --store $TEMP/lm-store-fixed --query … --scope …` → `hits=4 · PASS`。
- Outcome: done

## Close

**Gate**（2026-12-22 晚，本机）：

```
npm test                                     exit 0 · tests 66 · pass 66 · fail 0
npm run gate                                 exit 0 · PASS · unsettled=9 (max 9) · todo=3 · 30 可达
npm run contract                             v1.3 · shapes 14 · errorCodes 51 · defaultSelection compression=failure-first-extractive memory=lexical-claim-recall
npm run algo:compress -- --session 02cd0466  exit 0 · kept=7/7 · 逐字不变式 PASS
npm run algo:recall -- --store … --query …    exit 0 · hits=4 · PASS
```

**Criteria**

| # | 判据 | 结果 | 证据 |
|---|---|---|---|
| C1 | provider 端口 + define* + ContractError | ✅ | 7 种坏描述符 → `provider/invalid` + 字段；frozen |
| C2 | registry 五方法与三个错码；宿主隔离 | ✅ | 条目 2；`provider/duplicate`、`provider/unknown-kind`、`selection/unknown` |
| C3 | selection 形状 → 解析；默认按 id 排序且加实现不改默认 | ✅ | 条目 2；"第三个算法"用例默认仍是 `DEFAULT_SELECTION` |
| C4 | conformance 正反两面 | ✅ | 条目 3；5 种坏提供方各被点名 |
| C5 | 内置按新端口注册；测试/闸门/目录/两条 algo 命令全绿 | ✅ | 条目 6 |
| C6 | 契约总纲 + README + 台账 | ✅ | `docs/contract.md`；README「三步走」表 |

**死路 / 我犯的错**

1. "不确定"的坏提供方第一版用 `tokensEstimate: Date.now()` 造差异——两次调用落在同一毫秒时结果一样，断言偶发失败；改用自增计数器。
2. 更新 README 的临时脚本里把反引号写进了 JS 模板字符串，`node -e` 直接 SyntaxError、README 没改成（检查输出才发现）；改用临时脚本文件 + 常规字符串。

**未验证**

- 没接真正的第三方实现：只用一个自写的 `keep-first-line` 假压缩提供方证明了"注册 → 选择 → 跑 → 默认不变"这条机制；没有来自其它仓/作者的实现跑过 conformance。
- 用户选择还只是内存里的 `selection` 对象：**没有持久化**（没有配置文件/面板），也没有 DSH 外壳去读它。
- 一致性检查不评价质量：一个总返回空 `items: []` 的压缩提供方能通过 conformance（形状合法、无引文可错）——质量要另做评估。
- `npm run gate` 的封闭集只静态核对 `validate.mjs` 里的 code 字面量；provider/registry/conformance 的新码靠 `test/contract.test.mjs` 的断言覆盖，不在门禁的静态扫描里。

**Plan 怎么结束的**：7 条全 `[x]`，无 `[~]`。

**下一轮入口（第③步：多个算法、用户自选）**：
① 再补至少一个压缩与一个记忆实现（例如压缩：预算内按约束/最近优先的另一抽取口径；记忆：按时间衰减或按 kind 的规则型召回），
都用同一 `run(input)` 端口；② 给 `selection` 一个落盘的配置（哪个文件、默认值如何合并）；③ 之后才谈 DSH 外壳把它挂上 `agent/pre-step`。
