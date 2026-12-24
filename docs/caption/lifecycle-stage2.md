# Caption: 生命周期阶段 2 —— agent/created、状态版本、`init --prune`（v1.9.9）

- Task: 用户 2026-12-24：「可以，继续完成」（接 v1.9.8 阶段 0+1；做设计 19 的剩余阶段 2）。
- Flow: changing code。Gate: `node --test test/` + `node scripts/wiring.mjs --check`。

## 改了什么

| 文件 | 改动 |
|---|---|
| `plugin/lifecycle.mjs` | 新增 `createAgentCreatedHandler({home, now})`（`clear` → `resetSessionState`；`startup/resume/compact` 只返回 `{handled, source, reset:null}`；不抛）；新增 `STATE_KINDS`、`pruneSessionStates({home, now, maxAgeDays=14})`（只删三类目录里 mtime 超期的 `*.json`，不碰 `.bak-*`、claims；`maxAgeDays<=0` 返回 ok:false）。 |
| `index.js` | `registerHook` 里 `attach("agent/created", onAgentCreated)`。 |
| `plugin/recall-inject.mjs` | `RECALL_STATE_VERSION = 1`；`saveRecallState` 写 `version:1`（并导出）；`loadRecallState` 旧无 version 按 1 读、未知版本当空状态、返回值带 version。 |
| `plugin/memory-auto.mjs` | `MEMORY_AUTO_STATE_VERSION = 1`；`normalizeState` 加 `version:1`；`loadMemoryAutoState` 未知版本 → 空状态；旧无 version 按 1 读。 |
| `plugin/commands.mjs` | `parseForgeCommand` 支持 `init --prune`（返回 `prune:true`；别的子命令带 `--prune` 报错）；help/usage 更新；`init` 分支：`pruneSessionStates` + `formatReport(..., {pruned})` 多一行 `prune：清理 N 个…`。 |
| `test/lifecycle.test.mjs` | +3（13 条）：state version（写 1 / 旧无 version 兼容 / 未知版本当空）；agent/created（clear 复位+备份、resume/startup/compact 不动、坏 payload 不抛）；prune（三类各一旧一新 + `.bak`；只删旧 `.json`；`init --prune` 文本含 prune 行）。parse 断言更新。 |
| `test/host-entry.test.mjs` | +1：index.js 挂了 `agent/created`（连同 pre-step / turn-stopping / disposed）。 |
| `package.json` / `README.md` | root 0.1.7 → **0.1.8**（SDK 0.1.3 未改）；README 新增 v1.9.9 节；用例数 247 → 251。 |
| `docs/design/19-生命周期与初始化.md` | 加 §9（阶段 2 实现；含「DSH 0.3.0-rc.4 只有 startup/resume 的生产者，clear/compact 是类型级预留」的扫描结论）。 |

## 关键决定（依据）

- 扫描 asar：`SessionStartSource = 'startup' | 'resume' | 'clear' | 'compact'`（dsh-agent/src/runtime-types.ts:152），但只有
  dsh-agent-loop 在 `announce(agent, source)` 里发 `startup` / `resume`；`clear`/`compact` 没有生产者。
  → `clear` 的复位做成**前向兼容**（当前休眠，有单测）；`compact` 确认是「往日志追加」（迁移长会话的 compact-checkpoint
  replace 事件就是证据；游标 seq 单调，不用动）；`startup`/`resume` 不用 hydrate（状态每次懒读）。
- 状态 version：旧文件没有 version 按 1 读（不破坏现有沙盒/真库），未知版本 → 空状态（重新开始，安全的方向）。
- prune 只看 mtime（与既有 `pruneAutoStates` 同口径），不按「会话是否存在」——那要读 sessions 目录并处理改名/迁移，先不做。

## Evidence

```
node --test test/               tests 251 · pass 251 · fail 0   （247 → 251，+4）
node scripts/wiring.mjs --check PASS · unsettled=9 (max 9) · todo=3

verify 沙盒真机（port 3100，迁移会话）：
  /forge init --prune → "init：已就绪（无需改动）" + "prune：清理 0 个超过 14 天没更新过的会话状态文件（.bak-* / claims 不碰）"
  reset-session 之后状态显示 "还没有判定记录"；再发一条普通消息：
    auto/<sid>.json         version:1（原有）
    recall/<sid>.json       version:1、lastAt=1798082343040、last.query="请只回复一个字：好。"
    memory-auto/<sid>.json  version:1、lastSeq=13802
    模型回「好」。
  clear 分支没在真机触发（宿主不发该 source）；只有单测。
```

## 边界 / 没做的

- `agent/created` 的 clear 复位是前向兼容分支；DSH 将来若改 clear 语义需重估。
- prune 只看 mtime；`.bak-*` 永不自动删。
- `pruneAutoStates`（auto-state.mjs 旧助手）保留但未接线；`pruneSessionStates` 覆盖三类。
- `/forge` 仍只在有 agent 的会话里可用（无设置页按钮）；API `lifecycle` 不带 ctx 时 host 三项为 null。
- 契约 1.9 未变；desktop profile 仍装旧 0.1.2；未发布。
