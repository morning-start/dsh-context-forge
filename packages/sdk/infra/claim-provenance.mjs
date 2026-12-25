/**
 * infra/claim-provenance.mjs —— claim 的「由哪个算法记录」溯源字段。
 *
 * 存进 `_store.recordedBy = { algorithm, version?, at }`：`_store` 是存储簿记，
 * 不参与内容等价判断，因此不会让同内容的 claim 因算法变化而被改写成新内容。
 * 只补缺失的 recordedBy；已有溯源不覆盖（首次记录者才是来源）。
 */

/** 读出 claim 的 recordedBy（格式不合法时返回 null）。 */
export function recordedByOf(claim) {
  const value = claim?._store?.recordedBy;
  if (!value || typeof value !== "object" || typeof value.algorithm !== "string" || value.algorithm.trim() === "") return null;
  return {
    algorithm: value.algorithm.trim(),
    ...(typeof value.version === "string" || typeof value.version === "number" ? { version: value.version } : {}),
    ...(Number.isFinite(Number(value.at)) ? { at: Number(value.at) } : {}),
  };
}

/**
 * 给一批 claim 补 recordedBy；不修改入参，返回新数组。
 * @param {any[]} claims
 * @param {{algorithm:string, version?:string|number|null, at?:number}} provenance
 */
export function stampClaimProvenance(claims, { algorithm, version = null, at = Date.now() } = {}) {
  const list = Array.isArray(claims) ? claims : [];
  const id = typeof algorithm === "string" ? algorithm.trim() : "";
  if (!id) return list.slice();
  return list.map((claim) => {
    if (!claim || typeof claim !== "object") return claim;
    const existing = recordedByOf(claim);
    if (existing) return claim;
    const store = claim._store && typeof claim._store === "object" ? claim._store : {};
    return {
      ...claim,
      _store: {
        ...store,
        recordedBy: {
          algorithm: id,
          ...(typeof version === "string" || typeof version === "number" ? { version } : {}),
          ...(Number.isFinite(Number(at)) ? { at: Number(at) } : {}),
        },
      },
    };
  });
}

export default { recordedByOf, stampClaimProvenance };
