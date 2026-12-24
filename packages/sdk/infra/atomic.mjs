/**
 * infra/atomic.mjs —— 原子写（tmp + rename）与 JSON 读写。纯 Node，不读 DSH。
 *
 * 为什么用 tmp + rename：状态/配置/claim 落盘写到一半进程退出时，旧文件必须保持完整可读。
 * 同目录 tmp 再 rename 在同一文件系统上是原子的；写失败会清理 tmp，不留下半截文件。
 */
import fs from "node:fs";
import path from "node:path";

/**
 * @param {string} file 绝对或相对路径
 * @param {string} text
 * @param {{fsync?:boolean}} [opts]
 * @returns {string} 写入的文件路径
 */
export function writeTextAtomic(file, text, { fsync = false } = {}) {
  const abs = path.resolve(String(file));
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  const tmp = `${abs}.tmp-${process.pid}-${Math.random().toString(16).slice(2, 10)}`;
  try {
    const fd = fs.openSync(tmp, "w");
    try {
      fs.writeFileSync(fd, text, "utf8");
      if (fsync) fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, abs);
    return abs;
  } catch (error) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* 清理尽力而为 */ }
    throw error;
  }
}

/**
 * @param {string} file
 * @param {any} value
 * @param {{indent?:number, fsync?:boolean}} [opts]
 */
export function writeJsonAtomic(file, value, { indent = 2, fsync = false } = {}) {
  return writeTextAtomic(file, `${JSON.stringify(value, null, indent)}\n`, { fsync });
}

/** 读文本；不存在/读失败 → null（不抛）。 @param {string} file */
export function readTextFile(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

/** 读 JSON；不存在/坏 JSON → null（不抛）。 @param {string} file */
export function readJsonFile(file) {
  const text = readTextFile(file);
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export default { writeTextAtomic, writeJsonAtomic, readTextFile, readJsonFile };
