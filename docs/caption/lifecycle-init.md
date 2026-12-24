# Caption: 生命周期阶段 0 + 1 —— `/forge` 与工具注册修复（v1.9.8）

- Task: 用户 2026-12-24：「参考 dsh-context-enhance 的做法，生命周期是否有需要做的？」→ 设计 19 → 用户「可以」。
- Flow: changing code。Gate: `node --test test/` + `node scripts/wiring.mjs --check`。

## 改了什么

| 文件 | 改动 |
|---|---|
| `index.js` | `inject = ["webServer", "tools"]`（原来缺 tools → `ctx.tools` 抛 `without inject` 被外层 catch 吞掉 → 4 个工具 + `ctx.provide(contextForge)` 从未注册）；钩子/工具/provide 三段各自 try/catch；`ctx.tools.register` 的 disposer 收进 `offs`；`registerForgeCommands(ctx, {home, registry, ctx})`；`createRoute({home, registry, ctx})`。 |
| `plugin/lifecycle.mjs`（新） | `readLifecycleConfig`（配置校验：坏 JSON / 无效 selection / 无效策略 → problems，不改配置）、`probeHost`（tokenMeter / hooks / tools，每项 try）、`probeStore`（目录、verify、byState、visible）、`lifecycleReport`、`initLifecycle`（ensureDirs + 缺 manifest 补一份）、`sessionStateFiles` / `resetSessionState`（改名 `.bak-<now>`，含旧名回退路径）、`sessionGlance`。 |
| `plugin/commands.mjs`（新） | `/forge status|init|verify|reset-session|help`：`parseForgeCommand`、`helpText`、`formatReport`、`createForgeCommand`、`registerForgeCommands`（`ctx.inject(["commands"], …)` + effect 注册；命令里的宿主探测用外层 ctx —— commandCtx 只有 commands，读 tools 会抛）。 |
| `plugin/api.mjs` / `plugin/route.mjs` | 新只读 action `lifecycle`（可带 `sessionId`）→ `lifecycleReport`；`createRoute` 接收并透传 `ctx`。`state` 响应不动。 |
| `test/lifecycle.test.mjs`（新，10 条） | parse/help、probeHost（含抛错的 tools getter）、readLifecycleConfig（空/坏/无效）、probeStore+initLifecycle（空→建→幂等）、lifecycleReport（tokenMeter ✗ 可见）、resetSessionState（3 文件→bak；claims 不动；再调 no-op）、/forge handler 五个子命令、registerForgeCommands、API action lifecycle、commandCtx-proxy 回归。 |
| `test/host-entry.test.mjs`（+2） | tools disposer 在 effect 清理时被调用（4 个）；tools getter 抛错不拖垮 ctx.provide。另把 inject 断言改为 `["webServer","tools"]`。 |
| `package.json` / `README.md` | root 0.1.6 → **0.1.7**（SDK 0.1.3 未改，SDK 无改动）；README v1.9.8 节；用例数 235 → 247。 |
| `docs/design/19-生命周期与初始化.md` | 状态改为「阶段 0+1 已实现」，加 §8 实现状态；照实记下两个注册 bug 与 commandCtx 坑。 |

## Evidence

```
node --test test/               tests 247 · pass 247 · fail 0   （235 → 247，+12）
node scripts/wiring.mjs --check PASS · unsettled=9 (max 9) · todo=3

verify 沙盒（port 3100，迁移的 13688-event 会话，真机 UI 里发命令）：
  /forge status   → 主机前提 tokenMeter ✓ · hooks ✓ · tools ✓
                    claims 16 · manifest ok · observed 16 · 本工作区可见 12
                    本会话：自动压缩 自动 1 次 · 最近判定 below-pressure-threshold · 冷却 7 步 · 连续无收益 1
  /forge verify   → 配置校验：通过；记忆库校验：通过（16 claims · 16 files）
  /forge init     → init：已就绪（无需改动）
  /forge reset-session → 已备份并移走 3 个文件（auto / recall / memory-auto）→ *.bak-<ts>；
                    目录里出现 session-2717900c….json.bak-1798081594758；claims 16 未动
  普通消息后 request/header.tools 33 → 37：含 context_compress_now / memory_extract_now / memory_mark / memory_search
模型回「好」，turn 正常 —— 工具注册修复的直接证据。
```

## 边界 / 没做的

- 修之前（v1.9.4–v1.9.7）在真机上：4 个 host 工具与 `contextForge` 服务实际上没注册（inject 缺 tools 被吞）。沙盒 `/forge status` 发现；
  修后已证实工具进了 request.tools。**这个修复改变了真机可见行为**：工具开始真的出现/可用。
- 阶段 2 没做：`agent/created`（clear/compact 语义未验证）、recall/memory-auto 状态 `version`、`init --prune`（`pruneAutoStates` 仍没接线）。
- `/forge` 只在有 `commands` 的宿主注册（ctx.inject 可选）；无头宿主跳过，命令是 `agent` 级操作（未做设置页按钮）。
- 沙盒 `verify` 的会话运行状态已被 reset-session 备份+清零（`.bak-1798081594758`）；claims / store 未动。
- 契约 1.9 未变；desktop profile 仍装旧 0.1.2；未发布。
