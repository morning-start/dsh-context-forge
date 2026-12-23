/**
 * plugin/extract-once.mjs —— Batch 3「提取一次」的核心：读一局会话 → 选中的 extraction provider → run → checkExtractionConformance。
 *
 * 只读会话日志；**不写 claim store**。会把最近一次结果写到
 *   <DSH_HOME>/compress-memory-container/extract-last.json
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

import { checkExtractionConformance } from "../contract/conformance.mjs";
import { readSessionLog } from "../contract/session-log.mjs";
import { readSelection } from "./auto-hook.mjs";

/** @param {string} home */
export function lastExtractionPath(home) {
  return path.join(home, "compress-memory-container", "extract-last.json");
}

/** @param {string} home @returns {any|null} */
export function readLastExtraction(home) {
  try {
    const obj = JSON.parse(fs.readFileSync(lastExtractionPath(home), "utf8"));
    return obj && typeof obj === "object" ? obj : null;
  } catch {
    return null;
  }
}

/**
 * 在 <home>/sessions/<scope>/<session-…>/session.v4.jsonl.zstd 里按前缀找会话。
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
      if (!sid.startsWith("session-")) continue;
      const bare = sid.replace(/^session-/, "");
      if (want !== "" && (bare.startsWith(want) || bare.includes(want))) {
        const logFile = path.join(dir, scopeName, sid, "session.v4.jsonl.zstd");
        if (fs.existsSync(logFile)) hits.push({ scope: scopeName, sid, logFile });
      }
    }
  }
  return { ok: true, hits };
}

/**
 * @param {{home?:string, sessionPrefix:string, scope:string, limit?:number, providerId?:string|null, registry:any, saveLast?:boolean, now?:number}} input
 */
export async function extractOnce({ home, sessionPrefix, scope, limit = 12, providerId = null, registry, saveLast = true, now = Date.now() } = {}) {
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
  if (typeof scope !== "string" || scope.trim() === "") return finish({ ...base, error: "缺少 --scope：extraction 需要 scopeKey（例如 w:e:/your/workspace）" });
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

  let id = providerId;
  if (!id) {
    const sel = readSelection(dshHome, registry);
    id = sel?.extraction ?? null;
  }
  if (!id) return finish({ ...base, error: "没有选中 extraction provider（设置页「记忆提取」里选一个，或加 --provider <id>）" });
  let provider;
  try {
    provider = registry.select("extraction", id);
  } catch (error) {
    return finish({ ...base, provider: id, error: String(error?.message ?? error) });
  }

  const episode = `ep-${hit.sid.replace(/^session-/, "").slice(0, 8)}`;
  const sample = { events: log.events, episode, scopeKey: scope, limit, now };
  let claims;
  try {
    claims = await provider.run(sample);
  } catch (error) {
    return finish({ ...base, provider: id, sessionId: hit.sid, episode, error: `provider.run 抛错：${String(error?.message ?? error)}` });
  }
  const claimsArr = Array.isArray(claims) ? claims : [];
  const check = await checkExtractionConformance(provider, sample);
  return finish({
    ...base,
    ok: check.ok,
    provider: id,
    sessionId: hit.sid,
    episode,
    claims: claimsArr.length,
    accepted: check.ok ? claimsArr.length : 0,
    errors: check.errors,
  });
}
