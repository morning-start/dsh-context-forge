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
 * v2.2：除了 file-exists precondition，还把 claim 自身的 `validity` 纳进通用判定：
 *   · type "file" —— 有 value 且无法由同名 precondition 覆盖时，按 expect 核验路径；
 *   · type "commit" / "version" 等实现特定类型 —— 调用方通过 `validators` 注入检查函数；
 *     没有 validator 时视为「无法核验」放行（沿用同一默认），绝不拿缺能力当失效理由。
 *   · 双时态失效（longmemory 的 applyTemporalInvalidation / supersedes）仍不属于本模块。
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

/** 判定一个 validity validator 的返回值：false / {ok:false} / {valid:false} 都视为失效。 */
function validatorSaysValid(result) {
  if (result === false) return false;
  if (result && typeof result === "object") {
    if (result.ok === false || result.valid === false) return false;
  }
  return true;
}

/**
 * 双时态语义有效期（v2.3）：claim.validFrom / claim.validTo（毫秒时间戳）。
 *   · validFrom 在未来 → 还没生效，不召回；
 *   · validTo 在过去 → 已过期，不召回；
 *   · 任一边缺/非数字 → 那一侧不设限（兼容旧记录）。
 * `now` 由调用方传入（召回引擎传 input.now），不读系统时钟。
 * @param {any} claim
 * @param {number} [now]
 * @returns {{ok:boolean, reason?:string}}
 */
export function temporalValidity(claim, now = Date.now()) {
  const t = Number(now);
  if (!Number.isFinite(t)) return { ok: true };
  const from = claim?.validFrom;
  if (from !== undefined && from !== null && Number.isFinite(Number(from)) && t < Number(from)) {
    return { ok: false, reason: "not-yet-valid" };
  }
  const to = claim?.validTo;
  if (to !== undefined && to !== null && Number.isFinite(Number(to)) && t > Number(to)) {
    return { ok: false, reason: "expired" };
  }
  return { ok: true };
}

/**
 * 通用 claim 有效性检查（v2.2 + v2.3）：
 *   0. 先看双时态 validFrom/validTo（now 落在区间内才有效；缺省不设限）；
 *   1. 再跑所有 file-exists precondition（方向感知）；
 *   2. 再按 claim.validity.type 走：优先用调用方注入的 validator；type=file 且未覆盖时做内置文件核验；
 *      commit/version 没有 validator 时放行。
 *
 * validator 签名：`validator(claim, { baseDir, now, validity }) → boolean | {ok?, valid?, reason?}`。
 * 抛错一律按「无法核验」放行（召回宁可多，不可因检查器坏了误杀）。
 *
 * @param {any} claim
 * @param {{baseDir?:string|null, validators?:Record<string,Function>|null, now?:number}} [opts]
 * @returns {boolean}
 */
export function checkClaimValidity(claim, { baseDir = null, validators = null, now = Date.now() } = {}) {
  if (!temporalValidity(claim, now).ok) return false;
  if (!fileExistsPreconditionOk(claim, { baseDir })) return false;
  const validity = claim?.validity;
  if (!validity || typeof validity !== "object") return true;
  const type = typeof validity.type === "string" ? validity.type : "";
  if (!type || type === "none") return true;
  const validator = validators && typeof validators[type] === "function" ? validators[type] : null;
  if (validator) {
    try {
      return validatorSaysValid(validator(claim, { baseDir, now, validity }));
    } catch {
      return true;
    }
  }
  if (type !== "file") return true; // commit/version 等：没有对应实现能力时放行
  const value = typeof validity.value === "string" ? validity.value.trim() : "";
  if (!value) return true;
  // 同名 file-exists precondition 已经由上面的 check 核过，不再重复（旧记录 expect 语义更细）。
  const pre = Array.isArray(claim?.preconditions) ? claim.preconditions : [];
  if (pre.some((p) => p && p.check === "file-exists" && typeof p.value === "string" && p.value.trim() === value)) return true;
  if (typeof baseDir !== "string" || baseDir === "") return true;
  const abs = path.isAbsolute(value) ? value : path.resolve(baseDir, value);
  let exists = false;
  try { exists = fs.existsSync(abs); } catch { exists = false; }
  const expect = String(validity.expect ?? "exists").trim().toLowerCase();
  return expect === "missing" ? !exists : exists;
}

export default { fileExistsPreconditionOk, baseDirFromScope, checkClaimValidity, temporalValidity };
