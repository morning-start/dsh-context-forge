/**
 * contract/scope.mjs —— 作用域（scope）唯一实现（v1.8）。
 *
 * 长期 claim 的 scopeKey 只有两层（设计 10 · S-04）：
 *   · `w:<工作区路径>` —— 工作区/项目（默认写层）。规范化：`\`→`/`、盘符小写、去尾斜杠（保留路径大小写）。
 *   · `u:<用户名>`     —— 用户/全局（跨项目的稳定偏好）。全小写；默认 `u:owner`。
 * 会话层 `s:` 不进长期 claim store（会话内的临时信息交给上下文/压缩）。
 *
 * 可见性（读侧；与 longmemory `inject-gate.isScopeVisible` 同一条规则，统一 walk 那份更严格的副本）：
 *   · 同一 scope ⇒ 可见；
 *   · `u:` 对任何 `w:` 可见（不同的 `u:` 互不可见）；
 *   · 条目 `w:<base>` 对 viewer `w:<base>/...` 可见（子看祖先）；反向不可见；
 *   · 缺 scope / 未知哨兵（w:unknown / w: / 空）⇒ 不可见（默认拒绝）。
 *
 * 本文件不依赖注册表；名字（SCOPE_KINDS）的唯一来源仍是 `names.mjs`。
 */
import { SCOPE_KINDS } from "./names.mjs";

/** 工作区路径体规范化（与 longmemory episode.normalizeWorkspace 同口径）。 */
export function normalizeScopePath(value) {
  let p = String(value ?? "").trim().replace(/\\/g, "/");
  if (p === "") return "";
  const drive = /^([A-Za-z]):(\/.*)?$/.exec(p);
  // 只小写盘符，不补斜杠：`E:`（盘符相对）与 `E:/`（盘根）是两种路径。
  if (drive) p = `${drive[1].toLowerCase()}:${drive[2] ?? ""}`;
  if (p.length > 1 && p.endsWith("/")) p = p.replace(/\/+$/, "");
  return p;
}

/** scopeKey 规范化：`w:` 只规范路径体；`u:` 全小写；没有前缀的裸路径按 w: 处理（仅便利用，校验仍要求前缀）。 */
export function normalizeScopeKey(scopeKey) {
  const raw = String(scopeKey ?? "").trim();
  if (raw === "") return "";
  if (/^u:/i.test(raw)) return `u:${raw.slice(2).toLowerCase()}`;
  if (/^w:/i.test(raw)) return `w:${normalizeScopePath(raw.slice(2))}`;
  return `w:${normalizeScopePath(raw)}`;
}

/** 未知哨兵（拿不到工作区时的占位）：w:unknown / w:<unknown> / w: / 空。 */
export function isUnknownScope(scopeKey) {
  const n = normalizeScopeKey(String(scopeKey ?? "").trim());
  return n === "" || n === "w:unknown" || n === "w:<unknown>" || n === "w:" || n === "u:";
}

/**
 * 把 scopeKey 解析成 { kind, value }。只接受 `w:` / `u:` 前缀（v1.8 校验口径）。
 * @param {unknown} scopeKey
 * @returns {{ok:true, kind:"workspace"|"user", value:string, scopeKey:string} | {ok:false, reason:string}}
 */
export function parseScopeKey(scopeKey) {
  const raw = String(scopeKey ?? "").trim();
  if (/^u:/i.test(raw)) {
    const value = raw.slice(2).trim().toLowerCase();
    if (value === "") return { ok: false, reason: "scopeKey u: needs a user name" };
    return { ok: true, kind: "user", value, scopeKey: `u:${value}` };
  }
  if (/^w:/i.test(raw)) {
    const value = normalizeScopePath(raw.slice(2));
    if (value === "" || isUnknownScope(`w:${value}`)) return { ok: false, reason: "scopeKey w: needs a workspace path" };
    return { ok: true, kind: "workspace", value, scopeKey: `w:${value}` };
  }
  return { ok: false, reason: "scopeKey must start with w: (workspace) or u: (user)" };
}

/** 条目作用域 entryScope 对 viewer 的当前作用域 viewerScope 是否可见。 */
export function isScopeVisible(entryScope, viewerScope) {
  const e = parseScopeKey(entryScope);
  const v = parseScopeKey(viewerScope);
  if (!e.ok || !v.ok) return false;
  if (e.scopeKey === v.scopeKey) return true;
  if (e.kind === "user" && v.kind === "workspace") return true;
  if (e.kind === "workspace" && v.kind === "workspace") {
    const base = e.value;
    const leaf = v.value;
    return leaf.startsWith(`${base}/`);
  }
  return false;
}

/** 规范化后的两个 scope 是否同一作用域。 */
export function sameScope(a, b) {
  const x = parseScopeKey(a);
  const y = parseScopeKey(b);
  return x.ok && y.ok && x.scopeKey === y.scopeKey;
}

/** 由工作区路径造 scopeKey（拿不到 → ''）。 */
export function workspaceScopeKey(cwd) {
  const p = normalizeScopePath(cwd);
  return p === "" || isUnknownScope(`w:${p}`) ? "" : `w:${p}`;
}

/** 由用户名造 scopeKey（空 → u:owner，与 longmemory 默认 user 一致）。 */
export function userScopeKey(user) {
  const u = String(user ?? "").trim().toLowerCase();
  return `u:${u === "" ? "owner" : u}`;
}

export { SCOPE_KINDS };
