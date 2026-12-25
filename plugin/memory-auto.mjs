/**
 * plugin/memory-auto.mjs —— 记忆写侧自动触发的 DSH 适配器（v1.8；v1.9.13 起编排走 SDK flows）。
 *
 * 与压缩的自动触发对称，但挂在 `agent/turn-stopping`（轮次收尾；此时本轮 user/assistant 事件都已落 seq，
 * 能作为 claim.support 的 (episode, seq) 证据；`agent/pre-step` 时本轮新 user 消息还没 append、没有 seq）。
 *
 * 宿主无关的流程（计数、到点判定、游标、分批提取、写库、状态）在
 * `@morning-start/dsh-context-forge-sdk/flows/memory-auto.mjs` 的 `createMemoryAutoFlow`：
 *   · preStep（agent/pre-step enter 加步）· turnStopping（加轮 → memoryDue → runOnce）
 *   · compression（自动压缩成功加压缩次数）· sessionEnd（agent/disposed 兜底）· agentCall（工具/手动）
 *   · runOnce（增量提取 + 写库 + 游标/计数）
 * 本文件只做 DSH 适配：
 *   · 读 payload.agent.session / 选中的 extraction provider（配置文件每次现读，热更新生效）；
 *   · 把流程状态映射回 `<home>/context-forge/memory-auto/<sid>.json` 的既有布局；
 *   · 写 `extract-last.json`（onResult）；提供 `memory_extract_now` 工具。
 *
 * 触发（距上次成功写入，OR）：turn ≥ afterTurns（10）/ step ≥ afterSteps（100）/ 压缩 ≥ afterCompressions（5）/
 * 墙钟 ≥ afterMinutes（0=关）；只在轮次收尾执行。失败不清零/不前移游标（下一轮再试）。
 * 任何异常吞掉 —— 自动记忆绝不弄坏会话。
 */
import fs from "node:fs";
import path from "node:path";

import { createMemoryAutoFlow, resolveMemoryPolicy } from "@morning-start/dsh-context-forge-sdk/flows/memory-auto.mjs";
import { emptyMemoryRunState } from "@morning-start/dsh-context-forge-sdk/contract/memory-auto.mjs";
import { writeClaimsToStoreWithReconcile, memoryStoreRoot } from "./memory-store.mjs";
import { lastExtractionPath } from "./extract-once.mjs";
import { readConfigObject, readStateText, statePath } from "./paths.mjs";

/** @param {string} home */
export function memoryAutoDir(home) {
  return statePath(home, "memory-auto");
}

/** 会话状态文件路径（sid 只留文件名安全字符）。 */
export function memoryAutoStatePath(home, sessionId) {
  const safe = String(sessionId ?? "unknown").replace(/[^0-9a-zA-Z._-]/g, "_").slice(0, 120) || "unknown";
  return path.join(memoryAutoDir(home), `${safe}.json`);
}

/** 每会话记忆写入状态版本（v1.9.9）：旧文件没有 version 按 1 读；别的版本 → 当空状态。 */
export const MEMORY_AUTO_STATE_VERSION = 1;

function normalizeState(raw) {
  const s = raw && typeof raw === "object" ? raw : {};
  const n = (v) => (Number.isInteger(v) && v >= 0 ? v : 0);
  return {
    ...s,
    version: MEMORY_AUTO_STATE_VERSION,
    lastSeq: Number.isInteger(s.lastSeq) ? s.lastSeq : null,
    sinceLast: { turns: n(s.sinceLast?.turns), steps: n(s.sinceLast?.steps), compressions: n(s.sinceLast?.compressions) },
    lastRunAt: Number.isFinite(s.lastRunAt) ? s.lastRunAt : null,
  };
}

/** @param {string} home @param {string} sessionId */
export function loadMemoryAutoState(home, sessionId) {
  const raw = readStateText(home, "memory-auto", `${String(sessionId ?? "unknown").replace(/[^0-9a-zA-Z._-]/g, "_").slice(0, 120) || "unknown"}.json`);
  if (raw === null) return emptyMemoryRunState();
  try {
    const obj = JSON.parse(raw);
    if (obj?.version !== undefined && obj.version !== MEMORY_AUTO_STATE_VERSION) return emptyMemoryRunState();
    return normalizeState(obj);
  } catch {
    return emptyMemoryRunState();
  }
}

/** @param {string} home @param {string} sessionId @param {any} state */
export function saveMemoryAutoState(home, sessionId, state) {
  try {
    const file = memoryAutoStatePath(home, sessionId);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, `${JSON.stringify(normalizeState(state), null, 2)}\n`, "utf8");
    fs.renameSync(tmp, file);
    return true;
  } catch {
    return false;
  }
}

/** 读 `memoryAuto` 策略（config 里的 partial 与默认合并后校验；坏/缺 → 默认 10/100/5）。 @param {string} home */
export function readMemoryPolicy(home) {
  const cfg = readConfigObject(home);
  return resolveMemoryPolicy(cfg?.memoryAuto);
}

function writeLastExtraction(home, result) {
  try {
    const file = lastExtractionPath(home);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(result, null, 2)}\n`, "utf8");
  } catch {
    /* 写不了 last 不影响结果 */
  }
}

function sessionOf(payload) {
  const agent = payload?.agent ?? null;
  const session = agent?.session ?? null;
  const sid = String(agent?.id ?? session?.id ?? "");
  return { session, sid };
}

/** 把流程的 state 端口映射回宿主既有状态文件布局：key `memory:<sid>` → memory-auto/<sid>.json。 */
function createMemoryStatePort(home) {
  const idOf = (key) => (typeof key === "string" && key.startsWith("memory:") ? key.slice("memory:".length) : null);
  return {
    load(key) {
      const sid = idOf(key);
      if (sid === null) return null;
      try {
        return loadMemoryAutoState(home, sid);
      } catch {
        return null;
      }
    },
    save(key, value) {
      const sid = idOf(key);
      if (sid === null) return false;
      return saveMemoryAutoState(home, sid, value);
    },
    remove(key) {
      const sid = idOf(key);
      if (sid === null) return false;
      try {
        fs.rmSync(memoryAutoStatePath(home, sid), { force: true });
        return true;
      } catch {
        return false;
      }
    },
  };
}

/**
 * @param {{home:string, registry:any, now?:()=>number, writeClaims?:Function|null, createStore?:Function|null, limit?:number, env?:any}} deps
 */
export function createMemoryAuto({ home, registry, now = () => Date.now(), writeClaims = null, createStore = null, limit = 12, env = process.env, model = null } = {}) {
  const flow = createMemoryAutoFlow({
    registry,
    config: () => readConfigObject(home) ?? {},
    ports: { clock: { now }, state: createMemoryStatePort(home), model },
    limit,
    storeRoot: memoryStoreRoot(home),
    writeClaims: async (args) => {
      const storeRoot = args?.storeRoot ?? memoryStoreRoot(home);
      if (typeof writeClaims === "function") {
        return await writeClaims({ storeRoot, claims: args.claims, at: args.at });
      }
      return await writeClaimsToStoreWithReconcile({ storeRoot, claims: args.claims, at: args.at, createStore, env });
    },
    onResult: (res) => writeLastExtraction(home, res),
  });

  /** agent/pre-step 的一个独立监听器：enter 时给步数 +1（必须原样返回 decision）。 */
  const onPreStep = async (payload, next) => {
    const decision = await next();
    try {
      if (decision?.kind === "enter") {
        const { sid } = sessionOf(payload);
        if (sid) flow.preStep({ sessionId: sid });
      }
    } catch {
      /* never break the step */
    }
    return decision;
  };

  const onTurnStopping = async (payload) => {
    try {
      const { session, sid } = sessionOf(payload);
      if (!session || !sid) return;
      await flow.turnStopping({ sessionId: sid, session });
    } catch {
      /* never break turn stopping */
    }
  };

  /** 自动压缩成功 → 压缩计数 +1（由 auto-hook 的 onCompressed 调）。 */
  const onCompression = (sessionId) => {
    try {
      const sid = String(sessionId ?? "");
      if (!sid) return;
      flow.compression({ sessionId: sid });
    } catch {
      /* ignore */
    }
  };

  /** 会话结束（agent/disposed）：onSessionEnd → 无论是否到阈值都做一次增量提取（有新事件才真做事）。 */
  const onSessionEnd = async (payload) => {
    try {
      const { session, sid } = sessionOf(payload);
      if (!session || !sid) return;
      await flow.sessionEnd({ sessionId: sid, session });
    } catch {
      /* ignore */
    }
  };

  /** agent 调用的工具：立即做一次增量提取（不看阈值）。 */
  const tool = {
    name: "memory_extract_now",
    description: "立即对当前会话做一次增量记忆提取并写入记忆库（默认提取器 user-constraint-extractive）。返回 {ok, claims, accepted, written}。",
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
        const { session, sid } = sessionOf({ agent: exec?.agent });
        if (!session || !sid) return { ok: false, error: "没有当前会话" };
        return await flow.agentCall({ sessionId: sid, session });
      } catch (error) {
        return { ok: false, error: String(error?.message ?? error) };
      }
    },
  };

  const runOnce = (args = {}) => flow.runOnce(args);

  return { onPreStep, onTurnStopping, onCompression, onSessionEnd, tool, runOnce };
}

export default { createMemoryAuto, readMemoryPolicy, loadMemoryAutoState, saveMemoryAutoState, memoryAutoDir, memoryAutoStatePath };
