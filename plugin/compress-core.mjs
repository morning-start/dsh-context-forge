/**
 * plugin/compress-core.mjs —— 宿主适配层：一次压缩尝试（自动通道 `agent/pre-step` 与手动工具共用）。
 *
 * 核心编排已下沉到 SDK 独立半 `@morning-start/dsh-context-forge-sdk/engine/compress.mjs`
 * （超时 → 校验 → covers → 幂等 → 净省 → applyReplacement）。本文件只补宿主侧的「怎么读」：
 *   · readSessionGraph(home, sessionId) —— 读该会话的棋谱 sidecar；
 *   · effectiveSettingsFor(home, "compression", algorithm) —— 读 `<home>/context-forge.json` 的每算法参数；
 *   · 默认区间规划器 planSurfaceReplacement（SDK engine/surface-range）。
 * 旧导出（runWithTimeout / COMPRESS_TIMEOUT_CODE / readSessionGraph）保持不变。
 */
import fs from "node:fs";
import path from "node:path";

import { attemptCompression as attemptCompressionEngine, runWithTimeout, COMPRESS_TIMEOUT_CODE } from "@morning-start/dsh-context-forge-sdk/engine/compress.mjs";
import { planSurfaceReplacement } from "@morning-start/dsh-context-forge-sdk/engine/surface-range.mjs";
import { safeSessionId } from "@morning-start/dsh-context-forge-sdk/infra/auto-state.mjs";
import { effectiveSettingsFor } from "@morning-start/dsh-context-forge-sdk/infra/algorithm-settings.mjs";

export { runWithTimeout, COMPRESS_TIMEOUT_CODE };

/** 读该会话的棋谱（compact 写的 sidecar）；没有就是 null（算法自己决定能不能工作）。 */
export function readSessionGraph(home, sessionId) {
  try {
    if (!home) return null;
    const file = path.join(home, "chess-context", "sessions", safeSessionId(sessionId), "graph.json");
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/**
 * 尝试对当前 surface 做一次压缩替换（不读策略、不改计数；只做算法 + 校验 + 替换）。
 * @param {{home?:string, session:any, sessionId:string, algorithm:any, events:any[], windowTokens:number,
 *          keepRecentTurns?:number, now?:()=>number, timeoutMs?:number, manual?:boolean,
 *          settings?:object, graph?:any, planReplacement?:Function, applyReplacement?:Function}} input
 */
export async function attemptCompression(input = {}) {
  const { home, ...rest } = input;
  const graph = rest.graph !== undefined ? rest.graph : readSessionGraph(home, rest.sessionId);
  const settings = rest.settings !== undefined
    ? rest.settings
    : (home ? effectiveSettingsFor(home, "compression", rest.algorithm) : {});
  return attemptCompressionEngine({
    ...rest,
    graph,
    settings,
    planReplacement: rest.planReplacement ?? planSurfaceReplacement,
  });
}

export default { attemptCompression, runWithTimeout, readSessionGraph, COMPRESS_TIMEOUT_CODE };
