/**
 * ports —— 核心（flows/engine）与宿主之间只认的端口形状 + 最小默认实现。
 *
 * 这里的端口都是**结构化对象**（不依赖 instanceof / 同一份模块缓存），第三方可注入自己的：
 *
 *   ClockPort    { now() → number }
 *   LoggerPort   { debug/info/warn/error(message, meta?) }
 *   StatePort    { load(key) → any|null, save(key, value), remove?(key), keys?() }
 *   ClaimStorePort { read() → {ok, claims, total}, write(claims, {at}) → {ok, written, ...}, verify?() }
 *   HostPorts    { clock, logger, state, store, session? }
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
 * @typedef {{clock?:ClockPort, logger?:LoggerPort, state?:StatePort, store?:ClaimStorePort|null, session?:any}} HostPorts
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

/**
 * 把注入的 HostPorts 补齐成完整形状：缺的用默认（内存状态、静默日志、系统时钟）。
 * @param {HostPorts} [input]
 */
export function createHostPorts({ clock = null, logger = null, state = null, store = null, session = null, ...rest } = {}) {
  return Object.freeze({
    ...rest,
    clock: clock && typeof clock.now === "function" ? clock : createClock(),
    logger: logger && typeof logger.error === "function" ? logger : createNullLogger(),
    state: state && typeof state.load === "function" && typeof state.save === "function" ? state : createMemoryStateStore(),
    store: store ?? null,
    session: session ?? null,
  });
}

export default { createClock, createLogger, createNullLogger, createHostPorts };
