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

export default { createClock, createLogger, createNullLogger, createHostPorts, createJobBag };
