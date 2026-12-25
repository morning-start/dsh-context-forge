/**
 * ports —— 核心（flows/engine）与宿主之间只认的端口形状 + 最小默认实现。
 *
 * 这里的端口都是**结构化对象**（不依赖 instanceof / 同一份模块缓存），第三方可注入自己的：
 *
 *   ClockPort    { now() → number }
 *   LoggerPort   { debug/info/warn/error(message, meta?) }
 *   StatePort    { load(key) → any|null, save(key, value), remove?(key), keys?() }
 *   ClaimStorePort { read() → {ok, claims, total}, write(claims, {at}) → {ok, written, ...}, verify?() }
 *   ModelPort    { invoke(input) → Promise<string|{text, usage?, raw?}> }
 *                  生成式压缩 / 模型提取等算法的统一模型入口；SDK 不实现具体模型调用
 *   EmbeddingPort { embed(texts, opts?) → Promise<number[][]|{vectors}> }
 *   RerankPort   { rerank({query, documents, topK?, ...}) → Promise<{results:[{index,score}]}|Array> }
 *   HostPorts    { clock, logger, state, store, protocols?, claimValidity?, model?, embedding?, rerank?, session? }
 *                model 可以是单端口，也可以是按角色分的 { compression?, memory? }；
 *                SDK 用 modelPortFor(ports, role) 取对应端口（extraction 归 memory 角色）
 *   ProtocolPort { get(kind, key?) → any|null, list(kind) → any[], set(kind, value) → boolean }
 *                  roots / settled / budget 三个协同协议的持久化端口（默认走 state 的 cap: 空间）
 *   ClaimValidityPort { check(claim, ctx) → boolean|{ok,valid,reason?} }
 *                  召回前的 claim 有效性判定（默认由 infra/claim-validity 做 file-exists；
 *                  commit/version 等由调用方注入）
 *   JobsPort     { after(ms, fn) → handle, every(ms, fn) → handle, cancel(handle) → boolean,
 *                  clear() → number, pending() → number }   （会话级后台任务，dispose 时统一清理）
 *
 * 默认实现：clock = Date.now；logger = 静默；state = 内存（infra/state-store）；
 * 文件版用 `createFileStateStore`，claim store 用 `createClaimStorePort`（infra）。
 * 不读 DSH、不读环境变量、import 无副作用。
 */
import { createMemoryStateStore } from "../infra/state-store.mjs";

/**
 * @typedef {{now:()=>number}} ClockPort
 * @typedef {{debug:Function, info:Function, warn:Function, error:Function}} LoggerPort
 * @typedef {{load:(key:string)=>any, save:(key:string,value:any)=>any, remove?:(key:string)=>boolean, keys?:()=>string[]}} StatePort
 * @typedef {{read:()=>any, write:(claims:any[], opts?:{at?:number})=>any, verify?:()=>any}} ClaimStorePort
 * @typedef {{invoke:(input:any)=>Promise<any>|any}} ModelPort
 * @typedef {{embed:(texts:string[], opts?:any)=>Promise<any>|any}} EmbeddingPort
 * @typedef {{rerank:(input:any)=>Promise<any>|any}} RerankPort
 * @typedef {{clock?:ClockPort, logger?:LoggerPort, state?:StatePort, store?:ClaimStorePort|null,
 *            protocols?:{get:Function,list:Function,set:Function}|null,
 *            claimValidity?:Function|{check:Function}|null,
 *            model?:ModelPort|null, embedding?:EmbeddingPort|null, rerank?:RerankPort|null,
 *            session?:any}} HostPorts
 */

/**
 * @param {{now?:()=>number}} [input]
 * @returns {ClockPort}
 */
export function createClock({ now = () => Date.now() } = {}) {
  return Object.freeze({ now: () => now() });
}

/**
 * @param {{sink?:{debug?:Function,info?:Function,warn?:Function,error?:Function}|null, prefix?:string}} [input]
 * @returns {LoggerPort}
 */
export function createLogger({ sink = console, prefix = "[context-forge]" } = {}) {
  const write = (level) => (message, meta) => {
    try {
      const fn = sink?.[level];
      if (typeof fn !== "function") return;
      if (meta === undefined) fn.call(sink, `${prefix} ${message}`);
      else fn.call(sink, `${prefix} ${message}`, meta);
    } catch {
      /* 日志永远不许影响流程 */
    }
  };
  return Object.freeze({ debug: write("debug"), info: write("info"), warn: write("warn"), error: write("error") });
}

/** 默认 logger：什么都不做。 @returns {LoggerPort} */
export function createNullLogger() {
  const noop = () => {};
  return Object.freeze({ debug: noop, info: noop, warn: noop, error: noop });
}

/** protocols 在 StatePort 里的键：整类一个对象（roots 单例；settled/budget 是 map）。 */
export const PROTOCOL_STATE_KEYS = Object.freeze({
  roots: "cap:protocol:roots:all",
  settled: "cap:protocol:settled:all",
  budget: "cap:protocol:budget:all",
});

function protocolMap(state, kind) {
  const value = state.load(PROTOCOL_STATE_KEYS[kind]);
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

/**
 * roots / settled / budget 的默认 ProtocolPort：状态落在 StatePort 的 `cap:protocol:*` 空间。
 * 值本身不在这里校验（由 SessionContext.protocols 用 contract/protocols.mjs 校验）；
 * 端口只负责按 kind 存取与枚举，便于第三方替换成文件/数据库/旧插件协议文件。
 * @param {{state?:StatePort|null}} [input]
 */
export function createProtocolStore({ state = null } = {}) {
  const statePort = state && typeof state.load === "function" && typeof state.save === "function"
    ? state
    : createMemoryStateStore();
  function readRoots() {
    const value = statePort.load(PROTOCOL_STATE_KEYS.roots);
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  }
  return Object.freeze({
    get(kind, key = null) {
      if (kind === "roots") return readRoots();
      if (kind === "settled" || kind === "budget") {
        if (typeof key !== "string" || key === "") return null;
        const map = protocolMap(statePort, kind);
        return Object.prototype.hasOwnProperty.call(map, key) ? map[key] : null;
      }
      return null;
    },
    list(kind) {
      if (kind === "roots") {
        const value = readRoots();
        return value ? [value] : [];
      }
      if (kind === "settled" || kind === "budget") return Object.values(protocolMap(statePort, kind)).filter((v) => v && typeof v === "object");
      return [];
    },
    set(kind, value) {
      if (kind === "roots") {
        const saved = statePort.save(PROTOCOL_STATE_KEYS.roots, value);
        return saved !== false && saved !== null && saved !== undefined;
      }
      if (kind === "settled" || kind === "budget") {
        const key = kind === "settled" ? String(value?.edgeId ?? "") : String(value?.owner ?? "");
        if (key === "") return false;
        const map = { ...protocolMap(statePort, kind), [key]: value };
        const saved = statePort.save(PROTOCOL_STATE_KEYS[kind], map);
        return saved !== false && saved !== null && saved !== undefined;
      }
      return false;
    },
  });
}

/**
 * 把注入的 HostPorts 补齐成完整形状：缺的用默认（内存状态、静默日志、系统时钟）。
 * @param {HostPorts} [input]
 */
export function createHostPorts({ clock = null, logger = null, state = null, store = null, protocols = null, claimValidity = null, model = null, embedding = null, rerank = null, session = null, ...rest } = {}) {
  const statePort = state && typeof state.load === "function" && typeof state.save === "function" ? state : createMemoryStateStore();
  return Object.freeze({
    ...rest,
    clock: clock && typeof clock.now === "function" ? clock : createClock(),
    logger: logger && typeof logger.error === "function" ? logger : createNullLogger(),
    state: statePort,
    store: store ?? null,
    protocols: protocols && typeof protocols.get === "function" && typeof protocols.set === "function"
      ? protocols
      : createProtocolStore({ state: statePort }),
    claimValidity: claimValidity ?? null,
    model: model ?? null,
    embedding: embedding ?? null,
    rerank: rerank ?? null,
    session: session ?? null,
  });
}

/**
 * 取某个角色的模型端口：
 *   - 旧式单端口（带 invoke）→ 所有角色共用；
 *   - 角色表（{ compression: port, memory: port }）→ 按角色取；
 *   - extraction 归入 memory 角色；缺失时返回 null（模型调用方自行处理“没有模型”）。
 * @param {any} ports
 * @param {"compression"|"memory"|"extraction"} role
 */
export function modelPortFor(ports, role = "compression") {
  const model = ports?.model ?? ports ?? null;
  if (!model) return null;
  if (typeof model.invoke === "function") return model;
  const key = role === "memory" || role === "extraction" ? "memory" : "compression";
  return model[key] && typeof model[key].invoke === "function" ? model[key] : null;
}

/**
 * 造一个会话级后台任务袋（JobsPort）：登记 setTimeout / setInterval，dispose 时统一清理。
 * 回调里的异常被吞掉并 warn（定时任务绝不许打断宿主）；`timers` 可注入（测试用假定时器）。
 * @param {{logger?:any, timers?:{setTimeout?:Function, clearTimeout?:Function, setInterval?:Function, clearInterval?:Function}|null}} [input]
 */
export function createJobBag({ logger = null, timers = null } = {}) {
  const setTimeoutFn = timers?.setTimeout ?? setTimeout;
  const clearTimeoutFn = timers?.clearTimeout ?? clearTimeout;
  const setIntervalFn = timers?.setInterval ?? setInterval;
  const clearIntervalFn = timers?.clearInterval ?? clearInterval;
  /** @type {Map<number, {handle:any, interval:boolean}>} */
  const bag = new Map();
  let seq = 0;
  const run = (fn) => {
    try {
      fn();
    } catch (error) {
      try { logger?.warn?.(`job failed: ${String(error?.message ?? error)}`); } catch { /* ignore */ }
    }
  };
  const drop = (id) => {
    const t = bag.get(id);
    if (!t) return false;
    bag.delete(id);
    try { (t.interval ? clearIntervalFn : clearTimeoutFn)(t.handle); } catch { /* ignore */ }
    return true;
  };
  return Object.freeze({
    after(ms, fn) {
      const id = ++seq;
      const handle = setTimeoutFn(() => {
        bag.delete(id);
        run(fn);
      }, Math.max(0, Number(ms) || 0));
      bag.set(id, { handle, interval: false });
      return id;
    },
    every(ms, fn) {
      const id = ++seq;
      const handle = setIntervalFn(() => run(fn), Math.max(1, Number(ms) || 1));
      bag.set(id, { handle, interval: true });
      return id;
    },
    cancel(id) {
      return drop(id);
    },
    clear() {
      let count = 0;
      for (const id of [...bag.keys()]) if (drop(id)) count += 1;
      return count;
    },
    pending() {
      return bag.size;
    },
  });
}

export default { createClock, createLogger, createNullLogger, createHostPorts, modelPortFor, createProtocolStore, createJobBag, PROTOCOL_STATE_KEYS };
