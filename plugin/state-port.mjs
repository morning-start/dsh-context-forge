/**
 * plugin/state-port.mjs —— 宿主状态端口（复合 StatePort）：把 SDK 各流程的状态 key 分发回
 * 宿主既有状态文件布局；同时给对象形态 provider 的 `cap:<kind>:<id>:<sid>:<key>` 命名空间状态
 * 一个通用落盘位置（`<home>/context-forge/capability-state/<sha1(key)>.json`）。
 *
 *   auto:<sid>        → <home>/context-forge/auto/<sid>.json
 *   recall:<sid>      → <home>/context-forge/recall/<sid>.json
 *   memory:<sid>      → <home>/context-forge/memory-auto/<sid>.json
 *   cap:<kind>:<id>:<sid>:<key> → 通用 capability 状态文件
 *
 * 这个文件是 DSH 适配层的东西（路径布局属于产品），不在 SDK 里。
 */
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

import { statePath } from "./paths.mjs";
import { loadAutoState, saveAutoState, autoStatePath } from "./auto-state.mjs";
import { loadRecallState, saveRecallState, recallStatePath } from "./recall-inject.mjs";
import { loadMemoryAutoState, saveMemoryAutoState, memoryAutoStatePath } from "./memory-auto.mjs";

function capFile(home, key) {
  const hash = createHash("sha1").update(key).digest("hex");
  return path.join(statePath(home, "capability-state"), `${hash}.json`);
}

function removeFile(file) {
  try {
    if (!fs.existsSync(file)) return false;
    fs.rmSync(file, { force: true });
    return true;
  } catch {
    return false;
  }
}

/**
 * @param {{home:string}} input
 * @returns {{load:(key:string)=>any, save:(key:string,value:any)=>any, remove:(key:string)=>boolean, keys:()=>string[]}}
 */
export function createHostStatePort({ home } = {}) {
  return {
    load(key) {
      if (typeof key !== "string") return null;
      if (key.startsWith("auto:")) {
        try { return loadAutoState(home, key.slice("auto:".length)); } catch { return null; }
      }
      if (key.startsWith("recall:")) {
        try { return loadRecallState(home, key.slice("recall:".length)); } catch { return null; }
      }
      if (key.startsWith("memory:")) {
        try { return loadMemoryAutoState(home, key.slice("memory:".length)); } catch { return null; }
      }
      if (key.startsWith("cap:")) {
        try {
          const obj = JSON.parse(fs.readFileSync(capFile(home, key), "utf8"));
          return obj && obj.key === key ? obj.value : null;
        } catch {
          return null;
        }
      }
      return null;
    },
    save(key, value) {
      if (typeof key !== "string") return false;
      if (key.startsWith("auto:")) {
        try { saveAutoState(home, key.slice("auto:".length), value); return true; } catch { return false; }
      }
      if (key.startsWith("recall:")) {
        try { return saveRecallState(home, key.slice("recall:".length), value); } catch { return false; }
      }
      if (key.startsWith("memory:")) {
        try { saveMemoryAutoState(home, key.slice("memory:".length), value); return true; } catch { return false; }
      }
      if (key.startsWith("cap:")) {
        try {
          const file = capFile(home, key);
          fs.mkdirSync(path.dirname(file), { recursive: true });
          const tmp = `${file}.tmp-${process.pid}`;
          fs.writeFileSync(tmp, `${JSON.stringify({ key, value })}\n`, "utf8");
          fs.renameSync(tmp, file);
          return true;
        } catch {
          return false;
        }
      }
      return false;
    },
    remove(key) {
      if (typeof key !== "string") return false;
      if (key.startsWith("auto:")) return removeFile(autoStatePath(home, key.slice("auto:".length)));
      if (key.startsWith("recall:")) return removeFile(recallStatePath(home, key.slice("recall:".length)));
      if (key.startsWith("memory:")) return removeFile(memoryAutoStatePath(home, key.slice("memory:".length)));
      if (key.startsWith("cap:")) return removeFile(capFile(home, key));
      return false;
    },
    keys() {
      const dir = statePath(home, "capability-state");
      let names = [];
      try { names = fs.readdirSync(dir); } catch { return []; }
      const out = [];
      for (const name of names) {
        if (!name.endsWith(".json")) continue;
        try {
          const obj = JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"));
          if (obj && typeof obj.key === "string") out.push(obj.key);
        } catch {
          /* 坏文件忽略 */
        }
      }
      return out;
    },
  };
}

export default { createHostStatePort };
