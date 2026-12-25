/**
 * infra/claim-store-sqlite.mjs —— 可选的 SQLite（FTS5）claim store 适配器（opt-in）。
 *
 * 默认存储仍是 `claims/*.json` + manifest（便于人工审阅/迁移）；只有显式设置
 * `CONTEXT_FORGE_STORE_BACKEND=sqlite`（或调用方传 `backend:"sqlite"`）时启用本适配器。
 *
 * 交换契约与文件版 `createClaimStore()` 对齐：ensureDirs / putMany / writeManifest / verify / list / get；
 * 额外提供 `search({query, scopeKey, limit})`：FTS5 候选检索（索引列存的是与词面召回同一口径的
 * ASCII 词 + CJK bigram，查询按 OR 召回，再在 JS 里做 scope 可见性过滤）。
 *
 * 注意：
 *   · 依赖 Node >= 22.5 的 `node:sqlite`（内置，无需第三方包）；Node 20 上启用会得到明确报错；
 *   · 只负责 claims 的快速读写与 FTS 索引；非 claims 的 kind（如 adjudications）存 records 表；
 *   · 文件锁/跨进程串行仍由调用方的 withStoreLock 负责（与文件版一致）。
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { isScopeVisible } from "../contract/scope.mjs";

const require = createRequire(import.meta.url);
export const CLAIMS_SQLITE_FILE = "claims.sqlite";

export function sqliteClaimDbPath(root) {
  return path.join(path.resolve(String(root ?? "")), CLAIMS_SQLITE_FILE);
}

/** 当前 Node 是否提供 node:sqlite（FTS5 由内置 SQLite 提供）。 */
export function sqliteAvailable() {
  try {
    const mod = require("node:sqlite");
    return Boolean(mod && typeof mod.DatabaseSync === "function");
  } catch {
    return false;
  }
}

function loadSqlite() {
  try {
    const mod = require("node:sqlite");
    if (mod && typeof mod.DatabaseSync === "function") return mod;
  } catch {
    /* fallthrough */
  }
  throw new Error(`SQLite store 需要 Node >= 22.5 的 node:sqlite（当前 ${process.version}）`);
}

function stripStore(record) {
  if (!record || typeof record !== "object") return record;
  const { _store, ...rest } = record;
  return rest;
}

function sameContent(a, b) {
  try {
    return JSON.stringify(stripStore(a)) === JSON.stringify(stripStore(b));
  } catch {
    return false;
  }
}

/** 与 memory-lexical.tokenize 同口径：ASCII 词 + CJK bigram；索引/查询都用它。 */
function tokenize(text) {
  const s = String(text ?? "").toLowerCase();
  const out = [];
  const re = /[a-z0-9_]+|[\u3400-\u9fff]+/g;
  for (const match of s.matchAll(re)) {
    const token = match[0];
    if (token.charCodeAt(0) <= 0x7f) {
      out.push(token);
    } else {
      const chars = [...token];
      if (chars.length === 1) out.push(chars[0]);
      for (let i = 0; i + 1 < chars.length; i += 1) out.push(chars[i] + chars[i + 1]);
    }
  }
  return out;
}

function claimTokens(claim) {
  const parts = [claim?.text ?? ""];
  if (Array.isArray(claim?.support)) for (const s of claim.support) parts.push(s?.quote ?? "");
  const tokens = new Set();
  for (const part of parts) for (const token of tokenize(part)) tokens.add(token);
  return [...tokens].slice(0, 4000).join(" ");
}

function parseJson(text, fallback = null) {
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

/**
 * @param {{root:string, user?:string, now?:()=>number}} opts
 */
export function createSqliteClaimStore({ root, user = "owner", now = () => Date.now() } = {}) {
  if (!root || typeof root !== "string") throw new Error("createSqliteClaimStore: 需要 root");
  const dir = path.resolve(root);
  const dbPath = sqliteClaimDbPath(dir);
  const { DatabaseSync } = loadSqlite();
  fs.mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE IF NOT EXISTS claims (
      id TEXT PRIMARY KEY,
      scopeKey TEXT,
      kind TEXT,
      state TEXT,
      pinned INTEGER DEFAULT 0,
      updatedAt INTEGER,
      json TEXT NOT NULL
    );
    CREATE VIRTUAL TABLE IF NOT EXISTS claims_fts USING fts5(id UNINDEXED, tokens);
    CREATE TABLE IF NOT EXISTS records (
      kind TEXT NOT NULL,
      id TEXT NOT NULL,
      updatedAt INTEGER,
      json TEXT NOT NULL,
      PRIMARY KEY (kind, id)
    );
  `);

  const selectClaim = db.prepare("SELECT json FROM claims WHERE id = ?");
  const upsertClaim = db.prepare(`
    INSERT INTO claims(id, scopeKey, kind, state, pinned, updatedAt, json)
    VALUES(?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      scopeKey = excluded.scopeKey, kind = excluded.kind, state = excluded.state,
      pinned = excluded.pinned, updatedAt = excluded.updatedAt, json = excluded.json
  `);
  const deleteFts = db.prepare("DELETE FROM claims_fts WHERE id = ?");
  const insertFts = db.prepare("INSERT INTO claims_fts(id, tokens) VALUES(?, ?)");
  const selectRecord = db.prepare("SELECT json FROM records WHERE kind = ? AND id = ?");
  const upsertRecord = db.prepare(`
    INSERT INTO records(kind, id, updatedAt, json) VALUES(?, ?, ?, ?)
    ON CONFLICT(kind, id) DO UPDATE SET updatedAt = excluded.updatedAt, json = excluded.json
  `);

  function ensureDirs() {
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  function putMany(kind, records, putOpts = {}) {
    const at = Number.isFinite(putOpts.at) ? putOpts.at : now();
    const list = (Array.isArray(records) ? records : []).filter((r) => r && typeof r === "object");
    const results = [];
    db.exec("BEGIN");
    try {
      for (const record of list) {
        const id = String(record.id ?? "");
        if (!id) continue;
        if (kind === "claims") {
          const prevRaw = selectClaim.get(id)?.json ?? null;
          const previous = prevRaw ? parseJson(prevRaw) : null;
          if (previous && sameContent(record, previous)) {
            results.push({ changed: false, id });
            continue;
          }
          const prevMeta = previous && previous._store && typeof previous._store === "object" ? previous._store : null;
          const recMeta = record._store && typeof record._store === "object" ? { ...record._store } : {};
          const meta = { ...recMeta };
          if (prevMeta && Number.isFinite(prevMeta.createdAt)) meta.createdAt = prevMeta.createdAt;
          if (!Number.isFinite(meta.createdAt)) meta.createdAt = at;
          const next = { ...record, _store: { ...meta, updatedAt: at } };
          const json = JSON.stringify(next);
          upsertClaim.run(id, String(next.scopeKey ?? ""), String(next.kind ?? ""), String(next.state ?? "observed"), next.pinned === true ? 1 : 0, at, json);
          deleteFts.run(id);
          insertFts.run(id, claimTokens(next));
          results.push({ changed: true, id });
        } else {
          const json = JSON.stringify(record);
          upsertRecord.run(kind, id, at, json);
          results.push({ changed: true, id });
        }
      }
      db.exec("COMMIT");
    } catch (error) {
      try { db.exec("ROLLBACK"); } catch { /* ignore */ }
      throw error;
    }
    return {
      kind,
      total: results.length,
      written: results.filter((r) => r.changed).length,
      unchanged: results.filter((r) => !r.changed).length,
      results,
    };
  }

  function writeManifest() {
    return { ok: true, changed: false, backend: "sqlite" };
  }

  function get(kind, id) {
    try {
      const row = kind === "claims" ? selectClaim.get(String(id)) : selectRecord.get(kind, String(id));
      return row ? parseJson(row.json) : null;
    } catch {
      return null;
    }
  }

  function list(kind) {
    const out = [];
    try {
      if (kind === "claims") {
        const rows = db.prepare("SELECT id, json FROM claims ORDER BY id").all();
        for (const row of rows) {
          const record = parseJson(row.json);
          out.push(record ? { id: row.id, path: `claims/${row.id}.json`, record } : { id: row.id, path: `claims/${row.id}.json`, record: null, error: "invalid-json" });
        }
      } else {
        const rows = db.prepare("SELECT id, json FROM records WHERE kind = ? ORDER BY id").all(kind);
        for (const row of rows) {
          const record = parseJson(row.json);
          out.push(record ? { id: row.id, path: `${kind}/${row.id}.json`, record } : { id: row.id, path: `${kind}/${row.id}.json`, record: null, error: "invalid-json" });
        }
      }
    } catch {
      /* 返回已读到的 */
    }
    return out;
  }

  function verify() {
    const errors = [];
    let claimsCount = 0;
    try {
      const check = db.prepare("PRAGMA integrity_check").all();
      const okRow = Array.isArray(check) && check[0] && Object.values(check[0])[0] === "ok";
      if (!okRow) errors.push({ code: "sqlite/integrity", message: "PRAGMA integrity_check 失败" });
      const rows = db.prepare("SELECT id, json FROM claims").all();
      claimsCount = rows.length;
      for (const row of rows) {
        const rec = parseJson(row.json);
        if (!rec || typeof rec !== "object" || typeof rec.id !== "string") errors.push({ code: "claim/invalid", path: `claims/${row.id}`, message: "claim 缺少 id 或 JSON 损坏" });
        else if (rec.id !== row.id) errors.push({ code: "claim/id-mismatch", path: `claims/${row.id}`, message: `id=${rec.id}` });
      }
      const ftsCount = db.prepare("SELECT count(*) AS n FROM claims_fts").get()?.n ?? 0;
      if (Number(ftsCount) !== claimsCount) errors.push({ code: "sqlite/fts-count-mismatch", message: `claims=${claimsCount} fts=${ftsCount}` });
    } catch (error) {
      errors.push({ code: "sqlite/verify-failed", message: String(error?.message ?? error) });
    }
    return { ok: errors.length === 0, errors, files: 1, claims: claimsCount, checked: { files: 1, claims: claimsCount }, backend: "sqlite" };
  }

  /**
   * FTS5 候选检索：query 分词后 OR 匹配；返回 scope 可见、可按 bm25 排序的候选 claims。
   * 供调用方在完整读取之外做候选预筛或管理检索；调用方仍需做最终合法性/预算过滤。
   */
  function search({ query = "", scopeKey = null, limit = 20 } = {}) {
    const tokens = [...new Set(tokenize(query))];
    if (tokens.length === 0) return { ok: true, claims: [], total: 0 };
    const match = tokens.map((t) => `"${t.replace(/"/g, '""')}"`).join(" OR ");
    const cap = Math.max(1, Math.min(500, Number.isInteger(limit) ? limit * 4 : 80));
    let rows = [];
    try {
      rows = db.prepare("SELECT c.json AS json FROM claims_fts JOIN claims c ON c.id = claims_fts.id WHERE claims_fts MATCH ? ORDER BY bm25(claims_fts) LIMIT ?").all(match, cap);
    } catch {
      return { ok: false, claims: [], total: 0, error: "fts-query-failed" };
    }
    const claims = [];
    for (const row of rows) {
      const rec = parseJson(row.json);
      if (!rec || typeof rec !== "object" || !Array.isArray(rec.support)) continue;
      if (scopeKey && !isScopeVisible(rec.scopeKey, scopeKey)) continue;
      claims.push(rec);
      if (claims.length >= Math.max(1, Number.isInteger(limit) ? limit : 20)) break;
    }
    return { ok: true, claims, total: claims.length };
  }

  function close() {
    try { db.close(); } catch { /* ignore */ }
  }

  return { root: dir, user, backend: "sqlite", dbPath, ensureDirs, putMany, writeManifest, verify, list, get, search, close };
}

export default { createSqliteClaimStore, sqliteClaimDbPath, sqliteAvailable, CLAIMS_SQLITE_FILE };
