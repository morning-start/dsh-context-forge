/**
 * plugin/memory-consolidate.mjs —— 记忆整合 / 反思（reflection）。
 *
 * 把同一 scope、同一 kind、措辞相近的一组 claim 交给「记忆」角色的模型：
 *   → 合并成一条更短、更好用的候选结论（state=candidate，仍可被召回）；
 *   → support 取来源 claims 的出处并集（全是原始事件逐字引文），可回溯；
 *   → _store.links 记 derived_from 指向来源 claim；_store.consolidation 记来源 id 与时间。
 *
 * 不删除来源 claim、不改它们的状态（只增不删）；没有模型就不产出（不伪造摘要）。
 * 幂等：同 scope/kind/text 的整合结果 id 固定，已存在就跳过。
 */
import { createHash } from "node:crypto";

import { isScopeVisible } from "@morning-start/dsh-context-forge-sdk/contract/scope.mjs";
import { textSimilarity } from "@morning-start/dsh-context-forge-sdk/infra/claim-reconcile.mjs";
import { createClaimStore, readClaimsFromStore } from "./claim-store.mjs";
import { memoryStoreRoot, withStoreLock } from "./memory-store.mjs";

const CONSOLIDATION_ALGORITHM = "consolidation-reflection";
const LIVE_STATES = new Set(["observed", "candidate", "semantic"]);

function normText(value) {
  return String(value ?? "").toLowerCase().replace(/\s+/g, " ").trim();
}

function claimText(c) {
  return String(c?.text || c?.support?.[0]?.quote || "");
}

function idFor(scopeKey, kind, text) {
  return "r-" + createHash("sha256").update(`${scopeKey}\u0000${kind}\u0000${normText(text)}`).digest("hex").slice(0, 16);
}

function supportKey(s) {
  return `${s?.episode ?? ""}\u0000${s?.seq ?? ""}\u0000${s?.quote ?? ""}`;
}

function mergeSupport(claims, max = 8) {
  const out = [];
  const seen = new Set();
  for (const c of claims) {
    for (const s of Array.isArray(c?.support) ? c.support : []) {
      if (!s || typeof s !== "object") continue;
      const key = supportKey(s);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(s);
      if (out.length >= max) return out;
    }
  }
  return out;
}

/** 同一 kind 内按词面相似度贪心聚类（相似度 ≥ threshold）。 */
export function clusterClaims(claims, { threshold = 0.45, maxClusters = 5 } = {}) {
  const list = Array.isArray(claims) ? claims.filter((c) => c && typeof c === "object") : [];
  const used = new Set();
  const clusters = [];
  for (let i = 0; i < list.length && clusters.length < maxClusters; i += 1) {
    const seed = list[i];
    if (used.has(seed)) continue;
    const group = [seed];
    const seedText = claimText(seed);
    for (let j = i + 1; j < list.length; j += 1) {
      const other = list[j];
      if (used.has(other) || other.kind !== seed.kind) continue;
      if (textSimilarity(seedText, claimText(other)) >= threshold) group.push(other);
    }
    if (group.length < 2) continue;
    const distinctTexts = new Set(group.map((c) => normText(claimText(c))));
    if (distinctTexts.size < 2) continue;
    for (const c of group) used.add(c);
    clusters.push(group);
  }
  return clusters;
}

function parseSummary(text) {
  const raw = String(text ?? "").replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/i, "").trim();
  if (raw === "") return null;
  const attempt = (value) => {
    try {
      const parsed = JSON.parse(value);
      if (typeof parsed === "string") return { text: parsed };
      if (parsed && typeof parsed.text === "string") return parsed;
      return null;
    } catch {
      return null;
    }
  };
  const direct = attempt(raw);
  if (direct) return direct;
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start >= 0 && end > start) return attempt(raw.slice(start, end + 1));
  return { text: raw };
}

/**
 * @param {{home:string, scopeKey:string, model?:any, now?:number, limit?:number, threshold?:number, minGroup?:number, maxClaims?:number}} input
 */
export async function consolidateClaims({ home, scopeKey, model = null, now = Date.now(), limit = 5, threshold = 0.45, maxClaims = 60 } = {}) {
  if (typeof scopeKey !== "string" || scopeKey.trim() === "") {
    return { ok: false, error: { code: "memory/no-scope", message: "没有工作区 scope（需要当前会话的 cwd）" } };
  }
  if (!model || typeof model.invoke !== "function") {
    return { ok: true, consolidated: 0, created: [], skipped: [{ reason: "no-model" }] };
  }
  const loaded = readClaimsFromStore(memoryStoreRoot(home));
  if (!loaded.ok) return { ok: false, error: { code: "memory/store-unavailable", message: String(loaded.error ?? "记忆库不可读") } };
  const existingIds = new Set(loaded.claims.map((c) => c.id));
  const pool = loaded.claims
    .filter((c) => c && typeof c === "object" && isScopeVisible(c.scopeKey, scopeKey) && LIVE_STATES.has(c.state ?? "observed"))
    .slice(0, maxClaims);
  const clusters = clusterClaims(pool, { threshold, maxClusters: limit });
  if (clusters.length === 0) return { ok: true, consolidated: 0, created: [], skipped: [] };

  const toWrite = [];
  const created = [];
  const skipped = [];
  for (const group of clusters) {
    const kind = group[0].kind;
    const lines = group.map((c, i) => `${i + 1}. [${c.id}] ${claimText(c)}`).join("\n");
    let summaryText = "";
    try {
      const result = await model.invoke({
        system: [
          "你是一个长期记忆整合器。把同一主题的多条记忆合并成一条更短、更准确、可独立理解的结论。",
          "只输出一个 JSON 对象：{\"text\": \"<合并后的结论>\"}，不要解释、不要 markdown 代码块。",
          "不要编造这些记忆里没有的新事实；保留关键名称、路径、命令、版本号；使用中文。",
        ].join("\n"),
        messages: [{ role: "user", content: [{ type: "text", text: `kind=${kind}，候选记忆：\n${lines}` }] }],
        maxTokens: 240,
        temperature: 0.15,
      });
      const parsed = parseSummary(typeof result === "string" ? result : result?.text ?? "");
      summaryText = String(parsed?.text ?? "").trim();
    } catch {
      summaryText = "";
    }
    if (!summaryText) {
      skipped.push({ reason: "empty-summary", fromClaimIds: group.map((c) => c.id) });
      continue;
    }
    const id = idFor(scopeKey, kind, summaryText);
    if (existingIds.has(id)) {
      skipped.push({ reason: "already-exists", id });
      continue;
    }
    const supports = mergeSupport(group);
    if (supports.length === 0) {
      skipped.push({ reason: "no-support", fromClaimIds: group.map((c) => c.id) });
      continue;
    }
    const at = Number.isFinite(Number(now)) ? Number(now) : Date.now();
    const claim = {
      id,
      kind,
      scopeKey,
      state: "candidate",
      text: summaryText.slice(0, 400),
      support: supports,
      _store: {
        createdAt: at,
        updatedAt: at,
        recordedBy: { algorithm: CONSOLIDATION_ALGORITHM, version: 1, at },
        consolidation: {
          algorithm: CONSOLIDATION_ALGORITHM,
          at,
          fromClaimIds: group.map((c) => c.id),
          model: true,
        },
        links: group.map((c) => ({ type: "derived_from", claimId: c.id, at })),
      },
    };
    existingIds.add(id);
    toWrite.push(claim);
    created.push({ id, kind, text: claim.text, fromClaimIds: group.map((c) => c.id), supportCount: supports.length });
  }

  if (toWrite.length > 0) {
    const root = memoryStoreRoot(home);
    try {
      await withStoreLock(root, async () => {
        const store = createClaimStore({ root, user: "owner" });
        if (typeof store.ensureDirs === "function") store.ensureDirs();
        store.putMany("claims", toWrite, { at: now });
        store.writeManifest(now);
        try { store.close?.(); } catch { /* ignore */ }
      }, { timeoutMs: 3000 });
    } catch (error) {
      return { ok: false, error: { code: "memory/write-failed", message: String(error?.message ?? error) } };
    }
  }
  return { ok: true, consolidated: created.length, created, skipped };
}

export default { consolidateClaims, clusterClaims };
