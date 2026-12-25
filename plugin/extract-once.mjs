/**
 * plugin/extract-once.mjs —— Batch 3「提取一次」的核心：读一局会话 → 选中的 extraction provider → run → checkExtractionConformance。
 *
 * 只读会话日志；**不写 claim store**。会把最近一次结果写到
 *   <DSH_HOME>/context-forge/extract-last.json（改名前的 compress-memory-container/extract-last.json 只读回退）
 * 供设置页显示（stateResponse 的 lastExtraction）。
 *
 * 返回（也是 CLI --json / API action:"extract" 的 extraction 字段）：
 *   { ok, provider, sessionId, episode, scopeKey, limit, claims, accepted, errors[], elapsedMs, error? }
 *   - ok = checkExtractionConformance(provider, sample).ok
 *   - claims = provider.run 返回的条数；accepted = 过检时 claims 数，不过检 = 0
 *   - error 是「跑不起来」的原因（找不到会话 / 没选 provider / 缺 scope / run 抛错），与 errors（校验错误）分开
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { readSessionLog } from "@morning-start/dsh-context-forge-sdk/contract/session-log.mjs";
import { readSelection } from "./auto-hook.mjs";
import { runExtractionCore, episodeIdForSession } from "./extract-core.mjs";
import { workspaceScopeKey } from "@morning-start/dsh-context-forge-sdk/contract/scope.mjs";
import { stampClaimProvenance } from "@morning-start/dsh-context-forge-sdk/infra/claim-provenance.mjs";
import { writeClaimsToStoreWithReconcile, memoryStoreRoot } from "./memory-store.mjs";
import { readStateText, statePath } from "./paths.mjs";

/** @param {string} home */
export function lastExtractionPath(home) {
  return statePath(home, "extract-last.json");
}

/** @param {string} home @returns {any|null} */
export function readLastExtraction(home) {
  const raw = readStateText(home, "extract-last.json");
  if (raw === null) return null;
  try {
    const obj = JSON.parse(raw);
    return obj && typeof obj === "object" ? obj : null;
  } catch {
    return null;
  }
}

/**
 * 在 <home>/sessions/<scope>/<sid>/session.v4.jsonl.zstd 里按前缀找会话。
 *
 * v1.7-b 修正（真实 home 实测）：目录名不一定是 `session-…` —— 本机 ~/.dsh/sessions 的 506 个会话目录里
 * `session-` 前缀 249、**裸 UUID 182**、其它名字 75。旧实现 `if (!sid.startsWith("session-")) continue`
 * 会把裸 UUID 的会话全部漏掉（extract:once 报「没有匹配」）。现在按「目录里有 session.v4.jsonl.zstd」认：
 * 前缀比较时去掉可选的 `session-` 前缀（`session-02cd…` 与 `02cd…` 都能用 `--session 02cd` 命中）。
 * @param {string} home @param {string} prefix
 */
export function findSessionsByPrefix(home, prefix) {
  const dir = path.join(home, "sessions");
  const want = String(prefix ?? "").replace(/^session-/, "").trim();
  let scopes = [];
  try {
    scopes = fs.readdirSync(dir);
  } catch {
    return { ok: false, error: `找不到 sessions 目录：${dir}` };
  }
  const hits = [];
  for (const scopeName of scopes) {
    let ids = [];
    try {
      ids = fs.readdirSync(path.join(dir, scopeName));
    } catch {
      continue;
    }
    for (const sid of ids) {
      const bare = sid.replace(/^session-/, "");
      if (want === "" || !(bare.startsWith(want) || bare.includes(want))) continue;
      const logFile = path.join(dir, scopeName, sid, "session.v4.jsonl.zstd");
      if (fs.existsSync(logFile)) hits.push({ scope: scopeName, sid, logFile });
    }
  }
  return { ok: true, hits };
}

/**
 * v1.8：`scope` 可省略（从会话日志 header.cwd 推 `w:<规范化 cwd>`，与自动触发同规则）；
 * `write`（CLI `--write`）→ 过检后再经 longmemory store 写库（与自动触发同一条写路径）；默认只读预览。
 * @param {{home?:string, sessionPrefix:string, scope?:string, limit?:number, providerId?:string|null, registry:any, saveLast?:boolean, now?:number, write?:boolean, createStore?:Function|null}} input
 */
export async function extractOnce({ home, sessionPrefix, scope, limit = 12, providerId = null, registry, saveLast = true, now = Date.now(), write = false, createStore = null, model = null } = {}) {
  const started = Date.now();
  const dshHome = path.resolve(home || process.env.DSH_HOME || path.join(os.homedir(), ".dsh"));
  /** @type {any} */
  const base = { ok: false, provider: providerId ?? null, sessionId: null, episode: null, scopeKey: typeof scope === "string" ? scope : null, limit, claims: 0, accepted: 0, errors: [], elapsedMs: 0 };
  const finish = (r) => {
    r.elapsedMs = Date.now() - started;
    if (saveLast) {
      try {
        const file = lastExtractionPath(dshHome);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, `${JSON.stringify(r, null, 2)}\n`, "utf8");
      } catch {
        /* 写不了 last 不影响这一次结果 */
      }
    }
    return r;
  };

  if (!registry || typeof registry.select !== "function") return finish({ ...base, error: "没有 registry" });
  if (typeof sessionPrefix !== "string" || sessionPrefix.trim() === "") return finish({ ...base, error: "缺少 --session：给会话 id 的前缀" });

  const found = findSessionsByPrefix(dshHome, sessionPrefix);
  if (!found.ok) return finish({ ...base, error: found.error });
  if (found.hits.length === 0) return finish({ ...base, error: `没有匹配 "${sessionPrefix}" 的会话` });
  if (found.hits.length > 1) {
    return finish({ ...base, error: `"${sessionPrefix}" 命中 ${found.hits.length} 个会话，请给更长前缀：${found.hits.slice(0, 3).map((h) => h.sid).join(", ")}` });
  }
  const hit = found.hits[0];
  const log = readSessionLog(hit.logFile);
  if (!log) return finish({ ...base, error: `日志解不开：${hit.logFile}` });
  // v1.8：不给 --scope 时从会话 header.cwd 推（与自动触发同规则）；空 cwd → 明确报缺
  const scopeKey = typeof scope === "string" && scope.trim() !== "" ? scope.trim() : workspaceScopeKey(log.header?.cwd);
  if (!scopeKey) return finish({ ...base, error: "缺少 --scope：会话 header.cwd 为空，推不出工作区 scopeKey（给 --scope w:e:/your/workspace）" });

  let id = providerId;
  if (!id) {
    const sel = readSelection(dshHome, registry);
    id = sel?.extraction ?? null;
  }
  if (!id) return finish({ ...base, error: "没有选中 extraction provider（设置页「记忆提取」里选一个，或加 --provider <id>）" });
  const episode = episodeIdForSession(hit.sid);
  const core = await runExtractionCore({ home: dshHome, events: log.events, episode, scopeKey, limit, providerId: id, registry, now, model });
  if (core.error) return finish({ ...base, provider: id, sessionId: hit.sid, episode, scopeKey, error: core.error });
  let written = 0;
  let writeOk = true;
  let writeError = null;
  let storeAvailable = true;
  let operations = null;
  let summary = null;
  if (write && core.ok && core.claims.length > 0) {
    const claimsToWrite = stampClaimProvenance(core.claims, { algorithm: id, at: now });
    const wr = await writeClaimsToStoreWithReconcile({ storeRoot: memoryStoreRoot(dshHome), claims: claimsToWrite, at: now, createStore });
    written = Number(wr.written ?? 0);
    writeOk = wr.ok !== false;
    if (!writeOk) writeError = wr.error ?? "写库失败";
    if (wr.available === false) storeAvailable = false;
    if (Array.isArray(wr.operations)) operations = wr.operations;
    if (wr.summary) summary = wr.summary;
  }
  return finish({
    ...base,
    ok: core.ok && writeOk,
    provider: id,
    sessionId: hit.sid,
    episode,
    scopeKey,
    claims: core.claims.length,
    accepted: core.accepted,
    errors: core.errors,
    ...(write ? { written, ...(operations ? { operations } : {}), ...(summary ? { operationSummary: summary } : {}) } : {}),
    ...(writeError ? { error: writeError } : {}),
    ...(write && storeAvailable === false ? { storeAvailable: false } : {}),
  });
}
