# 11 · 项目改名：dsh-context-forge

- 日期：2026-12-23
- 决定（用户原话）：「项目改成 dsh-context-forge（文件夹不改），包改成 @morning-start/dsh-context-forge 。」
- 状态：已落地（见台账 `docs/caption/rename-context-forge.md`）

## 为什么

v1.8 之后这个仓已经不只是「压缩 ↔ 记忆的接线层」，而是带契约、内置算法、设置页、自动压缩 / 自动写入的**上下文层**。
原来的三个名词 `dsh-compress-memory-container` 太长、`container` 容易被读成 Docker 容器，也没体现它是「上下文」的一件事：
压缩（会话内工作上下文）+ 记忆（跨会话长期上下文：写入 / 召回）。新名字用上位词 **context**：

- 项目名 / 显示名：`dsh-context-forge`（中文可叫「上下文工坊」）
- npm 包名：`@morning-start/dsh-context-forge`
- 仓库目录名：**不改**，仍是 `dsh-compress-memory-container`（本地文件夹）

## 命名映射（唯一真源）

| 位置 | 旧 | 新 |
|---|---|---|
| `package.json` → `name` | `dsh-compress-memory-container` | `@morning-start/dsh-context-forge` |
| `cordis.patch.yml` 行 `id` | `dsh-compress-memory-container` | `dsh-context-forge` |
| `cordis.patch.yml` 行 `name` | `dsh-compress-memory-container` | `@morning-start/dsh-context-forge` |
| Host 入口 `export const name` | `dsh-compress-memory-container` | `dsh-context-forge` |
| 客户端 `__ModuleLoader__.load({ id })` | `dsh-compress-memory-container` | `@morning-start/dsh-context-forge` |
| 设置页 `settings.section` id | `compress-memory-container` | `context-forge` |
| HTTP 接口路径 | `/compress-memory-container/api` | `/context-forge/api` |
| 配置文件 | `<DSH_HOME>/compress-memory-container.json` | `<DSH_HOME>/context-forge.json` |
| 状态目录 | `<DSH_HOME>/compress-memory-container/`（`auto/`、`memory-auto/`、`extract-last.json`） | `<DSH_HOME>/context-forge/`（子路径不变） |
| digest 的 `source.kind` | `compress-memory-container` | `dsh-context-forge` |
| 客户端 CSS 前缀 / data 属性 | `cmc-*` / `data-cmc-*` | `forge-*` / `data-forge-*` |
| `contract/schema.json` `$id` | `…/MYCF711/dsh-compress-memory-container/…` | `…/MYCF711/dsh-context-forge/…` |
| 容器包自引用（测试、longmemory） | `dsh-compress-memory-container/contract` | `@morning-start/dsh-context-forge/contract` |

所有落盘路径 / API 常量集中到新文件 `plugin/paths.mjs`；其他模块只从它取，不再各自写字符串。

## 兼容（一次性）

改名是破坏性的标识变化，但用户的沙盒 home 里已经有旧名下的配置与状态，所以读取做一次性回退：

1. **配置**：`readConfigObject(home)` 先读 `context-forge.json`，**不存在**才读 `compress-memory-container.json`；新文件存在但坏 JSON → 当没有配置（不再回退旧文件）。
   `save` 把合并后的配置写到新文件，成功后删掉旧配置文件；`reset` 新旧一起删。`readAutoPolicy` / `readSelection` / `readMemoryPolicy` / `readSavedSelection` 都走 `readConfigObject`。
2. **状态**：`auto/<sid>.json`、`memory-auto/<sid>.json`、`extract-last.json` 读时新路径不存在才回退旧目录；写入一律写新目录（旧的留在原地，不自动搬）。
3. **digest 消息**：新写的 digest 用 `source.kind = "dsh-context-forge"`；`isDigestMessage` / `hasDigestMessage` 同时认旧值 `"compress-memory-container"`，已落盘的老会话不会被当成普通消息、不会被重复压缩。
4. **不动的东西**：
   - 仓库文件夹 `dsh-compress-memory-container`（用户明确不改；测试里与路径有关的字面量保持）。
   - `docs/caption/*.md`、`docs/design/01–10` 等历史记录里的旧名（历史事实，不改写；README 顶部有改名横幅）。
   - 对外的 `compact` / `longmemory` 插件名与路径、`<DSH_HOME>/memory-context` claim store、`chess-context` sidecar、`memoryAuto` 的默认 10 轮 / 100 步 / 5 次压缩、契约版本 `1.8`（形状 / 枚举 / 错误码都没变；`source.kind` 不在闭集里）。
   - 设置页用户可见的一节标题「压缩与记忆」不变（用户找的是这两个词）。
   - `package.json` 的 `private: true` 与版本 `0.1.0` 不变（未发版）。

## 不做

- 不改 `w:` 作用域的实现、不重新生成 `closed-set.json`（没有枚举/错误码变化）。
- 不重命名长记忆仓、不搬 claim store。
- 不改 npm 发布/仓库 remote（本仓没有 remote）。

## 分批（每批一 commit，绿了才 commit）

| 批 | 内容 |
|---|---|
| 0 | 本设计 + 台账 `docs/caption/rename-context-forge.md` |
| 1 | 身份：`package.json`、`cordis.patch.yml`、`index.js`、`client.js` loader/section id、`plugin/route.mjs` API 路径、digest `source.kind`（新写新值 / 读兼容旧值）、`contract/schema.json` `$id`、相关测试 |
| 2 | 落盘路径：`plugin/paths.mjs` + `api.mjs` / `auto-hook.mjs` / `memory-auto.mjs` / `auto-state.mjs` / `extract-once.mjs` + 旧配置 / 旧状态一次性回退 + 迁移测试 |
| 3 | 客户端 CSS / data 属性 / radio name 前缀 `cmc-` → `forge-` + 客户端测试 |
| 4 | longmemory：`extraction-gate` bare import 改新包名、注释、测试；node_modules 链接换到 `@morning-start/dsh-context-forge`；跨仓提交 |
| 5 | README / `docs/contract.md` 同步 + 沙盒重新链接（新包名）实机验证 + 终验 + Close |

## 验收

- 容器 `npm test` 全绿、`npm run gate` PASS；longmemory 相关测试绿（串行全量只允许既有 `contract-snapshot` 1 fail）。
- 新测试：`test/rename.test.mjs` —— 身份常量（包名 / 行 id / loader id / section id / API 路径 / digest 新值）与旧配置 / 旧状态 / 旧 digest 的兼容回退、`save` 写新文件并删旧文件。
- 沙盒（`verify`，重新链接成新包名）：`state` 里 `catalog.contractVersion === "1.8"`、三个 section 还在、`memoryAuto` 能从旧配置文件读到 `afterTurns:1`、`lastExtraction` 能从旧目录读到；保存一次 → `context-forge.json` 出现、旧配置文件被删；新一次自动写入写进新状态目录。
