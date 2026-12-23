/**
 * plugin/paths.mjs —— 项目身份与落盘路径的唯一出口。
 *
 * 2026-12-23 改名：dsh-compress-memory-container → dsh-context-forge（包 @morning-start/dsh-context-forge）。
 * 新写入一律用新名；旧名只用于**读取**的一次性兼容（老配置 / 老状态还在磁盘上时）：
 *   · 配置：`<home>/context-forge.json`；不存在 → 回退读 `<home>/compress-memory-container.json`
 *   · 状态：`<home>/context-forge/{auto,memory-auto}/*.json`、`extract-last.json`；新路径不存在 → 回退旧目录同名文件
 * 不自动搬旧文件：save 成功后删旧配置；旧状态留在原处（新写入自然落到新目录）。
 */
import fs from "node:fs";
import path from "node:path";

export const PROJECT_NAME = "dsh-context-forge";
export const PACKAGE_NAME = "@morning-start/dsh-context-forge";
export const LEGACY_PROJECT_NAME = "dsh-compress-memory-container";

export const CONFIG_BASENAME = "context-forge.json";
export const LEGACY_CONFIG_BASENAME = "compress-memory-container.json";
export const STATE_DIRNAME = "context-forge";
export const LEGACY_STATE_DIRNAME = "compress-memory-container";

/** @param {string} home */
export function configPath(home) {
  return path.join(home, CONFIG_BASENAME);
}

/** @param {string} home */
export function legacyConfigPath(home) {
  return path.join(home, LEGACY_CONFIG_BASENAME);
}

/**
 * 读配置对象：新文件优先；**只有新文件不存在（ENOENT）** 才回退旧名。
 * 新文件存在但坏 JSON / 形状不对 → null（不再看旧文件，避免读到过期配置）。
 * @param {string} home
 * @returns {any|null}
 */
export function readConfigObject(home) {
  for (const file of [configPath(home), legacyConfigPath(home)]) {
    let text;
    try {
      text = fs.readFileSync(file, "utf8");
    } catch (error) {
      if (error?.code === "ENOENT") continue;
      return null;
    }
    try {
      const obj = JSON.parse(text);
      return obj && typeof obj === "object" && !Array.isArray(obj) ? obj : null;
    } catch {
      return null;
    }
  }
  return null;
}

/** 新状态路径：`<home>/context-forge/<segments...>`。 @param {string} home */
export function statePath(home, ...segments) {
  return path.join(home, STATE_DIRNAME, ...segments);
}

/** 旧状态路径：`<home>/compress-memory-container/<segments...>`（只读回退用）。 @param {string} home */
export function legacyStatePath(home, ...segments) {
  return path.join(home, LEGACY_STATE_DIRNAME, ...segments);
}

/**
 * 读状态文本：新路径不存在（ENOENT）才回退旧路径；都没有 / 读失败 → null。
 * @param {string} home
 * @returns {string|null}
 */
export function readStateText(home, ...segments) {
  for (const file of [statePath(home, ...segments), legacyStatePath(home, ...segments)]) {
    try {
      return fs.readFileSync(file, "utf8");
    } catch (error) {
      if (error?.code === "ENOENT") continue;
      return null;
    }
  }
  return null;
}
