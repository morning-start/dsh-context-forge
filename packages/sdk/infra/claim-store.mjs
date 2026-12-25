/**
 * plugin/claim-store.mjs —— 自包含的 claim store（v1.9，设计 12）：不安装 `dsh-gokifu-longmemory` 也能读写
 * `<DSH_HOME>/memory-context`。
 *
 * 为什么要有它：v1.8 的写路径经 `dsh-gokifu-longmemory/store` 的 `createStore()`；真机（真实 desktop profile，
 * 只装了 @morning-start/dsh-context-forge@0.1.0）上自动提取能触发、也能过检，但写库时动态导入 dsh-gokifu-longmemory/store
 * 解析不到（`Cannot find package 'dsh-gokifu-longmemory'`）⇒ 一条也写不进去。longmemory 不是 npm 包，且
 * `engines.dsh` 只声明到 `<0.3.0-0`（当前 DSH 0.3.0-rc.4）。所以把**claim 子集**的 store 实现收进本包：目录布局、
 * 文件字节（深排序 + 2 空格 + 结尾换行）、`_store.createdAt/updatedAt`、manifest 字段与 checksums、journal 行
 * 与 longmemory `src/rooms/persist.mjs` 保持一致 —— 装了 longmemory 之后可以直接读同一个库（反之亦然）。
 *
 * 布局（与 longmemory 相同）：
 *   <root>/claims/<encodeId(id)>.json     一条一个文件：claim 字段 + `_store:{createdAt, updatedAt, recordedBy?}`
 *   <root>/{episodes,joseki,adjudications,topics,links,threads,journal}/   空目录也建（接管时 longmemory 的 verify 期待这些目录）
 *   <root>/journal/archive.jsonl          append-only 审计（v/at/op/kind/id/path/sha256/prevSha256）
 *   <root>/manifest.json                  {version:1, schemaVersion:1, schema, user, createdAt, updatedAt,
 *                                          pathPolicy:'relative', counts, files, bytes, checksums}
 * 语义对齐 longmemory：同内容重放 ⇒ 不写盘、不改 createdAt/updatedAt、journal 不追加；原子写（.tmp → rename）；
 * 旧文件 JSON 损坏 ⇒ 拒绝覆盖；manifest 无变更不重写（updatedAt 稳定）。
 *
 * 范围（明确不做，longmemory 仍是完整实现）：双时态失效（applyTemporalInvalidation）、派生索引
 * （topics/links/threads）、index.md、trials、bundle 缓存。claim 写入/读取/校验/清单足够本包使用；
 * 这些文件 longmemory 的 verify/list 能直接读。
 */
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { createSqliteClaimStore, sqliteClaimDbPath, sqliteAvailable } from "./claim-store-sqlite.mjs";
export { createSqliteClaimStore, sqliteClaimDbPath, sqliteAvailable };

/** opt-in：环境变量 CONTEXT_FORGE_STORE_BACKEND=sqlite 或显式 opts.backend="sqlite"。 */
function useSqliteStore(opts = {}) {
  return opts.backend === "sqlite" || String(process.env.CONTEXT_FORGE_STORE_BACKEND ?? "").toLowerCase() === "sqlite";
}

export const STORE_VERSION = 1;
export const STORE_SCHEMA = "dsh-kifuin/memory-store@1";
export const MANIFEST_FILE = "manifest.json";
export const META_KEY = "_store";

/** 与 longmemory persist.mjs 的 ENTRY_KINDS 同序同集合。 */
export const ENTRY_KINDS = Object.freeze(["episodes", "topics", "links", "threads", "joseki", "claims", "adjudications"]);
export const STORE_DIRS = Object.freeze([...ENTRY_KINDS, "journal"]);

/** 与 longmemory 的 encodeId/decodeId 相同：非 [A-Za-z0-9._-] 字符按 UTF-8 字节 %XX。 */
export function encodeId(id) {
  const raw = String(id ?? "");
  if (raw === "") throw new Error("claim-store: empty entry id");
  let out = "";
  for (const ch of raw) {
    if (/^[A-Za-z0-9._-]$/.test(ch)) out += ch;
    else for (const byte of Buffer.from(ch, "utf8")) out += `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  if (out === "." || out === "..") throw new Error(`claim-store: unsafe entry id "${raw}"`);
  return out;
}

export function decodeId(encoded) {
  return decodeURIComponent(String(encoded ?? ""));
}

/** 与 longmemory 同口径的 sha256（小写十六进制）。 */
export function sha256(data) {
  return createHash("sha256").update(data).digest("hex");
}

function sortValue(value) {
  if (Array.isArray(value)) return value.map(sortValue);
  if (value && typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = sortValue(value[key]);
    return out;
  }
  return value;
}

export function canonicalJson(value) {
  return JSON.stringify(sortValue(value));
}

/** 稳定落盘文本：深排序 + 2 空格缩进 + 结尾换行（与 longmemory stableText 同字节）。 */
export function stableText(value) {
  return `${JSON.stringify(sortValue(value), null, 2)}\n`;
}

function readDirSafe(dir) {
  try {
    return fs.readdirSync(dir).sort();
  } catch {
    return [];
  }
}

/** 内容等价（幂等判定）：忽略 `_store` 簿记（createdAt/updatedAt）。 */
function sameContent(a, b) {
  if (!a || !b) return false;
  const strip = (value) => {
    const { [META_KEY]: _meta, ...rest } = value && typeof value === "object" ? value : {};
    return rest;
  };
  return canonicalJson(strip(a)) === canonicalJson(strip(b));
}

function writeAtomic(abs, text, { fsync = false } = {}) {
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  const tmp = `${abs}.tmp-${process.pid}-${Math.random().toString(16).slice(2, 10)}`;
  const fd = fs.openSync(tmp, "w");
  try {
    fs.writeFileSync(fd, text, "utf8");
    if (fsync) fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, abs);
}

/**
 * @param {{root:string, user?:string, now?:number|(()=>number)}} opts
 */
export function createClaimStore(opts = {}) {
  if (!opts || typeof opts.root !== "string" || opts.root.trim() === "") {
    throw new Error("claim-store: createClaimStore({root}) 需要 root");
  }
  const root = path.resolve(opts.root);
  const user = typeof opts.user === "string" && opts.user !== "" ? opts.user : "owner";
  const clock = typeof opts.now === "function" ? opts.now : () => (Number.isFinite(opts.now) ? opts.now : Date.now());
  if (useSqliteStore(opts)) {
    return createSqliteClaimStore({ root, user, now: clock });
  }
  const manifestPath = path.join(root, MANIFEST_FILE);
  const journalPath = path.join(root, "journal", "archive.jsonl");

  function ensureDirs() {
    fs.mkdirSync(root, { recursive: true });
    for (const dir of STORE_DIRS) fs.mkdirSync(path.join(root, dir), { recursive: true });
    return [...STORE_DIRS];
  }

  function entryRel(kind, id) {
    if (!ENTRY_KINDS.includes(kind)) throw new Error(`claim-store: unknown kind "${kind}"`);
    return `${kind}/${encodeId(id)}.json`;
  }

  function readManifestRaw() {
    try {
      return JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    } catch {
      return null;
    }
  }

  function writeManifest(at) {
    const now = Number.isFinite(at) ? at : clock();
    const prev = readManifestRaw();
    const filesMap = new Map();
    const counts = {};
    let bytes = 0;
    for (const kind of ENTRY_KINDS) {
      const dir = path.join(root, kind);
      let n = 0;
      for (const name of readDirSafe(dir)) {
        if (name.startsWith(".") || !name.endsWith(".json")) continue;
        const abs = path.join(dir, name);
        let st;
        try {
          st = fs.statSync(abs);
        } catch {
          continue;
        }
        if (!st.isFile()) continue;
        const buf = fs.readFileSync(abs);
        filesMap.set(`${kind}/${name}`, sha256(buf));
        bytes += buf.length;
        n += 1;
      }
      counts[kind] = n;
    }
    const indexAbs = path.join(root, "index.md");
    try {
      if (fs.statSync(indexAbs).isFile()) {
        const buf = fs.readFileSync(indexAbs);
        filesMap.set("index.md", sha256(buf));
        bytes += buf.length;
      }
    } catch {
      /* 没有 index.md：本包不写它 */
    }
    const checksums = {};
    for (const key of [...filesMap.keys()].sort()) checksums[key] = filesMap.get(key);
    const next = {
      version: STORE_VERSION,
      schemaVersion: 1,
      schema: STORE_SCHEMA,
      user,
      createdAt: Number.isFinite(prev?.createdAt) ? prev.createdAt : now,
      updatedAt: now,
      pathPolicy: "relative",
      counts,
      files: filesMap.size,
      bytes,
      checksums,
    };
    if (prev && canonicalJson({ ...prev, updatedAt: 0 }) === canonicalJson({ ...next, updatedAt: 0 })) {
      return { changed: false, manifest: prev };
    }
    writeAtomic(manifestPath, stableText(next), { fsync: true });
    return { changed: true, manifest: next };
  }

  function flushJournal(buf) {
    if (buf.length === 0) return;
    fs.mkdirSync(path.dirname(journalPath), { recursive: true });
    const fd = fs.openSync(journalPath, "a");
    try {
      fs.writeSync(fd, Buffer.from(buf.join(""), "utf8"));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  }

  /**
   * 写一条（供 putMany 用）。返回 {changed,id,path}。
   */
  function putOne(kind, record, at, journalBuf) {
    if (record === null || typeof record !== "object" || Array.isArray(record)) throw new Error("claim-store: record must be an object");
    const id = record.id;
    if (typeof id !== "string" || id.trim() === "") throw new Error("claim-store: record missing id");
    const rel = entryRel(kind, id);
    const abs = path.join(root, rel);
    let prevRaw = null;
    try {
      prevRaw = fs.readFileSync(abs, "utf8");
    } catch {
      prevRaw = null;
    }
    let previous = null;
    if (prevRaw !== null) {
      try {
        previous = JSON.parse(prevRaw);
      } catch (err) {
        throw new Error(`claim-store: ${rel} 现有文件 JSON 损坏，拒绝覆盖：${String(err?.message ?? err)}`);
      }
    }
    if (previous && sameContent(record, previous)) {
      return { changed: false, id, path: rel };
    }
    const prevMeta = previous && previous[META_KEY] && typeof previous[META_KEY] === "object" ? previous[META_KEY] : null;
    const recMeta = record[META_KEY] && typeof record[META_KEY] === "object" ? { ...record[META_KEY] } : {};
    const meta = { ...recMeta };
    if (prevMeta && Number.isFinite(prevMeta.createdAt)) meta.createdAt = prevMeta.createdAt;
    if (!Number.isFinite(meta.createdAt)) meta.createdAt = at;
    const next = { ...record, [META_KEY]: { ...meta, updatedAt: at } };
    const text = stableText(next);
    writeAtomic(abs, text, { fsync: false });
    const prevSha = prevRaw === null ? null : sha256(prevRaw);
    journalBuf.push(`${JSON.stringify({ v: 1, schema: STORE_SCHEMA, at, op: "put", kind, id, path: rel, sha256: sha256(text), prevSha256: prevSha })}\n`);
    return { changed: true, id, path: rel };
  }

  /**
   * 批量写（claims 为主）。同内容重放 = unchanged（不写盘、不改时钟、不追加 journal）。
   * @returns {{kind:string,total:number,written:number,unchanged:number,results:any[]}}
   */
  function putMany(kind, records, putOpts = {}) {
    if (!ENTRY_KINDS.includes(kind)) throw new Error(`claim-store: unknown kind "${kind}"`);
    const at = Number.isFinite(putOpts.at) ? putOpts.at : clock();
    const list = (Array.isArray(records) ? records : []).filter(Boolean);
    const ordered = [...list].sort((a, b) => (String(a?.id) < String(b?.id) ? -1 : String(a?.id) > String(b?.id) ? 1 : 0));
    const journalBuf = [];
    const results = [];
    try {
      for (const record of ordered) results.push(putOne(kind, record, at, journalBuf));
    } finally {
      flushJournal(journalBuf);
    }
    const out = {
      kind,
      total: results.length,
      written: results.filter((r) => r.changed).length,
      unchanged: results.filter((r) => !r.changed).length,
      results,
    };
    return out;
  }

  function get(kind, id) {
    try {
      return JSON.parse(fs.readFileSync(path.join(root, entryRel(kind, id)), "utf8"));
    } catch {
      return null;
    }
  }

  /** 与 longmemory `list` 同形：`[{id, path, record}]`（坏文件 record:null + error）。 */
  function list(kind) {
    if (!ENTRY_KINDS.includes(kind)) throw new Error(`claim-store: unknown kind "${kind}"`);
    const dir = path.join(root, kind);
    const out = [];
    for (const name of readDirSafe(dir)) {
      if (name.startsWith(".") || !name.endsWith(".json")) continue;
      let id;
      try {
        id = decodeId(name.slice(0, -".json".length));
      } catch {
        out.push({ id: name, path: `${kind}/${name}`, record: null, error: "invalid-id" });
        continue;
      }
      try {
        out.push({ id, path: `${kind}/${name}`, record: JSON.parse(fs.readFileSync(path.join(dir, name), "utf8")) });
      } catch (err) {
        out.push({ id, path: `${kind}/${name}`, record: null, error: String(err?.message ?? err) });
      }
    }
    return out;
  }

  /**
   * 自检：manifest 存在/可读、checksums 与磁盘逐文件一致、counts 与 manifest 一致、claims JSON 可解析。
   * @returns {{ok:boolean, errors:{code:string,path?:string,message:string}[], files:number, claims:number, checked?:{files:number, claims:number}}}
   */
  function verify() {
    const errors = [];
    const manifest = readManifestRaw();
    if (!manifest || typeof manifest !== "object") {
      return { ok: false, errors: [{ code: "manifest/missing", message: `manifest 缺失或不可读：${manifestPath}` }], files: 0, claims: 0 };
    }
    if (manifest.version !== STORE_VERSION) errors.push({ code: "manifest/unsupported-version", message: `version=${manifest.version}` });
    if (manifest.schema !== STORE_SCHEMA) errors.push({ code: "manifest/invalid-schema", message: `schema=${manifest.schema}` });
    const checksums = manifest.checksums && typeof manifest.checksums === "object" ? manifest.checksums : {};
    const onDisk = new Map();
    const counts = {};
    let claimsCount = 0;
    for (const kind of ENTRY_KINDS) {
      const dir = path.join(root, kind);
      let n = 0;
      for (const name of readDirSafe(dir)) {
        if (name.startsWith(".") || !name.endsWith(".json")) continue;
        const abs = path.join(dir, name);
        const rel = `${kind}/${name}`;
        let st;
        try {
          st = fs.statSync(abs);
        } catch {
          continue;
        }
        if (!st.isFile()) continue;
        n += 1;
        const buf = fs.readFileSync(abs);
        const sha = sha256(buf);
        onDisk.set(rel, sha);
        if (checksums[rel] !== sha) errors.push({ code: "manifest/checksum-mismatch", path: rel, message: "文件内容与 manifest.checksums 不一致" });
        if (kind === "claims") {
          claimsCount += 1;
          try {
            const rec = JSON.parse(buf.toString("utf8"));
            if (!rec || typeof rec !== "object" || typeof rec.id !== "string") errors.push({ code: "claim/invalid", path: rel, message: "claim 缺少 id" });
            else if (rec.id !== decodeId(name.slice(0, -5))) errors.push({ code: "claim/id-mismatch", path: rel, message: `id=${rec.id}` });
          } catch (err) {
            errors.push({ code: "claim/invalid-json", path: rel, message: String(err?.message ?? err) });
          }
        }
      }
      counts[kind] = n;
      if (manifest?.counts && manifest.counts[kind] !== n) errors.push({ code: "manifest/count-mismatch", path: kind, message: `manifest=${manifest.counts[kind]} disk=${n}` });
    }
    for (const rel of Object.keys(checksums)) {
      if (rel === "index.md") continue;
      if (!onDisk.has(rel)) errors.push({ code: "manifest/file-missing", path: rel, message: "manifest 列出的文件不在磁盘上" });
    }
    if (manifest.files !== onDisk.size) errors.push({ code: "manifest/files-mismatch", message: `manifest.files=${manifest.files} disk=${onDisk.size}` });
    return {
      ok: errors.length === 0,
      errors,
      files: onDisk.size,
      claims: claimsCount,
      checked: { files: onDisk.size, claims: claimsCount },
    };
  }

  return { root, user, ensureDirs, putMany, writeManifest, verify, list, get };
}

/**
 * 读 claim store 里的 claims（算法输入）。只读 `<storeRoot>/claims/*.json`；不要求 manifest 存在。
 * 坏文件跳过并计数（不抛）。@returns {{ok:boolean, store:string, claims:any[], total:number, broken:number, error?:string}}
 */
export function readClaimsFromStore(storeRoot) {
  const store = path.resolve(String(storeRoot ?? ""));
  if (useSqliteStore()) {
    const base = { ok: false, store, claims: [], total: 0, broken: 0, backend: "sqlite" };
    const dbPath = sqliteClaimDbPath(store);
    if (!fs.existsSync(dbPath)) return { ...base, error: `SQLite claim store 不存在：${dbPath}` };
    let sqliteStore = null;
    try {
      sqliteStore = createSqliteClaimStore({ root: store });
      const claims = [];
      let broken = 0;
      for (const row of sqliteStore.list("claims")) {
        const rec = row?.record;
        if (!rec || typeof rec !== "object" || !Array.isArray(rec.support)) {
          broken += 1;
          continue;
        }
        claims.push(rec);
      }
      return { ok: true, store, claims, total: claims.length, broken, backend: "sqlite" };
    } catch (error) {
      return { ...base, error: `SQLite claim store 读取失败：${String(error?.message ?? error)}` };
    } finally {
      try { sqliteStore?.close?.(); } catch { /* ignore */ }
    }
  }
  const dir = path.join(store, "claims");
  const base = { ok: false, store, claims: [], total: 0, broken: 0 };
  if (!fs.existsSync(dir)) return { ...base, error: `claims 目录不存在：${dir}` };
  const claims = [];
  let broken = 0;
  for (const name of readDirSafe(dir)) {
    if (!name.endsWith(".json") || name.startsWith(".")) continue;
    try {
      const rec = JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"));
      if (!rec || typeof rec !== "object" || !Array.isArray(rec.support)) {
        broken += 1;
        continue;
      }
      claims.push(rec);
    } catch {
      broken += 1;
    }
  }
  return { ok: true, store, claims, total: claims.length, broken };
}

export default { createClaimStore, readClaimsFromStore, createSqliteClaimStore, sqliteClaimDbPath, sqliteAvailable, STORE_SCHEMA, STORE_VERSION, ENTRY_KINDS, STORE_DIRS };
