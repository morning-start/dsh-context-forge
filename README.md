# dsh-compress-memory-container

压缩（`dsh-GOkifu-compact`）与记忆（`dsh-GOkifu-longmemory`）之间的**接线层**：
一份契约、一个接线闸门、一个只读对账探针。**不改那两个插件**——它们各有自己的仓。

## 三条命令

```bash
npm test        # 31 条：契约校验、夹具、门禁 CLI、对账探针
npm run gate    # 接线闸门：扫真实棋谱，四段全绿才 exit 0
npm run reconcile  # 只读对账：两侧根是否一致、图侧四数、记忆侧在不在
npm run reconcile:claims -- --claims <file.jsonl> [--root <棋谱根>]   # claim 侧：结构 + 回指 + 重复
npm run claims:from-graph -- --out <file.jsonl> [--root <棋谱根>] [--include-settled]  # 图 → claims 信封
```

完整链路（全部只读棋谱，只有 `--out` 那一步写文件）：

```bash
npm run claims:from-graph -- --out tmp/claims.jsonl   # 待搬运的悬空边 → 信封
npm run reconcile:claims -- --claims tmp/claims.jsonl  # 信封 → 逐字回指校验
```

辅助：

```bash
npm run names            # 打印封闭集（由 contract/names.mjs 生成）
npm run names:write      # 重新生成 contract/closed-set.json
npm run names -- --check # 只比漂移
node scripts/wiring.mjs --root <dir> --json   # 换个根、机读输出
```

## 门禁检查什么（四段）

| 段 | 内容 | 红线 |
|---|---|---|
| A 数据扫描 | 535 局真实棋谱的节点/边与悬空四态 | 解析失败、未知版本、`residue+candidate > maxUnsettled` |
| B 契约校验 | 逐图跑 `contract/validate.mjs` | 任一节点/边不合封闭集 |
| C 封闭集漂移 | `closed-set.json` 必须等于 `names.mjs` 的投影 | 手改了 json 没改 mjs |
| D 接线扫描 | 生产文件必须有入口（从 npm 脚本与测试沿 import 传播） | 写了没人调、又不在 `contract/wiring.json` 的 `keep` 里 |

棘轮：`maxUnsettled` 与 `maxTodo` 只许降。当前 `maxUnsettled=9`、`maxTodo=4`。

## 今天这台机器的实数（2026-12-20）

- 图侧：**535 局 / 79,277 节点 / 88,184 边**，`residue=3`、`candidate=6`、`live-unsettled=0`、`from-broken=0`。
- 记忆侧：**未安装**（没有 profile 声明 `dsh-gokifu-longmemory`，`~/.dsh/memory-context` 不存在），
  所以 `claims` 是 `null` 而不是 0。
- 两侧扫图根：**MATCH**（都是 `DSH_HOME/chess-context`）。

## claim 侧对账（`reconcile:claims`）

输入是本仓定义的**导出信封** `claims.jsonl`（一行一个 claim，字段取自长记忆仓的数据契约，**不是**它的原生存储格式）。
四类判据，每条都能红：

| 判据 | 规则 |
|---|---|
| 结构 | `validateClaim`：必填字段、kind 封闭集、support 非空 |
| episode | `ep-<sid8>`（去 `session-` 前缀取前 8 位）在 `sessions/` 里唯一命中；0 个或 >1 个都算失败 |
| seq / quote | `seq` 必须在图的节点 seq 集合里；`quote` 必须是图内文本（节点 text、边 action / errorSnippet / verify.summary）的**逐字子串** |
| 重复 | 同一 `(episode, seq, quote)` 出现两次 = 同一事实重复入馆 |

样本：`contract/fixtures/claims/valid.jsonl`（2 条真实引文）与 `bad.jsonl`（1 条合法 + 4 类缺陷 + 1 条越界 kind）。

**生产者**：`claims:from-graph` 把 `classifyDangling` 判为 `residue`/`candidate` 的边导成 claim：
`episode=ep-<sid8>`、`seq` 取该边源节点的 seq（根边退到 `to` 节点）、`quote` 取
`errorSnippet → verify.summary → action` 第一个非空值（逐字）。
`scopeKey` 写 `w:<unknown>`：图里的 `cwd` 是 profile 目录，不是工作区，不能拿来冒充。

## 边界

- 只读：`gate` / `reconcile` / `reconcile:claims` 不写棋谱、不建记忆库、不动配置。
- 不依赖另一个仓：`contract/classify.mjs` 是从 compact **移植**的判据，不是 import。
- 契约的枚举只有一个来源：`contract/names.mjs`；`schema.json` 用 `$ref` 引用，不复制。

## 下一步（下一 run）

原设计里的 B2–B5 要改 `dsh-GOkifu-compact` 与 `dsh-GOkifu-longmemory` 两个仓，超出本仓写面，已在本轮台账里标为 dropped。
执行记录与证据：`docs/caption/wiring-gate.md`；设计与排序：`docs/design/01`–`03`。