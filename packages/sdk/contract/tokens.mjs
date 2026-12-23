/**
 * contract/tokens.mjs —— 本仓唯一的 token 估算口径。
 *
 * 只是估算，不是分词器：中文为主时按 3 字符 / token 计（`compact` 的热清单注释记过
 * `ceil(len/3)` 对纯中文低估约 8.8%，对真实清单低估 8.8%；这里用它做预算判断，
 * 所有输出字段都叫 `tokensEstimate`，不许当真实用量）。
 *
 * @param {unknown} text
 * @returns {number}
 */
export function estimateTokens(text) {
  const chars = [...String(text ?? "")].length;
  return chars === 0 ? 0 : Math.ceil(chars / 3);
}