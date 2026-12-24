/**
 * infra/state-store.mjs —— 状态端口（StatePort）的默认实现：内存版 / 文件版。
 *
 * StatePort 形状（流程/引擎只认它）：
 *   { load(key) → any | null, save(key, value) → string|true, remove?(key) → boolean, keys?() → string[] }
 *
 * 文件版把每个 key 落成 `<dir>/<safe(key)>.json`；可选 version 封装：
 *   save → `{ version, data, updatedAt }`
 *   load → 缺 version 的旧文件按 migrate({ version: 0, data: raw }) 迁移；迁移失败/无迁移 → null。
 * 不抛：读不到、坏 JSON、版本不认识 → null（与各会话状态文件的既有约定一致）。
 */
import fs from "node:fs";
import path from "node:path";
import { writeJsonAtomic, readJsonFile } from "./atomic.mjs";

/** @param {string} key */
export function safeStateKey(key) {
  return String(key ?? "key").replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 160) || "key";
}

function clone(value) {
  if (value === undefined) return undefined;
  try {
    return structuredClone(value);
  } catch {
    return JSON.parse(JSON.stringify(value));
  }
}

/**
 * 内存状态端口（独立使用 / 测试的默认实现）。save/load 做深拷贝，避免调用方共享引用。
 * @param {Record<string, any>} [initial]
 */
export function createMemoryStateStore(initial = {}) {
  const data = new Map();
  for (const [k, v] of Object.entries(initial || {})) data.set(safeStateKey(k), clone(v));
  return Object.freeze({
    /** @param {string} key */
    load(key) {
      const k = safeStateKey(key);
      return data.has(k) ? clone(data.get(k)) : null;
    },
    /** @param {string} key @param {any} value */
    save(key, value) {
      data.set(safeStateKey(key), clone(value));
      return true;
    },
    /** @param {string} key */
    remove(key) {
      return data.delete(safeStateKey(key));
    },
    keys() {
      return [...data.keys()];
    },
  });
}

/**
 * 文件状态端口。
 * @param {{dir:string, version?:number|null, migrate?:(envelope:{version:number, data:any})=>any, now?:()=>number}} opts
 */
export function createFileStateStore({ dir, version = null, migrate = null, now = () => Date.now() } = {}) {
  if (typeof dir !== "string" || dir.trim() === "") throw new Error("createFileStateStore: 需要 dir");
  const root = path.resolve(dir);
  const fileOf = (key) => path.join(root, `${safeStateKey(key)}.json`);
  const versioned = Number.isInteger(version);
  return Object.freeze({
    dir: root,
    /** @param {string} key */
    load(key) {
      const raw = readJsonFile(fileOf(key));
      if (raw === null || raw === undefined) return null;
      if (!versioned) return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : null;
      const current = raw && typeof raw === "object" && raw.version === version ? raw.data : null;
      if (current !== null && current !== undefined) return current;
      if (typeof migrate === "function") {
        try {
          const migrated = migrate({ version: Number.isInteger(raw?.version) ? raw.version : 0, data: raw?.data ?? raw });
          return migrated === undefined ? null : migrated;
        } catch {
          return null;
        }
      }
      return null;
    },
    /** @param {string} key @param {any} value */
    save(key, value) {
      const payload = versioned ? { version, data: value, updatedAt: now() } : value;
      return writeJsonAtomic(fileOf(key), payload);
    },
    /** @param {string} key */
    remove(key) {
      try {
        fs.rmSync(fileOf(key), { force: true });
        return true;
      } catch {
        return false;
      }
    },
    keys() {
      try {
        return fs.readdirSync(root).filter((n) => n.endsWith(".json") && !n.startsWith(".")).map((n) => n.slice(0, -5));
      } catch {
        return [];
      }
    },
  });
}

export default { createMemoryStateStore, createFileStateStore, safeStateKey };
