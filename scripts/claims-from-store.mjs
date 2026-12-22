#!/usr/bin/env node
/**
 * scripts/claims-from-store.mjs —— 长记忆仓的真实 claim 记录 → `claims.jsonl` 信封。
 *
 *   node scripts/claims-from-store.mjs --store <记忆库根> [--out <file>] [--json]
 *
 * 只读 `<store>/claims/*.json`（观察到的记录形状，2026-12-22 临时库 8 条）：
 *   { id, kind, scopeKey, support:[{episode, seq, quote, occurredAt, nodeId, edgeId, …}], text, state, … }
 * 信封只留复核要用的四个字段：`id / kind / scopeKey / support[{episode,seq,quote}]`。
 *
 * 不读 `~/.dsh/memory-context` 以外的任何东西；不给 `--out` 就只打印到 stdout。
 * 退出码：0 = 导出成功（含 0 条）；1 = store 不可读。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * @param {string} storeRoot
 * @returns {{ok:boolean, error?:string, store:string, claims:number, claimsOut:any[], kinds:Record<string,number>, scopes:Record<string,number>, broken:number}}
 */
export function claimsFromStore(storeRoot) {
  const store = path.resolve(storeRoot);
  const dir = path.join(store, "claims");
  const base = { ok: false, store, claims: 0, claimsOut: [], kinds: {}, scopes: {}, broken: 0 };
  if (!fs.existsSync(dir)) return { ...base, error: `claims 目录不存在：${dir}` };

  const out = [];
  const kinds = {};
  const scopes = {};
  let broken = 0;
  for (const name of fs.readdirSync(dir).sort()) {
    if (!name.endsWith(".json")) continue;
    let rec;
    try {
      rec = JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"));
    } catch {
      broken += 1;
      continue;
    }
    if (!rec || typeof rec !== "object" || !Array.isArray(rec.support)) {
      broken += 1;
      continue;
    }
    kinds[rec.kind] = (kinds[rec.kind] ?? 0) + 1;
    scopes[rec.scopeKey] = (scopes[rec.scopeKey] ?? 0) + 1;
    // 信封 v1.1：四字段必填 + 真实记录里的可选字段（text/state/preconditions/validity + 出处坐标）。
    const claim = { id: rec.id, kind: rec.kind, scopeKey: rec.scopeKey };
    if (typeof rec.text === "string") claim.text = rec.text;
    if (typeof rec.state === "string") claim.state = rec.state;
    if (Array.isArray(rec.preconditions)) {
      claim.preconditions = rec.preconditions.map((p) => ({ check: p?.check, value: p?.value, ...(p?.why !== undefined ? { why: p.why } : {}) }));
    }
    if (rec.validity && typeof rec.validity === "object") claim.validity = { type: rec.validity.type, value: rec.validity.value ?? null };
    claim.support = rec.support.map((s) => {
      const item = { episode: s.episode, seq: s.seq, quote: s.quote };
      for (const key of ["edgeId", "nodeId", "occurredAt", "threadId"]) if (s?.[key] !== undefined) item[key] = s[key];
      return item;
    });
    out.push(claim);
  }
  return { ok: true, store, claims: out.length, claimsOut: out, kinds, scopes, broken };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const value = (name) => {
    const at = args.indexOf(name);
    return at >= 0 ? args[at + 1] : undefined;
  };
  const store = value("--store") || path.join(process.env.DSH_HOME || path.join(process.env.HOME || process.env.USERPROFILE, ".dsh"), "memory-context");
  const result = claimsFromStore(store);
  if (!result.ok) {
    process.stderr.write(`claims:from-store · 失败：${result.error}\n`);
    process.exit(1);
  }
  const jsonl = result.claimsOut.map((c) => JSON.stringify(c)).join("\n") + (result.claimsOut.length > 0 ? "\n" : "");
  const outFile = value("--out");
  if (outFile) {
    fs.mkdirSync(path.dirname(path.resolve(outFile)), { recursive: true });
    fs.writeFileSync(path.resolve(outFile), jsonl, "utf8");
  }
  if (args.includes("--json")) {
    process.stdout.write(`${JSON.stringify({ ...result, jsonl }, null, 2)}\n`);
  } else if (outFile) {
    process.stdout.write(`claims:from-store · store=${result.store}\n  claims=${result.claims} broken=${result.broken} kinds=${JSON.stringify(result.kinds)} scopes=${Object.keys(result.scopes).length}\n`);
  } else {
    process.stdout.write(jsonl);
  }
  process.exit(0);
}