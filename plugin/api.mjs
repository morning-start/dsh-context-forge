/**
 * plugin/api.mjs —— 设置页的数据接口（与 HTTP 解耦的纯逻辑，可单测）。
 *
 * 配置文件：`<DSH_HOME>/context-forge.json`（旧名 compress-memory-container.json 一次性兼容读；save 成功后删旧文件）
 *   { "version": 1, "selection": { "compression": "<id>", "memory": "<id>" } }
 *
 * 动作：
 *   state  → { ok, catalog, selection, defaultSelection, saved }   （读盘）
 *   save   → 先 validate("selection") + resolveSelection，再原子写盘；返回新 state
 *   reset  → 删掉保存的选择（回到默认）
 *   extract → v1.7-b：「提取一次」→ extractOnce（async；route 需 await）；state 带 lastExtraction
 */
import fs from "node:fs";

import { buildCatalog, effectiveSelection } from "@morning-start/dsh-context-forge-core/contract/catalog.mjs";
import { resolveSelection } from "@morning-start/dsh-context-forge-core/contract/selection.mjs";
import { validate } from "@morning-start/dsh-context-forge-core/contract/validate.mjs";
import { extractOnce, readLastExtraction } from "./extract-once.mjs";
import { readMemoryPolicy } from "./memory-auto.mjs";
import { readRecallPolicy, readLastRecall } from "./recall-inject.mjs";
import { CONFIG_BASENAME as PATH_CONFIG_BASENAME, configPath, legacyConfigPath, readConfigObject } from "./paths.mjs";

export const CONFIG_BASENAME = PATH_CONFIG_BASENAME;

/** @param {string} home */
export function selectionPath(home) {
  return configPath(home);
}

/** @param {string} home @returns {any|null} */
export function readSavedSelection(home) {
  const obj = readConfigObject(home);
  return obj && obj.selection ? obj.selection : null;
}

/** @param {{home:string, registry:any}} deps */
export function stateResponse({ home, registry }) {
  const saved = readSavedSelection(home);
  const eff = effectiveSelection(registry, saved);
  return {
    ok: true,
    catalog: buildCatalog(registry, { selection: eff.selection }),
    selection: eff.selection,
    saved: eff.saved,
    lastExtraction: readLastExtraction(home),
    // v1.8：自动记忆策略（默认 10 轮 / 100 步 / 5 次压缩；配置里 memoryAuto 可改）
    memoryAuto: readMemoryPolicy(home),
    // v1.9（自包含）：读侧召回策略（默认开 / 300 tokens / 5 条）与最近一次召回
    recall: readRecallPolicy(home),
    lastRecall: readLastRecall(home),
  };
}

/**
 * @param {{action?:string, selection?:any}} input
 * @param {{home:string, registry:any, now?:number}} deps
 * @returns {{status:number, body:any}}
 */
export function handleApi(input, { home, registry }) {
  const action = String(input?.action ?? "state");

  if (action === "state") return { status: 200, body: stateResponse({ home, registry }) };

  if (action === "save") {
    const selection = input?.selection;
    const check = validate("selection", selection);
    if (!check.ok) {
      const first = check.errors[0];
      return { status: 400, body: { ok: false, error: { code: first.code, message: first.message, path: first.path } } };
    }
    try {
      resolveSelection(selection, registry);
    } catch (error) {
      return { status: 400, body: { ok: false, error: { code: error?.code ?? "selection/unknown", message: String(error?.message ?? error) } } };
    }
    try {
      fs.mkdirSync(home, { recursive: true });
      const file = selectionPath(home);
      const tmp = `${file}.tmp-${process.pid}`;
      // v1.8：读旧配置、保留其它顶层字段（autoPolicy / memoryAuto …）—— 只换 selection 这一块
      // 改名：旧名文件也读（readConfigObject 回退）；写新文件成功后删掉旧文件（一次性迁移）
      let prev = readConfigObject(home) ?? {};
      const savedSelection = { compression: selection.compression, memory: selection.memory };
      if (typeof selection.extraction === "string" && selection.extraction !== "") savedSelection.extraction = selection.extraction;
      else if (selection.extraction === null || selection.extraction === "") savedSelection.extraction = null; // 显式「不提取（关闭）」
      fs.writeFileSync(tmp, `${JSON.stringify({ ...prev, version: 1, selection: savedSelection }, null, 2)}\n`, "utf8");
      fs.renameSync(tmp, file);
      try {
        fs.rmSync(legacyConfigPath(home), { force: true });
      } catch { /* 旧文件删不掉不影响新配置 */ }
    } catch (error) {
      return { status: 500, body: { ok: false, error: { code: "storage/write-failed", message: String(error?.message ?? error) } } };
    }
    return { status: 200, body: { ...stateResponse({ home, registry }), saved: true } };
  }

  if (action === "extract") {
    // async（其他 action 仍是同步返回）；route 会 await。
    return extractOnce({
      home,
      sessionPrefix: input?.sessionPrefix ?? input?.session ?? "",
      scope: input?.scope,
      limit: Number.isInteger(input?.limit) ? input.limit : 12,
      providerId: typeof input?.provider === "string" && input.provider !== "" ? input.provider : null,
      registry,
      saveLast: true,
    }).then((res) => ({
      status: res.ok ? 200 : 400,
      body: { ok: res.ok, extraction: res, ...(res.error ? { error: { code: "extract/failed", message: res.error } } : {}) },
    }));
  }

  if (action === "reset") {
    try {
      fs.rmSync(selectionPath(home), { force: true });
      fs.rmSync(legacyConfigPath(home), { force: true });
    } catch {
      /* 删不掉就当没有保存过：下面读回默认 */
    }
    return { status: 200, body: stateResponse({ home, registry }) };
  }

  return { status: 400, body: { ok: false, error: { code: "api/unknown-action", message: `unknown action: ${action}` } } };
}
