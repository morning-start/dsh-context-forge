/**
 * plugin/commands.mjs —— `/forge` 人类命令面（v1.9.8，设计 19 §3）。
 *
 *   /forge status            只读：配置 / 主机前提 / 记忆库 / 本会话状态
 *   /forge init [--prune]    幂等：确保状态目录 + 记忆库存在（缺 manifest 补一份）+ 报告；--prune 顺带清 >14 天没动过的会话状态
 *   /forge verify            只读：配置校验 + 记忆库 verify（含损坏明细）
 *   /forge reset-session     只重置本会话 3 个状态文件（改名 .bak-<ts>；不删 claims / 不改配置）
 *   /forge help
 *
 * 走 DSH 的 `ctx.commands`（原生 slash 命令面）：handler 直接对 agent 执行、返回文本由 UI 渲染，
 * **不进入模型上下文**。宿主没有 commands 服务（无头运行）时 registerForgeCommands 直接返回 false。
 * 所有逻辑在 plugin/lifecycle.mjs —— 命令层只解析与排版；HTTP `action:"lifecycle"` 用同一份报告。
 */
import { lifecycleReport, initLifecycle, resetSessionState, sessionGlance, pruneSessionStates } from "./lifecycle.mjs";

export const FORGE_COMMAND_NAME = "forge";
export const FORGE_SUBCOMMANDS = Object.freeze(["init", "status", "verify", "reset-session", "help"]);

const USAGE = "用法：/forge status | init [--prune] | verify | reset-session | help";

/** @param {unknown} rawInput @returns {{ok:true, subcommand:string}|{ok:false, error:string}} */
export function parseForgeCommand(rawInput) {
  const tokens = String(rawInput ?? "").trim().split(/\s+/).filter((t) => t !== "");
  if (tokens.length === 0) return { ok: true, subcommand: "help" };
  let sub = tokens[0].toLowerCase();
  if (sub === "help" || sub === "--help" || sub === "-h" || sub === "-?") return { ok: true, subcommand: "help" };
  if (sub === "reset") sub = "reset-session";
  if (!FORGE_SUBCOMMANDS.includes(sub)) return { ok: false, error: `未知的子命令「${tokens[0]}」。${USAGE}` };
  const flags = tokens.slice(1);
  if (sub === "init" && flags.length === 1 && flags[0] === "--prune") return { ok: true, subcommand: "init", prune: true };
  if (flags.length > 0) return { ok: false, error: `多余的参数「${flags.join(" ")}」。${USAGE}` };
  return { ok: true, subcommand: sub, prune: false };
}

export function helpText() {
  return [
    "Context Forge · 生命周期",
    "",
    "  /forge status           只读：配置 / 主机前提 / 记忆库 / 本会话状态",
    "  /forge init [--prune]   初始化：确保状态目录与记忆库存在（幂等，不写 claim、不改配置）；--prune 清掉 >14 天没更新的会话状态",
    "  /forge verify           只读：配置校验 + 记忆库 verify",
    "  /forge reset-session    只重置本会话的运行状态（压缩计数 / 召回去重 / 提取游标；先备份为 .bak-<ts>）",
    "  /forge help             这份帮助",
    "",
    "请求级开关与算法选择在 设置 → 上下文层 / 会话视图「压缩与记忆」里改；reset-session 不动 claims、存储、配置。",
  ].join("\n");
}

function mark(v) {
  return v === true ? "✓" : v === false ? "✗" : "—";
}

function pct(x) {
  const n = Number(x);
  return Number.isFinite(n) ? `${Math.round(n * 100)}%` : "—";
}

function recallLastText(last) {
  if (!last) return "无记录";
  if (last.ok === true) return `命中 ${Number(last.hits ?? 0)} 条`;
  if (last.skipped) return `跳过：${last.skipped}`;
  if (last.error) return `出错：${last.error}`;
  return "未命中";
}

/**
 * 把 lifecycleReport 排成文本（commands 的返回，也是人类可读的诊断）。
 * @param {any} report @param {{mode?:"status"|"init"|"verify", changed?:any, pruned?:any}} [opts]
 */
export function formatReport(report, { mode = "status", changed = null, pruned = null } = {}) {
  const lines = [];
  const title = mode === "init" ? "Context Forge · 初始化" : mode === "verify" ? "Context Forge · 校验" : "Context Forge · 状态";
  lines.push(title);
  const where = [];
  if (report.scope?.scopeKey) where.push(`工作区 ${report.scope.scopeKey}`);
  if (report.sessionId) where.push(`会话 ${report.sessionId}`);
  if (where.length > 0) lines.push(`  ${where.join(" · ")}`);

  const c = report.config ?? {};
  const f = report.features ?? {};
  const auto = c.autoPolicy ?? {};
  const mem = c.memoryAuto ?? {};
  const rec = c.recall ?? {};
  lines.push("");
  lines.push(`  自动压缩   ${f.compression?.algorithm ?? "—"} · ${auto.enabled ? "开" : "关"} · 压力阀 ${pct(auto.defaultPressureThreshold)} · 超时 ${auto.timeoutMs ?? "—"}ms`);
  lines.push(`  自动召回   ${f.recall?.algorithm ?? "—"} · ${rec.enabled ? "开" : "关"} · ${rec.budgetTokens ?? "—"} tokens / ${rec.limit ?? "—"} 条`);
  lines.push(`  记忆写入   ${f.extraction?.enabled ? (f.extraction?.provider ?? "—") : "（不提取）"} · ${mem.enabled ? "开" : "关"} · 每 ${mem.afterTurns ?? "—"} 轮 / ${mem.afterSteps ?? "—"} 步 / ${mem.afterCompressions ?? "—"} 次压缩`);

  const st = report.store ?? {};
  lines.push(`  长期记忆库 ${st.root ?? "—"}`);
  if (st.exists) {
    const states = Object.entries(st.byState ?? {}).map(([k, v]) => `${k} ${v}`).join(" / ");
    lines.push(`             claims ${st.total ?? 0}${st.broken ? ` · 坏文件 ${st.broken}` : ""} · manifest ${st.verify?.ok ? "ok" : "有问题"}${states ? ` · ${states}` : ""}${st.visible !== null && st.visible !== undefined ? ` · 本工作区可见 ${st.visible}` : ""}`);
  } else {
    lines.push("             不存在 —— 运行 /forge init 创建（空库）");
  }

  const h = report.host ?? {};
  lines.push(`  主机前提   tokenMeter ${mark(h.tokenMeter)} · hooks ${mark(h.hooks)} · tools ${mark(h.tools)}${h.tokenMeter === false ? "  ⚠ 没有 tokenMeter → 自动压缩不会触发" : ""}`);

  const problems = Array.isArray(c.problems) ? c.problems : [];
  if (problems.length > 0) {
    lines.push("");
    lines.push(`  配置问题 ${problems.length} 个（当前按默认值运行，不会自动改你的配置）：`);
    for (const p of problems) lines.push(`    ⚠ ${p.message}`);
  }

  if (mode === "verify") {
    lines.push("");
    lines.push(`  配置校验：${problems.length === 0 ? "通过" : `${problems.length} 个问题`}`);
    if (!st.exists) {
      lines.push("  记忆库校验：未创建（没有可校验的库）");
    } else if (st.verify?.ok) {
      lines.push(`  记忆库校验：通过（${st.verify.claims ?? st.total ?? 0} claims · ${st.verify.files ?? 0} files）`);
    } else {
      const errs = Array.isArray(st.verify?.errors) ? st.verify.errors : [];
      lines.push(`  记忆库校验：失败（${errs.length} 项）`);
      for (const e of errs.slice(0, 12)) lines.push(`    - [${e.code ?? "error"}] ${e.message ?? ""}`);
    }
  }

  if (mode === "init" && changed) {
    const bits = [];
    if (Array.isArray(changed.stateDirsCreated) && changed.stateDirsCreated.length > 0) bits.push(`新建状态目录 ${changed.stateDirsCreated.length} 个`);
    if (changed.storeRootCreated) bits.push("新建记忆库目录");
    if (changed.manifestCreated) bits.push("补写 manifest");
    lines.push("");
    lines.push(`  init：${bits.length > 0 ? bits.join("、") : "已就绪（无需改动）"}`);
    if (pruned) {
      lines.push(pruned.ok === false
        ? `  prune：失败 —— ${pruned.error ?? "未知错误"}`
        : `  prune：清理 ${pruned.count} 个超过 ${pruned.maxAgeDays} 天没更新过的会话状态文件（.bak-* / claims 不碰）`);
    }
  }

  if (report.session) {
    const g = sessionGlance(report);
    lines.push("");
    lines.push("  本会话");
    lines.push(`    自动压缩 ${g.compression.hasState ? `自动 ${g.compression.autoRuns} 次 · 最近判定 ${g.compression.lastReason ?? "—"} · 冷却 ${g.compression.stepsSinceLast} 步 · 连续无收益 ${g.compression.consecutiveNoBenefit}` : "还没有判定记录"}`);
    lines.push(`    自动召回 已注入 ${g.recall.injected} 条 · 最近 ${recallLastText(g.recall.last)}`);
    lines.push(`    记忆写入 ${g.extraction.hasState ? `最近判定 ${g.extraction.lastDecision ?? "—"}${g.extraction.lastResult ? ` · 上次 ok=${g.extraction.lastResult.ok} claims=${g.extraction.lastResult.claims} written=${g.extraction.lastResult.written}` : ""} · 游标 ${g.extraction.lastSeq ?? "—"}` : "还没有判定记录"}`);
  }
  return lines.join("\n");
}

/**
 * `/forge` 命令定义（导出出来便于用假 deps 单测，不需要真宿主）。
 * @param {{home:string, registry:any, ctx?:any}} deps
 */
export function createForgeCommand(deps = {}) {
  const home = deps.home;
  const registry = deps.registry;
  return {
    name: FORGE_COMMAND_NAME,
    description: "Context Forge 生命周期：status / init / verify / reset-session",
    input: { hint: "[status|init|verify|reset-session]" },
    async handler(invocation = {}) {
      const parsed = parseForgeCommand(invocation?.rawInput);
      if (!parsed.ok) return { kind: "error", text: parsed.error };
      if (parsed.subcommand === "help") return { kind: "success", text: helpText() };
      const agent = invocation?.agent ?? null;
      const session = agent?.session ?? null;
      const sessionId = agent?.id ?? session?.id ?? null;
      const runCtx = invocation?.ctx ?? deps.ctx ?? null;
      try {
        if (parsed.subcommand === "status") {
          const report = lifecycleReport({ home, registry, ctx: runCtx, session, sessionId, now: Date.now() });
          return { kind: "success", text: formatReport(report, { mode: "status" }) };
        }
        if (parsed.subcommand === "verify") {
          const report = lifecycleReport({ home, registry, ctx: runCtx, session, sessionId, now: Date.now() });
          const ok = report.config.problems.length === 0 && report.store.exists && report.store.verify?.ok === true;
          return { kind: ok ? "success" : "error", text: formatReport(report, { mode: "verify" }) };
        }
        if (parsed.subcommand === "init") {
          const out = initLifecycle({ home, registry, ctx: runCtx, session, sessionId, now: Date.now() });
          const pruned = parsed.prune ? pruneSessionStates({ home, now: Date.now() }) : null;
          const ok = out.report.config.problems.length === 0 && out.report.store.verify?.ok === true && pruned?.ok !== false;
          return { kind: ok ? "success" : "error", text: formatReport(out.report, { mode: "init", changed: out.changed, pruned }) };
        }
        // reset-session
        if (!sessionId) return { kind: "error", text: "reset-session 需要当前会话 id（没有收到 agent）。" };
        const reset = resetSessionState({ home, sessionId, now: Date.now() });
        if (!reset.ok) return { kind: "error", text: `重置失败：${reset.error}` };
        // 若该会话已有 SessionContext：走 session.reset()（清引擎状态 / 对象 provider 会话 / cap: 命名空间状态），
        // 否则只有状态文件备份这一步（无对象 provider 实例可重置）。
        let ctxSession = null;
        try {
          const cache = deps.sessionCache;
          if (cache && typeof cache.peek === "function") {
            ctxSession = cache.peek({ sessionId, ...(session ? { session } : {}) });
          }
        } catch {
          ctxSession = null;
        }
        let sessionReset = null;
        if (ctxSession && typeof ctxSession.reset === "function") {
          try {
            sessionReset = ctxSession.reset();
          } catch (error) {
            sessionReset = { error: String(error?.message ?? error) };
          }
        }
        if (sessionReset && !Array.isArray(sessionReset)) {
          return { kind: "error", text: `状态文件已处理，但会话上下文重置失败：${sessionReset.error ?? "unknown"}` };
        }
        if (reset.moved.length === 0 && !Array.isArray(sessionReset)) {
          return { kind: "success", text: `本会话（${sessionId}）没有运行状态文件，无需重置。claims / 存储 / 配置未动。` };
        }
        const kinds = [...new Set(reset.moved.map((m) => m.kind))].join(" / ");
        const lines = [`Context Forge · 已重置本会话状态（${sessionId}）`];
        if (reset.moved.length > 0) lines.push(`  已备份并移走 ${reset.moved.length} 个文件（${kinds}）→ 同目录 *.bak-<ts>`);
        else lines.push("  没有运行状态文件需要备份；已重置会话上下文");
        if (Array.isArray(sessionReset)) {
          const capCleared = sessionReset.filter((k) => typeof k === "string" && k.startsWith("cap:")).length;
          lines.push(capCleared > 0 ? `  会话上下文已重置（对象 provider 会话释放，清掉 ${capCleared} 个命名空间状态）` : "  会话上下文已重置（对象 provider 会话释放）");
        }
        lines.push("  下回合从初始状态开始（自动压缩计数 / 召回去重 / 提取游标归零）。claims、记忆库、配置未动。");
        return {
          kind: "success",
          text: lines.join("\n"),
        };
      } catch (error) {
        return { kind: "error", text: `Context Forge 出错：${String(error?.message ?? error)}` };
      }
    },
  };
}

/**
 * 在宿主有 command registry 时注册 `/forge`（可选注入；没有就跳过，插件其余部分不受影响）。
 * @param {any} ctx @param {{home:string, registry:any}} deps
 * @returns {boolean} 是否发起了 inject
 */
export function registerForgeCommands(ctx, deps = {}) {
  if (!ctx || typeof ctx.inject !== "function") return false;
  try {
    ctx.inject(["commands"], (commandCtx) => {
      const commands = commandCtx?.commands;
      if (!commands || typeof commands.register !== "function") return;
      // 注意：commandCtx 只注入了 commands —— 读其它服务（ctx.tools / ctx.tokenMeter）会被 cordis 拒绝
      // （"cannot get property ... without inject"）。所以宿主探测要用外层插件 ctx（deps.ctx），没有才退回 commandCtx。
      const cmd = createForgeCommand({ ...deps, ctx: deps.ctx ?? commandCtx });
      try {
        if (typeof commandCtx.effect === "function") {
          commandCtx.effect(() => commands.register(cmd), "context-forge: /forge command");
        } else {
          commands.register(cmd);
        }
      } catch { /* 命令面挂不上不影响其余功能 */ }
    });
    return true;
  } catch {
    return false;
  }
}

export default { FORGE_COMMAND_NAME, parseForgeCommand, helpText, formatReport, createForgeCommand, registerForgeCommands };
