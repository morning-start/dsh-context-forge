# Caption: 多算法 + 设置页 + 成套推荐 + 自动压缩限制（第八轮）

- Task: 按用户三步走进入第③步：内置**多个**压缩/记忆算法；用户在**设置页**里选（上：压缩算法；下：记忆算法，分开）；
  每个算法配介绍；**成套匹配**的才给「推荐搭配」，普通算法只介绍擅长；并先把**自动压缩的限制范围**想清楚、落成策略与判定。
- Criteria:
  - C1 内置 4 个算法并按端口注册：压缩 `failure-first-extractive`(FFE) / `user-constraint-first`(UCF)；
    记忆 `lexical-claim-recall`(LCR) / `rule-recency-recall`(RPR)；**四个都过一致性检查**。默认仍是 FFE + LCR。
  - C2 目录（catalog）：两个 section，顺序**压缩在上、记忆在下**；每个算法有 title/summary/description/bestFor；
    **只有 FFE ↔ LCR 带 recommendation**，UCF 与 RPR 的 recommendation 为 null。
  - C3 设置页：`client.js` 注册 `settings.section`（id `compress-memory-container`，label「压缩与记忆」）；加载态可渲染。
  - C4 接口与持久化：`plugin/api.mjs`（state/save/reset）+ `plugin/route.mjs`（POST /compress-memory-container/api）；
    保存写 `<home>/compress-memory-container.json`，坏 id 400 不落盘，reset 回默认。
  - C5 自动压缩限制：`contract/auto.mjs`（三档预设、`validateAutoPolicy`、`shouldAutoCompress`、`recordAutoRun`）+
    设计提议 `docs/design/04-自动压缩限制.md`（含两个待拍的问题）。
  - C6 `npm test` 全绿；`npm run gate` PASS；`npm run contract` 输出 v1.4 与目录（含推荐）。
  - C7 台账 + 提交；**未装进真实 DSH GUI 验证**要如实写明。
- Gate: `npm test && npm run gate && npm run contract`
- Flow: changing code
- Approved: 「这个功能可以使用多个算法，用户可以在设置页面里选择自己想用的算法，并且每个算法要配一个介绍…上面放压缩算法，下面放记忆算法…成套匹配的可以推荐…自动压缩的限制范围…要先想一下怎么设定」

## 方案

1. **算法**：新增第二个压缩（UCF：只保真人 user 原话前缀，不依赖棋谱）与第二个记忆（RPR：只召回 rule/preference/fact/pattern，
   带可选时间衰减，不召回 antipattern）。描述符加 `summary / bestFor / pairedWith` 三个可选元数据（provider.mjs 校验）。
2. **推荐**：`pairedWith` 指对方 id；`contract/catalog.mjs` 组装设置页目录时，只有当对方 kind 真有这个 id 才产出 `recommendation`，
   否则不伪造并记 `provider/pair-unresolved`。FFE ↔ LCR 互写；UCF、RPR 不写 → 没有推荐。
3. **设置页**：`client.js`（settings.section，React.createElement，不引三方库）——上面压缩、下面记忆的卡片单选 + 保存/恢复默认。
   Host：`index.js`（inject webServer）→ `plugin/route.mjs` → `plugin/api.mjs` → 文件 `<DSH_HOME>/compress-memory-container.json`。
4. **自动压缩限制**：拆成四道闸（开关 / 水位 / 作用域 / 频率代价），默认关 + 三档预设；判定纯函数，不读时钟。
   设计提议单写一页，含两个待用户拍板的问题（digest 如何生效、每会话计数存哪）。

**不做什么**：不装进用户当前 profile、不重启宿主；不改上一轮契约形状（本轮只加可选字段 + 新码）。

## Plan

- [x] 1. provider 描述符加 summary/bestFor/pairedWith 校验；names 加码 + CONTRACT_VERSION → 1.4 | check: `npm run names -- --check` | deps: 0
- [x] 2. 新算法 UCF + RPR；index.mjs 注册 4 个并写推荐 | check: 一致性用例 4 个全过 | deps: 1
- [x] 3. `contract/catalog.mjs`：section 顺序 + 推荐 + effectiveSelection | check: `test/catalog.test.mjs` | deps: 2
- [x] 4. `contract/auto.mjs` + 设计文档 04 | check: `test/auto.test.mjs` 5 条 | deps: 0
- [x] 5. Host：`plugin/api.mjs` + `plugin/route.mjs` + `index.js`；package.json 的 dsh 清单 + `cordis.patch.yml` | check: `test/plugin-api.test.mjs`、`test/host-entry.test.mjs` | deps: 3
- [x] 6. Client：`client.js` 设置页；vm 冒烟 | check: `test/client-smoke.test.mjs` | deps: 3
- [x] 7. README / report 收口；全量回归；台账提交 | check: 条目 8 | deps: 4,5,6

## Entries

## 1. provider 元数据 + 契约版本

- Saw: 上轮描述符只有 `description`（长）没有"擅长"与"成套"字段；设置页没法判断该不该推荐。
- Decided: 加三个**可选**字段：`summary`（一句话）、`bestFor`（字符串数组）、`pairedWith`（对方 kind 的 kebab id 或 null）；
  给了就校验形状。`CONTRACT_VERSION` 1.3 → 1.4；新码 `provider/pair-unresolved`、`auto/policy`、`storage/write-failed`、`api/*`。
- Evidence: `npm run names -- --check` → `closed-set: ok`；`test/contract.test.mjs` 的 define 条仍绿（旧字段行为不变）。
- Outcome: done

## 2. 两个新算法

- Saw: 只有 FFE/LCR 时"多个算法"是空话；第二个最好与第一个**互补**而不是换皮。
- Decided: UCF「用户约束优先」= 只取真人 user 前缀（不依赖棋谱，`role:"user"`），与 FFE 的"失败教训"互补；
  RPR「规则与偏好·近因召回」= 只召回 rule/preference/fact/pattern（排除 antipattern），词面 IDF × kind 权重 × 16 天半衰期时间衰减。
  RPR 的 `now` 必须由 input 传入（不给就不衰减）——保证确定性。两者都不写 `pairedWith` → 普通算法。
- Did: `algorithms/compression-user-constraint-first.mjs`、`algorithms/memory-rule-recency.mjs`；`algorithms/index.mjs` 注册 4 个。
- Evidence: `test/catalog.test.mjs` 的"四个内置都过一致性检查"条全绿；`npm run contract` 列出 4 个算法。
- Outcome: done

## 3. 目录（catalog）与推荐

- Saw: 推荐不能靠 UI 硬编码；"成套"是算法侧的事实声明。
- Decided: `buildCatalog(registry)` 产出 `sections=[{compression,压缩算法},{memory,记忆算法}]`（顺序就是页面顺序）；
  有 `pairedWith` 且对方存在 → `recommendation:{kind,id,title,text:"推荐搭配：…"}`；否则 `null`；对方不存在 → 不伪造 + `provider/pair-unresolved` 告警。
  另有 `effectiveSelection`：保存的选择不合法时退回默认（saved:false）。
- Evidence: catalog 用例 4 条（顺序、字段齐全、只有成对的有推荐、pair 未解析告警、effectiveSelection）。
- Outcome: done

## 4. 自动压缩限制（"先想一下"）

- Saw: 用户明确说限制范围是重要问题、还没想好；之前的策略散在没有的地方。
- Decided: 拆成四道闸 + 默认关 + 三档预设：
  开关（default false）→ 水位 `[low, high)`（≥high 让路原生压缩）→ 作用域（不可碰名单 + maxDrop/minRetain）→ 频率代价
  （每会话上限、步数/增长冷却、超时、连续两次无收益挂起、usesModel 默认不进自动通道）。
  `validateAutoPolicy` 把 `0<target<low<high≤1`、`maxDrop+minRetain≤1` 做成硬约束。
  设计文档 `docs/design/04-自动压缩限制.md` 给出数字表与两个待用户拍板的问题（digest 怎么生效：插入式 vs 替换式；每会话计数存哪）。
- Witness: 初版预设 targetRetention(0.7/0.6/0.5) 大于 lowWatermark(0.6/0.5/0.45) 被自己的 `validateAutoPolicy` 拒 → 重定 low/target
  （保守 .65→.55、标准 .55→.45、激进 .45→.35）—— 校验器先抓到设计错误，这是它该干的事。
- Evidence: `test/auto.test.mjs` 5 条全过（预设合法/递增、非法字段路径、10 个判定分支、收益与挂起）。
- Outcome: done

## 5. Host 半边：API + 路由 + 包清单

- Saw: 设置页要读写选择，必须有个服务端落脚点；DSH 里可用 `ctx.webServer.register({kind:"prefix",path,handler})`（compact 的 /gokifu/api 同款）。
- Decided: `plugin/api.mjs` 纯逻辑（state/save/reset）便于单测；`plugin/route.mjs` 只做 POST+JSON 的 HTTP 包装；
  根 `index.js` 是 host 入口（`inject:["webServer"]`、`ctx.effect(register)`）；`package.json` 加 `main/exports/dsh` 与 `cordis.patch.yml`。
- Evidence: `test/plugin-api.test.mjs` 5 条（state 默认、save 落盘读回、坏 id 400 不落盘、reset 回默认、路由 200/405/415/400）；
  `test/host-entry.test.mjs` 2 条（注册路径/kind/handler、无 effect 时直接注册）。
- Outcome: done

## 6. Client 半边：设置页

- Saw: 用户要求：上压缩、下记忆分开；每个算法配介绍；成套才推荐。
- Decided: `client.js` 用 `window.__ModuleLoader__.load` + `require("react")`；往 `settings.section` 注册 id `compress-memory-container`、order 60、label「压缩与记忆」。
  Panel：`callApi("state")` 载入 → 渲染 `catalog.sections`（服务端顺序：压缩→记忆）→ 每张卡有单选、标题、id、徽标（确定性/是否调模型）、summary、**擅长**、`★ 推荐搭配`（仅当 recommendation 非空）、description；
  底部 保存 / 恢复默认 / 状态行。CSS 用 `rgba(127,127,127,…)` 继承主题，不写死背景。
- Evidence: `test/client-smoke.test.mjs` 4 条（id、apply 注册 settings.section、加载态渲染出「加载中」、文案包含 压缩算法/记忆算法/推荐搭配/擅长）。
- Outcome: done

## 7. 收口

- Did: `scripts/contract-report.mjs` 输出目录（含擅长/推荐）；README 加「设置页插件（v1.4）」节（含"尚未在真 GUI 验证"与安装命令）。
- Evidence: 见 Close。
- Outcome: done

## Close

**Gate**（2026-12-22 晚，本机）：

```
npm test          exit 0 · tests 88 · pass 88 · fail 0
npm run gate      exit 0 · PASS · unsettled=9 (max 9) · todo=3 · 42 可达
npm run contract  v1.4 · shapes 14 · errorCodes 59 · 4 个算法 · 目录两节（压缩上 / 记忆下）
```

**Criteria**

| # | 判据 | 结果 | 证据 |
|---|---|---|---|
| C1 | 4 个内置算法、全过一致性、默认不变 | ✅ | `test/catalog.test.mjs` 全过；`DEFAULT_SELECTION` 仍 FFE+LCR |
| C2 | 目录两节（压缩→记忆），有介绍与擅长，只有成对的有推荐 | ✅ | catalog 用例；`npm run contract` 输出 ★ 只在 FFE 与 LCR 上 |
| C3 | client 注册 settings.section，加载态可渲染 | ✅ | `test/client-smoke.test.mjs` 4 条 |
| C4 | API + 路由 + 持久化 + 坏 id 不落盘 | ✅ | `test/plugin-api.test.mjs` 5 条、`test/host-entry.test.mjs` 2 条 |
| C5 | 自动压缩策略 + 设计文档 | ✅ | `contract/auto.mjs` + `docs/design/04-自动压缩限制.md`；auto 用例 5 条 |
| C6 | 测试/闸门/目录输出 | ✅ | 88 通过；gate PASS；contract v1.4 |
| C7 | 台账 + 提交；未验证写明 | ✅ | 见下 |

**死路 / 我犯的错**

1. 三档预设里 `targetRetention > lowWatermark`，被自己的 `validateAutoPolicy` 拒绝（压完仍在触发区 = 抖动）→ 重定数字。
2. catalog 用例的假 registry 没放 memory 项，`defaultSelection` 抛 `selection/unknown` → 给测试种子补齐。
3. 旧用例把"内置各一个"写死了 → 更新为 4 个/默认不变。

**未验证（不写成结论）**

- **设置页没在真实 DSH GUI 里点过**：没有装进 profile、没有重启宿主。已验证的是 vm 冒烟（模块求值、factory、apply 注册、加载态渲染）
  与接口/路由/持久化的单测；`settings.section` 的 `register` 选项是否与线上版本完全一致、样式在真实主题下的观感，未验证。
- 新算法只在合成样本上过一致性：UCF/RPR 没有在真实会话/真实库上跑过；RPR 的时间衰减参数（14 天半衰期）是拍的。
- **自动压缩没有任何执行者**：`contract/auto.mjs` 是策略与纯判定函数，还没有宿主把它接上；"digest 怎么生效"（插入 vs 替换）与"每会话计数存哪"待用户拍板（文档 §6）。
- 设置页只存了选择；**选择还没有被任何压缩/记忆的实际执行路径消费**（算法仍靠 `npm run algo:*` 手动跑）。

**下一轮入口**：① 把设置页装进一个沙盒 DSH 真机验一遍（再决定是否装进用户 profile）；② 拍板自动压缩的两个问题后，接一个最小宿主钩子
（把 digest 作为清单消息插入当前 user 附近 + 用 auto.mjs 的 shouldAutoCompress 守着）；③ 让 `selection` 被 `algo:*` 与未来的钩子真正读到。
