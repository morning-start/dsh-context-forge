# Caption: 记忆侧真实 claim 与日志级回指（第四轮）

- Task: 用长记忆仓**未改动**的 `scripts/archive.mjs` 在临时目录建一个小库（1 局），
  观察真实 claim 记录，把 `claims.jsonl` 信封接到真实生产者上；
  并按真实数据修正回指判据——`support.seq` 是**会话事件 seq**，`support.quote` 要拿**会话日志**校，不是图。
- Criteria:
  - C1 临时 store（不入用户 `~/.dsh/memory-context`）里能看到真实 claim；导出脚本 `claims:from-store`
    产出信封，`scopeKey` 是真实工作区（不是 `w:<unknown>`）。
  - C2 回指判据改为日志级：`seq` ∈ 事件 seq；`quote` ⊆ 该事件文本（ANSI 去除 + 空白折叠后）。
    新错误码 `claim/log-missing` 登记进封闭集；旧夹具补日志夹具后仍全绿。
  - C3 真实 8 条 claim 的复核结果如实报告：**通过多少、失败多少、失败是哪两条、为什么**（不许调宽判据凑绿）。
  - C4 `npm test` 全绿；`npm run gate` 仍 PASS（棘轮不动）；被推翻的 `claims:from-graph` 退役并写明。
  - C5 台账闭合；两个插件的仓**一个字节都没改**（本轮只读地跑了它们的 archive 脚本）。
- Gate: `npm test && npm run gate && npm run reconcile:claims -- --claims <导出的 jsonl>`
- Flow: changing code
- Approved: 「继续」。写面仍只到本仓：本轮不安装插件、不写 profile、不改 `~/.dsh/memory-context`。

## 方案

**做什么**

1. `contract/session-log.mjs`：多帧 zstd 读取（`zlib.zstdDecompressSync` 只解首帧，必须逐帧定位——
   从 `longmemory:src/rooms/logread.mjs:79-136` 移植最小实现）+ 事件文本提取 + 归一化。
   **语义以真实 claim 为准**：`user/message` 的文本在 `data.content`，`tool/result` 在 `data.message.content`；
   `clipQuote` 的规则是去 ANSI → `\s+` 折成单空格 → trim（`longmemory:src/rooms/claim.mjs:155-159`）。
2. `contract/claims.mjs`：episode → 会话目录 → 找日志（夹具原地，真机 `<DSH_HOME>/sessions/<scope>/<sid>/`）；
   `seq` 必须在事件 seq 集合里；`quote` 归一化后必须是该事件文本的子串；缺日志报 `claim/log-missing`。
3. `scripts/claims-from-store.mjs`：读 `<store>/claims/*.json` → 信封（只取 `id/kind/scopeKey/support` 四字段）。
4. 夹具：给 3 个夹具会话生成 `session.v4.jsonl.zstd`（内容由夹具节点 text 投影，标注为合成）；
   `valid.jsonl` / `bad.jsonl` 按日志规则重写。
5. 退役 `claims:from-graph`：它的 `quote` 取自边文本（action/verify.summary），不是消息原文——
   真实 claim 证明这假设是错的。删脚本、删 npm script、删对应用例，README 与台账记录原因。

**不做什么**：不改长记忆仓的 `claim.mjs`（那两条问题引文是它的发现，不是本仓的修法）；
不往 `~/.dsh/memory-context` 写库；不安装插件。

## Plan

- [ ] 1. 侦察：临时 store、真实 claim 字段、回指语义（日志事件 seq / 空白归一化 / ANSI） | check: 条目 1 | deps: 0
- [x] 2. `contract/session-log.mjs`：帧扫描 + 解码 + 事件文本 + 归一化 | check: `node --test test/session-log.test.mjs` | deps: 1
- [x] 3. `contract/claims.mjs` 改日志级；`claim/log-missing` 登记 | check: `node --test test/claims.test.mjs` | deps: 2
- [x] 4. 日志夹具 + 重写 `valid.jsonl` / `bad.jsonl` | check: 同上 | deps: 3
- [x] 5. `scripts/claims-from-store.mjs` + `npm run claims:from-store` | check: 真实 8 条导出 | deps: 3
- [x] 6. 真实闭环：8 条 → 复核；如实记录通过/失败 | check: 条目 6 | deps: 4,5
- [x] 7. 退役 `claims:from-graph`；测试/README/闭合 | check: `npm test && npm run gate` | deps: 6

## Entries

## 1. 侦察

- Saw: `node scripts/archive.mjs --root ~/.dsh --store <临时目录> --session 02cd0466` 370 ms 建出 1 局 / 8 条 claim
  （preference 4、antipattern 4）。claim 记录字段：`id, kind, scopeKey, support[{episode,seq,quote,occurredAt,nodeId,edgeId}], text, state, counters, validity…`；
  `scopeKey` 是真实工作区 `w:e:/Bireturn/dsh-bireturn-worker`。
  **用图当判据时 8 条只过 4 条**：6 条 `seq` 不在节点 seq 集合里，3 条 `quote` 不在图文本里。
  去日志里看：`support.seq` = **会话事件 seq**（如 104 是 `tool/result`，67 是 `tool/result`，14 是 `user/message`）；
  `quote` 是事件消息文本的**归一化子串**（空白折叠 + 去 ANSI，`clipQuote`，`longmemory:claim.mjs:155-159`）。
  日志是拼接 zstd：218 帧 / 415 事件 / 0 坏行。
  逐条按"归一化后子串"复核：**6 过 2 不过**——两条不过都是真实 claim 的引文保真问题：
  `c-1e2ce346` 的引文以 `…` 结尾（显示截断污染了证据字段）；`c-ea211c7d` 的引文跳过了原文里的 `[stderr]` 标记。
  另：两个夹具会话（95bf65d4、6d901376）**没有会话日志**（491 份日志与 542 张图交集 230 局），
  所以旧夹具 claim 无法在日志级判据下存活，必须重做夹具。
- Decided: 回指判据以**日志**为准，图不再是 quote 的裁判；两条真实失败**不调宽判据**，如实报出；
  `claims:from-graph` 的 quote 取自边文本（action / verify.summary），语义错了，退役。
- Did: 只读侦察 + 在 `$TMP/lm-store-probe` 建临时库（未碰 `~/.dsh/memory-context`，未改任何插件仓）。
- Evidence: 见上；临时库 `claims/` 8 个文件、`episodes/ep-02cd0466.json`。
- Outcome: done
## 2. session-log.mjs（多帧 zstd + 事件文本 + 归一化）

- Saw: `zlib.zstdDecompressSync` 整文件只解首帧；日志是拼接帧（真实一局 218 帧）。
- Decided: 只移植 `scanFrames` + 逐帧解码 + 文本提取 + 归一化，不搬 longmemory 的错误类型；
  坏尾返回前缀 + `truncated`，坏行计数不抛；文件不存在/解不开返回 `null`（调用方报 log-missing）。
- Did: `contract/session-log.mjs`、`test/session-log.test.mjs`（7 条：归一化、两种事件形状、夹具日志、
  多帧、坏尾、坏行、查找）。
- Evidence: `npm test` → `pass 48 / fail 0`（含新 7 条）。
- Outcome: done

## 3. 回指判据改日志级

- Saw: 图当裁判 8 条只过 4；日志当裁判（空白折叠 + 去 ANSI）6 条过。差异全来自"seq 是事件 seq、quote 是消息原文"。
- Decided: `claim-reconcile` 的裁判改为会话日志：`seq ∈ 事件 seq`；`quote` 归一化后 ⊆ 该事件文本；
  找不到日志报新码 `claim/log-missing`（已登记 `ERROR_CODES`，封闭集重新生成）。
- Did: 重写 `contract/claims.mjs`；`contract/names.mjs` 加一码；`scripts/claim-reconcile.mjs` 输出加 `log-missing`。
- Evidence: 夹具运行 `valid.jsonl` → `claims=2 ok=2 result: PASS`；`bad.jsonl` → `claims=7 ok=1`，六类缺陷各一。
- Outcome: done

## 4. 日志夹具与重写 claims 夹具

- Saw: 两个夹具会话没有日志（真实世界也没有，491 日志 ∩ 542 图 = 230 局），旧的图文本引文在日志级判据下全不成立。
- Decided: 只为 `ep-cfaf2ba1` 生成合成日志（节点 n1 文本逐字投影到 seq 2995 的 `user/message`，单帧 zstd）；
  另两局**故意不补日志**，正好测 `claim/log-missing`。`valid.jsonl` 改成两条来自该节点文本的不同子串；
  `bad.jsonl` 7 行 = 1 合法 + 6 类缺陷。`PROVENANCE.md` 第 5 节写明日志夹具是合成的。
- Evidence: CLI 输出 `L7 claim/log-missing … session-95bf65d4…`；`L4 quote-unresolved` 等六条明细齐全。
- Outcome: done

## 5. claims-from-store（真实生产者）

- Saw: 真实库 `claims/*.json` 字段很多（text/state/counters/validity…），信封只要四个。
- Decided: 只读 `<store>/claims/*.json`；坏文件计数 `broken`；不给 `--out` 打印到 stdout；store 不可读 exit 1。
- Did: `scripts/claims-from-store.mjs`、`npm run claims:from-store`。
- Evidence: 临时库 → `claims=8 broken=0 kinds={"preference":4,"antipattern":4} scopes=1`；
  `scopeKey = w:e:/Bireturn/dsh-bireturn-worker`（真实工作区）。
- Outcome: done

## 6. 真实闭环（8 条：6 过，2 条真实缺陷）

- Saw: `reconcile:claims` 对导出的 8 条 → `claims=8 · ok=6`，`quote-unresolved=2`，exit 1。
- Decided: **不调宽判据凑绿**。两条失败都是长记忆仓 claim 的引文保真问题：
  · L2 `c-1e2ce346`（antipattern, seq 104 tool/result）：引文以 `…` 结尾——显示截断污染了证据字段；
    longmemory 的 `clipQuote` 注释（`claim.mjs:146-153`）明说 T67 之后不该再有省略号，实测仍在。
  · L7 `c-ea211c7d`（antipattern, seq 67 tool/result）：引文跳过了原文里的 `[stderr]` 标记
    （原文 `uv.exe\r\n[stderr]\nINFO: Could not find…`，引文是 `uv.exe INFO: Could not find…`）。
  这两条记为本仓对长记忆仓的发现，本仓不代改它的 `claim.mjs`。
- Evidence: `npm run reconcile:claims -- --claims tmp/real-claims.jsonl` → 上述 6/2，六数里只有 `quote-unresolved=2`。
- Outcome: done

## 7. 退役 from-graph，测试/README 收口，闭合

- Saw: `claims:from-graph` 的 quote 取自边文本（action / verify.summary），与真实 claim 的 quote 语义不符；留着就是第二个事实。
- Decided: 删 `scripts/claims-from-graph.mjs`、`contract/claim-candidates.mjs`、`test/claim-candidates.test.mjs` 与 npm script；
  README 写"已退役"及原因；`npm test` 与 `npm run gate` 必须仍绿。
- Did: 上述删除 + README/PROVENANCE 更新。
- Evidence: `npm test` → `tests 48 · pass 48 · fail 0`（47 − 8 + 9…见 Close 表）；`npm run gate` → `PASS · unsettled=9 (max 9) · todo=3`，
  D 段 `17 个可达 / keep 0`（没有留下"写了没接线"的孤儿）。
- Outcome: done

## Close

**Gate**（2026-12-22，本机；`reconcile:claims` 对真实导出故意是红的——那是发现，不是本仓失败）：

```
npm test                                  0 · tests 48 · pass 48 · fail 0
npm run gate                              0 · PASS · unsettled=9 (max 9) · todo=3
npm run reconcile                         0 · 判定 MATCH
npm run claims:from-store -- --store …    0 · claims=8 broken=0 scopes=1（真实工作区）
npm run reconcile:claims --claims …       1 · claims=8 · ok=6 · quote-unresolved=2
```

**Criteria**

| # | 判据 | 结果 | 证据 |
|---|---|---|---|
| C1 | 临时库真实 claim → 导出口径正确、scopeKey 真实 | ✅ | `claims=8 broken=0 kinds=preference4+antipattern4`；`w:e:/Bireturn/dsh-bireturn-worker` |
| C2 | 日志级判据 + 新码 + 夹具补日志仍全绿 | ✅ | `valid` 2/2；`bad` 6 类缺陷各一；`claim/log-missing` 已入封闭集 |
| C3 | 真实 8 条如实报告 | ✅ | 6 过 2 不过，原因写进条目 6（`…` 截断、丢 `[stderr]`） |
| C4 | 测试/闸门绿；from-graph 退役并写明 | ✅ | `pass 48 / fail 0`；gate PASS；README 有"已退役"段 |
| C5 | 台账闭合；两个插件仓零改动 | ✅ | `git -C compact status --short` 空；longmemory 只在 `$TMP` 克隆目录里跑过，未改 |

**死路 / 被推翻的假设**

1. **"quote ⊆ 图内文本"是错的**：图当裁判 4/8；日志当裁判 6/8。quote 是消息原文的归一化子串（`clipQuote`）。
2. **"seq 是节点 seq"是错的**：seq 是会话事件 seq（`tool/result` 也在其中），图的节点只覆盖 user/agent 轮。
3. **"图上能造出 claim 信封"是错的**：`claims:from-graph` 用边文本当引文，语义错位，已退役。
4. 两条真实 claim 的引文保真缺陷是**发现**，不是要绕过的红灯。

**未验证**

- 只在 1 局（8 条 claim）上验过；全库 230 局有日志可入档，未全量建库/全量复核。
- `claim/log-missing` 之外，日志里"事件存在但文本为空"（如某些 tool/result）时 quote 必然失败——本轮样本未遇到，未单独统计。
- 真正的"注入召回"仍未验：本轮只验"claim 的引文能不能回到原文"，没验"被召回后模型是否少踩坑"。
- 长记忆仓 `claim.mjs` 的两处缺陷未修（不在本仓写面内，且属它的判据）。

**Plan 怎么结束的**：7 条全 `[x]`，无 `[~]`。这一轮的真实结果是**一条红**——8 条真实 claim 里 2 条的引文对不上原文；
红的是长记忆仓的证据字段，不是本仓的判据。本仓能做的下一步只剩：把这两条发现交回它的仓。

**下一轮入口**：把 `c-1e2ce346`（`…` 截断）与 `c-ea211c7d`（丢 `[stderr]`）作为两个缺陷带回 `dsh-GOkifu-longmemory`；
修它的 `clipQuote`/errLine 抽取，再用本仓同一条命令复核——从 6/8 回到 8/8 才算修完。

- [x] 修正台账：见上。
