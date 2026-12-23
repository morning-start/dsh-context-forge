# Caption: 自动压缩改为默认开启 + 契约接入面（第十三轮）

- Task: 用户 2026-12-23 说「改成默认开启。然后看一下当前契约结构，可以接入哪些记忆和压缩算法」。
- Approved: 同上原话
- Gate: `npm test && npm run gate`
- Flow: changing code

## 改动

| 文件 | 改了什么 |
|---|---|
| `contract/auto.mjs` | `DEFAULT_AUTO_POLICY.enabled: false → true`（注释同步：默认开，`enabled=false` 才走 `disabled`）。`AUTO_PRESETS` 三档都 `...DEFAULT_AUTO_POLICY` → 自动继承 `enabled:true`。 |
| `plugin/auto-hook.mjs` | 只改注释：`readAutoPolicy` 没写/坏 → 默认（开启）。逻辑不变：`policy.enabled !== true` 时仍直接透传、不写状态。 |
| `index.js` | 注释：默认开。 |
| `test/auto.test.mjs` | 默认 `enabled===true`；三档预设也 true；`disabled` 用 `{...DEFAULT_AUTO_POLICY, enabled:false}` 验；默认策略在 0.4 水位 `run:true`。 |
| `test/auto-hook.test.mjs` | 没配置 / 坏配置 → `readAutoPolicy(...).enabled === true`；「策略关」用例改成显式写 `autoPolicy.enabled:false`；**新增**「只存了 selection、没写 autoPolicy → 默认开 → 0.35 命中就压（appends 1、benefit true）」。 |
| `README.md` / `docs/design/04` / `docs/design/05` | 默认关 → 默认开（含 `enabled:false` 可显式关；旧台账是历史记录不动）。 |

## Evidence

```
npm test      tests 123 · pass 123 · fail 0    （122 → 123：+1 新用例「没写 autoPolicy 也默认开」）
npm run gate  PASS · unsettled=9 (max 9) · todo=3 · 50 个可达
```

## 影响 / 边界

- 行为变化：**新装这个插件、或设置页只保存了 selection（没有 autoPolicy 字段）的 profile → 自动压缩从此默认生效**（35% 阀位起）。
  用户之前看到沙盒里 `autoPolicy.enabled:true` 是显式写的；现在不写也开。
- **沙盒以外的真实 desktop profile 仍未装这个插件**，所以那边默认开也还轮不到它；装上后才会生效。
- 不想开：在 `<DSH_HOME>/compress-memory-container.json` 的 `autoPolicy` 里写 `"enabled": false`（其余字段用默认即可，见 `DEFAULT_AUTO_POLICY`）。
- 未再实机重跑（只改了默认值）；之前「实机只触发 1 次 / above-target 记 no-benefit」等边界照旧。
