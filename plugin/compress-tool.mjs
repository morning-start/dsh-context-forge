/**
 * plugin/compress-tool.mjs —— C1：host 工具 `context_compress_now`（手动「立即压缩一次」）。
 *
 * 为什么是工具而不是设置页按钮：设置页只放设置（D-123）；手动压缩是会话里的动作。
 * 触发不看 `autoPolicy.enabled` / 压力阀 / 增长闸 / `modelAlgorithmsAllowed`（用户显式要压）；
 * 但仍走选中算法 + `attemptCompression` 的同一套：超时、validateDigest/verifyDigest、空摘要不换、净省判定、
 * 原位替换；失败不改 surface，只把结果写进每会话状态的 `lastManualOutcome`。
 * 需要宿主 `tokenMeter` 给过用量（`contextPressure`）；没有 → `{ok:false, reason:"usage-unknown"}`。
 */
export function createCompressTool({ autoPreStep } = {}) {
  return {
    name: "context_compress_now",
    description: "立即对当前会话尝试一次上下文压缩（手动触发：不看自动压缩的阈值/开关/模型开关；仍走选中的压缩算法与同一套校验，失败不改会话）。返回 {ok, reason?, algorithm, mode?, removedTokens?, digestTokens?, replacedSeqs?}。",
    parameters: { type: "object", properties: {}, required: [], additionalProperties: false },
    output: {
      schema: { type: "object" },
      render(_args, value) {
        return [{ type: "text", text: JSON.stringify(value) }];
      },
    },
    isConcurrencySafe: () => false,
    execute: async (_args, exec) => {
      try {
        const fn = autoPreStep?.compressNow;
        if (typeof fn !== "function") return { ok: false, reason: "not-available" };
        const agent = exec?.agent ?? null;
        if (!agent) return { ok: false, reason: "no-session", message: "没有当前会话" };
        return await fn({ agent });
      } catch (error) {
        return { ok: false, reason: "internal-error", error: String(error?.message ?? error) };
      }
    },
  };
}

export default { createCompressTool };
