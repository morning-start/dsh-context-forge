# Caption: 自动触发——压力阀（默认 35%）+ 增长闸 + 硬顶（第九轮）

- Task: 按用户口径重定自动压缩触发：**默认压力阀 35%**，每个压缩算法可自带阀位覆盖；目标维持 **30–50%** 带；
  是否要更复杂机制——搜索并落地「超过阀位 **且** 自上次压缩新增 ≥ 阈值才压」的**增长闸**，外加硬顶保险丝与让路水位。
- Criteria:
  - C1 默认策略：`enabled:false`、`defaultPressureThreshold:0.35`、`targetRetention:0.30`、`ceilingRatio:0.50`、
    `yieldWatermark:0.80`、增长闸 `min(40000, ceil(窗口×5%))`；`validateAutoPolicy` 硬约束（`0<target<阀位<让路≤1`、`阀位≤硬顶≤让路`…）。
  - C2 每算法阀位：压缩描述符可带 `autoTrigger.pressureThreshold`（非法值 → `provider/invalid` + 字段路径）；
    有效阀位 = 自带 ?? 默认 0.35；0.45 的算法在 0.40 不触发、0.46 触发。
  - C3 增长闸：第一次不看增长；之后 `tokensGrownSinceLast < G` → `growth-floor-not-met`；G 按窗口缩放。
  - C4 硬顶：`usage ≥ 50%` 且增长不足 → `ok` 且 `ceilingBypassed:true`（仍受 `yieldWatermark`/次数/步数约束）。
  - C5 记账：`resultingUsageRatio > targetRetention` → `above-target`，不算收益；连续两次无收益挂起。
  - C6 目录/设置页/报告：每个压缩算法带 `autoTrigger:{pressureThreshold,source}`；设置页卡上显示「自动触发阀位：35%（默认）」；报告同步。
  - C7 `npm test` 全绿、`npm run gate` PASS、`npm run contract` 输出 v1.5 与新阀位；设计文档 04 v2 / README / contract.md 同步；台账闭合。
- Gate: `npm test && npm run gate && npm run contract`
- Flow: changing code
- Approved: 「每个压缩算法都可以自己去设置一个自动触发的压力阀位，但是我们默认给一个 35% 的压力阀位……维持在 30%~50%……超过这个压力阀位并且在旧的基础之上新增达到一定数值才压……可以搜索一下」

## 方案

**搜到了什么（只读到搜索摘要；正文页被 SSRF 拦，见"死路"）**：
- Haystack `CompactionHook`（实验性）：每次 LLM 调用前看估算上下文，到 `compact_at`（float，默认 **0.7**）就交给 compactor 写回更短的对话；
- 一份 Compaction 文档描述的锯齿机制：攒够新内容（`grow_by`）才压、`keep_recent` 尾部不动、`compact_at` 是**硬顶**（不看其它闸）；
- Agentic ML Systems：水位纪律 `CompactionTargetLength < CompactionTriggerLength < ContextWindow`。
⇒ 与我们想的一样：**"触发水位 + 增长闸 + 硬顶保险丝"** 是有人用过的组合；这里按用户数字落成。

**判定（v2）**：`enabled` → 模型算法闸 → usage 已知 → `< yieldWatermark(0.80)` → `usage ≥ P` → 次数 → 挂起 →
步数冷却 → 增长闸（`autoRuns>0` 时 `tokensGrownSinceLast ≥ G`，否则 `growth-floor-not-met`；若 `usage ≥ ceilingRatio(0.50)` 则放行并标 `ceilingBypassed`）→ ok。
- `P = 算法.autoTrigger.pressureThreshold ?? policy.defaultPressureThreshold(0.35)`（`effectivePressureThreshold`）
- `G = min(growthFloorTokens(40000), ceil(windowTokens × growthFloorRatio(0.05)))`（`effectiveGrowthFloor`）
- 第一次（`autoRuns===0`）没有"旧基线"，只看压力阀与天花板。
- 三档预设：保守（阀 45% / 目标 38% / 硬顶 55% / 增 60K·8% / 1 次）；标准 = 默认；激进（阀 30% / 目标 25% / 硬顶 45% / 增 20K·3% / 5 次）。

## Plan

- [x] 1. 搜索旁证（compaction hook / sawtooth / 水位纪律） | check: 条目 1 | deps: 0
- [x] 2. 重写 `contract/auto.mjs`（阀位解析、增长闸、硬顶、目标、校验） | check: `test/auto.test.mjs` | deps: 1
- [x] 3. `provider.mjs` 校验 `autoTrigger`；`catalog.mjs` 输出有效阀位与来源 | check: catalog/contract 用例 | deps: 2
- [x] 4. 设置页卡显示「自动触发阀位：35%（默认）」；`contract-report` 同步 | check: `npm run contract` / client 冒烟 | deps: 3
- [x] 5. 文档：`docs/design/04` v2、README、`docs/contract.md` → v1.5 | check: 条目 5 | deps: 4
- [x] 6. 全量回归 + 台账 + 提交 | check: 条目 6 | deps: 5

## Entries

## 1. 搜索与旁证

- Saw: 并行搜索（multi_search）两条、parallel 一条。可用摘要：
  Haystack `CompactionHook(context_window, compact_at: float = 0.7, …)`；文档页 snippet 描述"锯齿：`grow_by` 攒够才压、`keep_recent` 保留尾部、`compact_at` 是硬顶（不看其它闸）"；
  arXiv/教材 snippet：`CompactionTargetLength < CompactionTriggerLength < ContextWindow`。
- Dead end: 想打开正文（wallah.dev、docs.haystack.deepset.ai、raw.githubusercontent.com）全部被 `SSRF blocked: resolves to private address` 拒；
  ⇒ 只按搜索摘要作旁证，不引用其中任何数字当我们的默认值（默认值来自用户口径）。
- Outcome: done

## 2. 重写 `contract/auto.mjs`（策略 v2）

- Saw: 上一版 policy 是 `lowWatermark/highWatermark/targetRetention`（0.55/0.80/0.45），没有"每算法自带阀位"也没有增长闸。
- Decided: 见方案；默认改为用户给的 35% 阀位与 0.30 目标、0.50 硬顶、0.80 让路、增长闸 40K 或 5% 窗口取小。
  `recordAutoRun` 增 `resultingUsageRatio ≤ targetRetention` 才判收益（`above-target`）。
- Dead end: 写完发现 `return { run:true, reason:"ok", ...base }` 里 `...base` 的 `run:false` 会覆盖前面的 `run:true` →
  改成 `{ ...base, run:true, reason:"ok" }`；重新读返回语句时抓到的。
- Evidence: `test/auto.test.mjs` 10 条——默认值/三档合法与单调、8 种非法字段、阀位解析（自带/默认/非法回退）、
  增长闸缩放、10 个判定分支、增长闸（首次不看/39,999 不触发/40,000 触发/200K 窗口 9,999 vs 10,000）、
  硬顶放行与让路/次数/步数约束、自带阀位 0.45 的 0.40/0.46、记账（above-target/timeout/drop-cap/挂起）。
- Outcome: done

## 3. provider 校验 + catalog

- Saw: 光在 policy 里算阀位不够：算法描述符得能声明自己的阀位，并且非法值要在定义时就拒。
- Decided: `provider.mjs` 支持 `autoTrigger:{pressureThreshold?, growthFloorTokens?}`（仅压缩 kind；0<P<1、前缀整数），错误 path 指到 `autoTrigger.*`；
  `catalog.mjs` 给每个压缩算法加 `autoTrigger:{pressureThreshold, source:"algorithm"|"default"}`（用 `DEFAULT_AUTO_POLICY` 解析）；记忆算法不带。
  `buildCatalog` 顺手做了容错：注册表缺某类时 `defaultSelection` 不再抛（测试的假 registry 暴露了它）。
- Evidence: catalog 用例（内置两个都 35%/default；假算法 0.42→algorithm；记忆无该字段）；contract 用例（0.4 合法；1.5/0/-0.1/"0.4"/字符串 → provider/invalid + 字段路径）。
- Outcome: done

## 4. 设置页 / 报告同步

- Did: `client.js` 的压缩算法卡在「擅长」下面加一行：`自动触发阀位：35%（默认）`（来自 `algo.autoTrigger`，算法自带的显示「算法自带」），CSS 加 `.cmc-trigger`；
  `scripts/contract-report.mjs` 的 catalog 输出带 `自动触发 35%(默认)`；client 冒烟文案多检查「自动触发阀位」。
- Evidence: `npm run contract` 最后 8 行里两个压缩算法均 `自动触发 35%(默认)`，记忆算法没有；`npm test` 95 条全绿。
- Outcome: done

## 5. 文档

- Did: 重写 `docs/design/04-自动压缩限制.md` 为 v2（单阈值的三种毛病、两道闸+保险丝+让路、公式、数字表、例子走动、搜索旁证与链接、仍未定的三件事）；
  README 的自动压缩一行改成新机制并升 v1.5；`docs/contract.md` 抬到 v1.5（补端口 `autoTrigger`、自动策略行、版本政策、码数 59）。
- Evidence: grep 版本与数字一致（14 形状 / 9 枚举 / 59 码 / v1.5）。
- Outcome: done

## 6. 全量回归与收口

- Evidence: `npm test` → `tests 95 · pass 95 · fail 0`（88 → 95）；`npm run gate` → `PASS · unsettled=9 (max 9) · todo=3`；
  `npm run contract` → `contract v1.5`、两个压缩算法 `自动触发 35%(默认)`。
- Outcome: done

## Close

**Gate**（2026-12-22 晚，本机）：

```
npm test          exit 0 · tests 95 · pass 95 · fail 0
npm run gate      exit 0 · PASS · unsettled=9 (max 9) · todo=3
npm run contract  v1.5 · 目录：压缩 FFE/UCF 自动触发 35%(默认)；记忆 LCR/RPR 无阀位字段
```

**Criteria**

| # | 判据 | 结果 | 证据 |
|---|---|---|---|
| C1 | 默认 0.35 / 目标 0.30 / 硬顶 0.50 / 让路 0.80 / 增长闸 40K 或窗口 5% 取小，校验硬约束 | ✅ | auto 用例第 1–2 条 |
| C2 | 每算法自带阀位优先、默认 35%、非法值拒 | ✅ | auto 第 3、9 条；contract 的 provider autoTrigger 条 |
| C3 | 增长闸（首次不看、之后按 min(40000, 5%窗口)） | ✅ | auto 第 4、6 条 |
| C4 | 硬顶 50% 放行 + ceilingBypassed，并仍受让路/次数/步数约束 | ✅ | auto 第 7 条 |
| C5 | above-target 不算收益，连续两次挂起 | ✅ | auto 第 10 条 |
| C6 | 目录/设置页/报告显示有效阀位与来源 | ✅ | catalog 新条；client 冒烟含「自动触发阀位」；`npm run contract` 输出 |
| C7 | 测试/闸门/目录/文档/台账 | ✅ | 95 通过；gate PASS；v1.5；04 文档 v2；README/contract.md 同步 |

**死路 / 我犯的错**

1. `shouldAutoCompress` 的 ok 返回把 `...base` 放在 `run:true` 之后，`run:false` 被覆盖回去 —— 重读返回语句时抓到并改成 `{...base, run:true, …}`。
2. 新用例把 `algorithmAutoTrigger` 传成了嵌套对象（`{autoTrigger:{pressureThreshold}}`），函数要的是 `autoTrigger` 对象本身 → 改契约类型注释与用例。
3. `buildCatalog` 在只注册了一类的假 registry 上抛 `selection/unknown` —— 目录对"部分注册"做容错（默认留空）。
4. 搜索到的正文页全部被 SSRF 拦，只有摘要；没把摘要里的数字（如 Haystack 的 0.7）搬成我们的默认值。

**未验证（不写成结论）**

- **仍没有执行者**：`contract/auto.mjs` 是策略与纯判定；没有宿主钩子读 `usageRatio/tokensGrownSinceLast` 去调它；digest 如何生效（插入 vs 替换）与每会话基线存哪仍待用户拍板。
- 新机制**没有在真实会话轨迹上回放校准**：0.35/0.30/0.50/40K·5% 来自用户口径 + 结构推理，没有实测"按它跑一局会压几次、效果如何"。
- 设置页的「自动触发阀位」一行只在 vm 冒烟与报告文本里验证过，**没在真实 DSH GUI 看到**（插件仍未装进 profile）。
- 算法自带的 `autoTrigger.growthFloorTokens` 在描述符里被校验但 `shouldAutoCompress` **还没消费**（当前以全局增长闸为准）；要不要按算法覆盖增长闸未定。 **→ 2026-12-23 已修：见 `auto-algo-growth-floor.md`。**
- 三档预设的"保守/激进"数字是拍出来的，未经效果对比。

**Plan 怎么结束的**：6 条全 `[x]`，无 `[~]`。

**下一轮入口**：① 拍板 digest 生效方式（A 插入式 / B 替换式）与每会话基线存放；② 写一个最小回放器：拿真实会话的 usage 序列按 `shouldAutoCompress` 走一遍，看 35% 阀位 + 增长闸一局会触发几次、是否落在 30–50% 带内；③ 再谈把策略接到宿主 pre-step 上。
