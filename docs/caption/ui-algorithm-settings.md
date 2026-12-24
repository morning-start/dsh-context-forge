# 台账 · v1.9.10 配置页移到左侧 + 算法详情页（设计 21）

## 做了什么

- **配置页从设置移到左侧**：`client.js` 不再注册 `settings.section`；改为 `main`（`key:"context-forge"`）+ `sidebar.panellist`（`id:"context-forge"`, `order:60`, label「压缩与记忆」，inline SVG 图标）。`conversation.view` 不变。`package.json` 的 `dsh.client.inject` 改为 layout + sidebar。
- **每算法可调参数**：描述符可选 `settings` schema（`packages/sdk/contract/algorithm-settings.mjs`，契约 **2.0**：新增 `settings/invalid` 码 → 87 码、`settingTypes` 枚举 → 13 组）；5 个内置算法各声明 1–2 个参数（FFE：`maxQuoteChars` 200、`recentUserMessages` 2；UCF：`maxQuoteChars` 200；LCR：`maxTextChars` 200；RPR：`maxTextChars` 200、`halfLifeDays` 14；UCE：`maxQuoteChars` 200）。
- **存储/API**：`<home>/context-forge.json` 新顶层 `algorithmSettings[kind][id]`；新 action `saveAlgorithmSettings`（严格校验、与当前有效值合并、等于默认则删条目、保留其它顶层字段）/ `resetAlgorithmSettings`（按算法 / 按 kind / 全部）；`state.algorithmSettings` 给有效值，`catalog…settings` 给 schema。
- **三条运行通道**：`attemptCompression` / `recallOnce` / `runExtractionCore` 把 `effectiveSettingsFor(home, kind, descriptor)` 放进 `run(input).settings`；算法显式入参 > settings > 默认。
- **UI**：`AlgorithmCard` 整卡点进详情（radio 仍只负责选中）；`AlgorithmDetail` 按 schema 生成 number/boolean/select 表单，保存 / 恢复默认 / 已自定义 N 项徽标；「设置 → 压缩与记忆」文案全部改为左侧入口。

## 验证

- `npm test` → **261 pass / 0 fail**（新增 `test/algorithm-settings.test.mjs` 10 条；改写 `client-smoke.test.mjs`；版本断言 1.9→2）。
- `node scripts/wiring.mjs --check` → `PASS · unsettled=9 (max 9) · todo=3`。
- 沙盒 `verify`（port 3100，DSH 0.3.0-rc.4）用 `tmp/audit/ui-flow.mjs` 一次跑完（CDP 9222 持久页面，758×482 视口；截图 `tmp/audit/ui-2-config.png` / `ui-3-detail.png` / `ui-5-config-customized.png` / `ui-6-detail-rpr-saved.png`）：
  - 左栏「压缩与记忆」→ 主面板（`[data-forge-main]`、标题、5 张算法卡、运行策略区）；
  - 点 FFE 卡 → 详情（`[data-forge-detail]`、字段 200/2，保存/恢复初始禁用）；
  - 改 `maxQuoteChars`=320 → 保存 → 「已保存：只对「失败优先抽取（FFE）」生效，下一次运行时生效。」→ state API `{maxQuoteChars:320,recentUserMessages:2}`，`selection` 与 `autoPolicy.timeoutMs:80` 原样；返回后卡片「已自定义 1 项」；重进 320；恢复默认 → 200、「已恢复这个算法的默认参数。」→ 徽标消失；
  - RPR 详情字段 200/14 → `halfLifeDays`=30 → 保存 → API `{maxTextChars:200,halfLifeDays:30}` → 恢复；
  - 点 UCF radio：`ucfChecked:true`、`ffeChecked:false`、无详情打开；
  - 页面 error/unhandledrejection 收集 `[]`；结束后沙盒 `context-forge.json` 无 `algorithmSettings` 残留。
- 注意（沙盒工具行为）：`dsh_plugin_ui` 的每次 eval 都是新文档（window 探针丢、选中的 main 面板回到 conversation）；要跨步骤操作/截图用 9222 上的持久页面（`tmp/audit/cdp.mjs` / `ui-flow.mjs`）。

## 边界

- 自动触发阀位（`autoTrigger.pressureThreshold`）与全局运行策略仍在总览页，不在算法详情页里改。
- 改参数下一次运行生效；无实时预览。
- 不发布，真实 desktop profile 仍 0.1.2（backlog D1–D3）。
