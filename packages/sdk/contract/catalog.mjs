/**
 * contract/catalog.mjs —— 设置页要显示的"算法目录"（与 UI 解耦的纯函数）。
 *
 * 形状（顺序就是页面顺序）：
 *   sections[0] = { kind:"compression", title:"压缩算法", algorithms:[…] }   ← 上面
 *   sections[1] = { kind:"memory",      title:"记忆算法", algorithms:[…] }   ← 下面
 *
 * 每个算法条目：
 *   { id, version, title, summary, description, bestFor[], deterministic, usesModel, lossless?,
 *     lifecycle:{stage,since,replacedBy,removeAfter,note}, tags[], avoidFor[],
 *     recommendation: null | { kind, id, title, text } }
 *
 * 推荐规则（用户要求）：**只有成套匹配的才推荐** —— 即描述符里写了 `pairedWith`，且对方 kind 的注册表里
 * 真的有这个 id。普通算法（没写 pairedWith）`recommendation` 就是 null，页面只介绍它擅长什么。
 * 对方不存在时不伪造推荐，记进 warnings（provider/pair-unresolved）。
 */
import { DEFAULT_AUTO_POLICY, effectivePressureThreshold } from "./auto.mjs";
import { defaultSelection, resolveSelection } from "./selection.mjs";
import { validate } from "./validate.mjs";
import { COMPRESSION_SESSION_METHODS, MEMORY_SESSION_METHODS } from "./provider.mjs";

const OPPOSITE = { compression: "memory", memory: "compression" };
const KIND_TITLES = { compression: "压缩算法", memory: "记忆算法", extraction: "记忆提取" };

/**
 * @param {any} registry
 * @param {{selection?: any}} [opts]
 */
export function buildCatalog(registry, { selection = null } = {}) {
  /** @type {{code:string, message:string}[]} */
  const warnings = [];
  /** @param {"compression"|"memory"} kind @param {any} d */
  const describe = (kind, d) => {
    /** @type {null | {kind:string, id:string, title:string, text:string}} */
    let recommendation = null;
    if (d.pairedWith) {
      const other = registry.get(OPPOSITE[kind], d.pairedWith);
      if (other) {
        recommendation = {
          kind: OPPOSITE[kind],
          id: other.id,
          title: other.title,
          text: `推荐搭配：${other.title}（${other.id}）`,
        };
      } else {
        warnings.push({ code: "provider/pair-unresolved", message: `${kind} "${d.id}" 的 pairedWith="${d.pairedWith}" 在 ${OPPOSITE[kind]} 里不存在` });
      }
    }
    const entry = {
      id: d.id,
      version: d.version,
      title: d.title,
      summary: d.summary ?? "",
      description: d.description ?? "",
      bestFor: Array.isArray(d.bestFor) ? [...d.bestFor] : [],
      lifecycle: d.lifecycle && typeof d.lifecycle === "object"
        ? {
            stage: d.lifecycle.stage,
            since: d.lifecycle.since ?? null,
            replacedBy: d.lifecycle.replacedBy ?? null,
            removeAfter: d.lifecycle.removeAfter ?? null,
            note: d.lifecycle.note ?? null,
          }
        : { stage: "stable", since: null, replacedBy: null, removeAfter: null, note: null },
      tags: Array.isArray(d.tags) ? [...d.tags] : [],
      avoidFor: Array.isArray(d.avoidFor) ? [...d.avoidFor] : [],
      deterministic: d.deterministic,
      usesModel: d.usesModel,
      ...(d.lossless !== undefined ? { lossless: d.lossless } : {}),
      recommendation,
      // v1.10：每算法可调参数的 schema（页面按它生成表单；没有就是空数组）。
      settings: Array.isArray(d.settings)
        ? d.settings.map((f) => ({ ...f, ...(Array.isArray(f.options) ? { options: f.options.map((o) => ({ ...o })) } : {}) }))
        : [],
      // 能力形态（v2.1）：对象会话 provider 暴露 createSession；设置页据此展示生命周期能力。
      // 注意：这里列出的是契约允许的能力面，provider 实际实现哪些可选钩子由它的会话对象决定。
      session: typeof d.createSession === "function" && kind !== "extraction"
        ? {
            form: "object",
            required: [...(kind === "compression" ? COMPRESSION_SESSION_METHODS : MEMORY_SESSION_METHODS).required],
            optional: [...(kind === "compression" ? COMPRESSION_SESSION_METHODS : MEMORY_SESSION_METHODS).optional],
          }
        : { form: "function" },
    };
    // 自动触发阀位（只对压缩算法有意义）：算法自带优先，否则默认 0.35。
    if (kind === "compression") {
      const eff = effectivePressureThreshold(DEFAULT_AUTO_POLICY, d);
      entry.autoTrigger = { pressureThreshold: eff.pressureThreshold, source: eff.source };
      // v1.6-b：保证保留的角色类（没有就是空数组）
      entry.guarantees = Array.isArray(d.guarantees) ? [...d.guarantees] : [];
      // v1.6-c：输出形态（缺省 extractive）
      entry.mode = d.mode === "generative" ? "generative" : "extractive";
    }
    return entry;
  };

  const sections = ["compression", "memory", "extraction"].map((kind) => ({
    kind,
    title: KIND_TITLES[kind],
    algorithms: registry.list(kind).map((d) => describe(kind, d)),
  }));

  // 当前选择如果落在 deprecated / retired 上，目录层直接给出迁移提示（UI 与 API 共用）。
  if (selection && typeof selection === "object") {
    for (const kind of ["compression", "memory", "extraction"]) {
      const id = selection[kind];
      if (typeof id !== "string" || id === "") continue;
      const d = registry.get?.(kind, id);
      const stage = d?.lifecycle?.stage ?? "stable";
      if (stage === "deprecated") {
        warnings.push({
          code: "selection/deprecated",
          kind,
          id,
          replacedBy: d?.lifecycle?.replacedBy ?? null,
          message: `${kind} "${id}" 已弃用${d?.lifecycle?.replacedBy ? `，建议迁移到 ${d.lifecycle.replacedBy}` : ""}`,
        });
      } else if (stage === "retired") {
        warnings.push({
          code: "selection/retired",
          kind,
          id,
          replacedBy: d?.lifecycle?.replacedBy ?? null,
          message: `${kind} "${id}" 已退役${d?.lifecycle?.replacedBy ? `，请迁移到 ${d.lifecycle.replacedBy}` : ""}`,
        });
      }
    }
  }

  let fallback = { compression: null, memory: null };
  try {
    fallback = { ...defaultSelection(registry) };
  } catch {
    /* 注册表某一类为空（部分注册的宿主）：目录照出，默认留空，由调用方决定 */
  }
  return {
    sections,
    defaultSelection: fallback,
    selection: selection ?? null,
    warnings,
  };
}

/**
 * 已保存的选择能不能用：能用用保存的，不能用退回默认（并告诉调用方 saved:false）。
 * @param {any} registry
 * @param {unknown} selection
 */
export function effectiveSelection(registry, selection) {
  const fallback = { ...defaultSelection(registry) };
  const fallbackOut = { selection: fallback, saved: false, warnings: [] };
  if (!selection) return fallbackOut;
  if (!validate("selection", selection).ok) return fallbackOut;
  try {
    resolveSelection(selection, registry);
    const out = { compression: selection.compression, memory: selection.memory };
    if (Object.prototype.hasOwnProperty.call(selection, "extraction")) {
      // v1.8：显式写了 extraction —— 有 id 用它；null / "" = 用户明确选「不提取（关闭记忆写入）」
      if (typeof selection.extraction === "string" && selection.extraction !== "") out.extraction = selection.extraction;
    } else if (typeof fallback.extraction === "string") {
      // 老配置只有两字段（v1.7 之前保存的）→ 补默认的提取器（默认 UCE，自动写入开箱即用）
      out.extraction = fallback.extraction;
    }
    const warnings = [];
    let saved = true;
    for (const kind of ["compression", "memory", "extraction"]) {
      const id = out[kind];
      if (typeof id !== "string" || id === "") continue;
      const d = registry.get?.(kind, id);
      const stage = d?.lifecycle?.stage ?? "stable";
      if (stage === "deprecated") {
        warnings.push({ code: "selection/deprecated", kind, id, replacedBy: d?.lifecycle?.replacedBy ?? null, message: `${kind} "${id}" 已弃用` });
      } else if (stage === "retired") {
        warnings.push({ code: "selection/retired", kind, id, replacedBy: d?.lifecycle?.replacedBy ?? null, message: `${kind} "${id}" 已退役` });
        const replacement = d?.lifecycle?.replacedBy;
        if (typeof replacement === "string" && replacement !== "" && registry.get?.(kind, replacement)) {
          out[kind] = replacement;
          saved = false;
          warnings.push({ code: "selection/migrated", kind, from: id, to: replacement, message: `${kind} "${id}" 已自动迁移到 ${replacement}` });
        }
      }
    }
    return { selection: out, saved, ...(warnings.length > 0 ? { warnings } : {}) };
  } catch {
    return fallbackOut;
  }
}
