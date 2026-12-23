/**
 * plugin/claim-validity.mjs —— B2：召回前对 claim 适用条件的**机械核验**。
 *
 * 口径与 longmemory `src/rooms/inject-gate.mjs` 的 `fileExistsPreconditionOk` 一致（T35/T158）：
 *   · 只认 `preconditions[].check === "file-exists"`；`scope` 归作用域可见性、`step-range` 等一概不动；
 *   · 方向感知：`validity.expect === "missing"`（证据是"该路径不存在"）⇒ 路径**出现**才失效；
 *     `validity.expect === "exists"`（普通文件 fact）⇒ 文件**消失**才失效；
 *   · 旧记录没有 `validity.expect`：`validity.value` 等于该 precondition 的 `value` ⇒ 按 missing，否则 exists；
 *   · `value` 空/非字符串、或拿不到解析根 → 无法核验 ⇒ **放行**（不拿缺字段当失效理由）；
 *   · 相对路径按 `baseDir`（当前会话的 workspace 根）解析；绝对路径原样。
 * 任何一条 precondition 失效 ⇒ 不召回（`true` = 可用/无法核验）。
 *
 * 边界：不改 claim、不写库；双时态失效（longmemory 的 applyTemporalInvalidation / supersedes）不在本模块。
 */
import fs from "node:fs";
import path from "node:path";

/** 从 `w:<path>` scopeKey 取工作区根（解析相对路径的 baseDir）；其他 scope / 空 → null。 */
export function baseDirFromScope(scopeKey) {
  const raw = String(scopeKey ?? "");
  if (!raw.startsWith("w:")) return null;
  const p = raw.slice(2).trim();
  return p === "" ? null : p;
}

/**
 * @param {any} claim
 * @param {{baseDir?:string|null}} [opts]
 * @returns {boolean} true = 适用条件成立（或无法核验）
 */
export function fileExistsPreconditionOk(claim, { baseDir = null } = {}) {
  const pre = Array.isArray(claim?.preconditions) ? claim.preconditions : [];
  if (pre.length === 0) return true;
  const expectRaw = typeof claim?.validity?.expect === "string" ? claim.validity.expect.trim().toLowerCase() : "";
  const validityValue = String(claim?.validity?.value ?? "");
  for (const item of pre) {
    if (!item || typeof item !== "object" || item.check !== "file-exists") continue;
    const value = typeof item.value === "string" ? item.value.trim() : "";
    if (!value) continue; // 无法核验 ⇒ 放行
    if (typeof baseDir !== "string" || baseDir === "") return true; // 拿不到解析根 ⇒ 无法核验 ⇒ 放行
    const abs = path.isAbsolute(value) ? value : path.resolve(baseDir, value);
    let exists = false;
    try { exists = fs.existsSync(abs); } catch { exists = false; }
    const expect = expectRaw === "missing" || expectRaw === "exists"
      ? expectRaw
      : (validityValue && validityValue === value ? "missing" : "exists");
    if (expect === "missing" ? exists : !exists) return false;
  }
  return true;
}

export default { fileExistsPreconditionOk, baseDirFromScope };
