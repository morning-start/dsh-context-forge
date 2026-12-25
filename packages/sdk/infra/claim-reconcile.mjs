/**
 * infra/claim-reconcile.mjs —— 写侧对账：把新抽取的 claims 与已有 claims 比对，
 * 产出 ADD / UPDATE / DELETE / NOOP 操作与要落盘的最终 claims。
 *
 * 背景：提取算法只负责「从事件里抽候选」，如果直接追加写入，会不断产生重复、过时、冲突的记忆。
 * 这里用保守的确定性规则补齐写侧生命周期：
 *   · NOOP  —— 同 scope + 同 kind + 规范化 text 完全一致：不新增；把新的 support 证据并入旧 claim
 *              （旧 claim 的 recordedBy 保持第一个记录者，不覆盖）。
 *   · UPDATE —— 同 scope + 同 kind，词面 Jaccard ≥ updateSimilarity（默认 0.6）+ 文本有差异：
 *              新 claim 替代旧 claim（旧的 state=invalidated、supersededBy=新 id、validTo=now），
 *              新 claim 继承旧 claim 的 evidence（support 合并去重）并记 links: supersedes。
 *              也可以显式声明 op:"update" + targetClaimId（模型或第三方算法可用）。
 *   · DELETE —— 显式 op:"delete" + targetClaimId：把目标置 invalidated（不写新 claim 本身）。
 *   · ADD   —— 没有匹配：新写一条；与高相似但未到更新阈值的旧 claim 记 links: related（原子笔记链接）。
 *
 * 纯函数：不读时钟、不写盘；`now` 由调用方传入。没有显式 op 时永远只做「加/更新/忽略」，
 * 不自动删——避免把一条措辞不同的新记忆误判成撤回。
 *
 * links 放在 claim._store.links（[{type, claimId, at}]）。claim-store 的 sameContent 忽略 _store，
 * 所以只有链接变化而正文没变时不会落盘；新 claim 首次写入不受影响（写的时候 _store 一起落）。
 */
import {
  supersedeClaim as supersedeClaimCore,
  invalidateClaim as invalidateClaimCore,
} from "../contract/claim-lifecycle.mjs";

const LIVE_STATES = new Set(["observed", "candidate", "semantic"]);
const VALID_OPS = new Set(["add", "update", "delete", "noop"]);

/** 规范化文本（比对用）：小写、空白折叠、去首尾。 */
function normText(value) {
  return String(value ?? "").toLowerCase().replace(/\s+/g, " ").trim();
}

/** 词面集合：ASCII 词（长度≥2）+ 中文 2-gram。用于判定「同一条记忆的不同说法」。 */
function tokenSet(text) {
  const s = normText(text);
  const out = new Set();
  for (const m of s.matchAll(/[a-z0-9_]+/g)) if (m[0].length >= 2) out.add(m[0]);
  for (const m of s.matchAll(/[\u4e00-\u9fff]+/g)) {
    const run = m[0];
    if (run.length === 1) out.add(run);
    for (let i = 0; i + 1 < run.length; i += 1) out.add(run.slice(i, i + 2));
  }
  return out;
}

function claimTextForMatch(claim) {
  return String(claim?.text || claim?.support?.[0]?.quote || "");
}

export function textSimilarity(a, b) {
  const ta = tokenSet(a);
  const tb = tokenSet(b);
  if (ta.size === 0 || tb.size === 0) return 0;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter += 1;
  const union = ta.size + tb.size - inter;
  return union === 0 ? 0 : inter / union;
}

function supportKey(s) {
  return `${s?.episode ?? ""}\u0000${s?.seq ?? ""}\u0000${s?.quote ?? ""}`;
}

/** 合并 support（新的在前，按 episode/seq/quote 去重）。 */
function mergeSupport(primary, secondary) {
  const out = [];
  const seen = new Set();
  for (const s of [...(Array.isArray(primary) ? primary : []), ...(Array.isArray(secondary) ? secondary : [])]) {
    if (!s || typeof s !== "object") continue;
    const key = supportKey(s);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(s);
  }
  return out;
}

function linksOf(claim) {
  const raw = claim?._store && Array.isArray(claim._store.links) ? claim._store.links : [];
  return raw.filter((x) => x && typeof x === "object" && typeof x.claimId === "string" && x.claimId !== "");
}

function addLink(claim, link) {
  const store = claim._store && typeof claim._store === "object" ? { ...claim._store } : {};
  const existing = linksOf(claim);
  if (existing.some((l) => l.type === link.type && l.claimId === link.claimId)) return claim;
  store.links = [...existing, link];
  return { ...claim, _store: store };
}

function withMeta(claim, patch) {
  const store = claim._store && typeof claim._store === "object" ? { ...claim._store } : {};
  return { ...claim, _store: { ...store, ...patch } };
}

function endValidity(claim, at) {
  if (Number.isFinite(Number(claim.validTo)) && Number(claim.validTo) <= at) return claim;
  const store = claim._store && typeof claim._store === "object" ? { ...claim._store } : {};
  store.validToAuto = true;
  return { ...claim, validTo: at, _store: store };
}

function cleanIncoming(claim) {
  const { op: _op, targetClaimId: _target, ...rest } = claim;
  return rest;
}

function sameContent(a, b) {
  return normText(a.scopeKey) === normText(b.scopeKey)
    && a.kind === b.kind
    && normText(claimTextForMatch(a)) === normText(claimTextForMatch(b));
}

/**
 * @param {{incoming?:any[], existing?:any[], now?:number, settings?:any}} input
 * @returns {{ok:true, operations:{op:string, claimId:string, targetId?:string, reason:string}[],
 *            toWrite:any[], summary:{add:number, update:number, delete:number, noop:number}, skippedNoop:number}}
 */
export function reconcileClaims({ incoming = [], existing = [], now = Date.now(), settings = null } = {}) {
  const configured = settings && typeof settings === "object" ? settings : {};
  const updateSimilarity = typeof configured.updateSimilarity === "number" && Number.isFinite(configured.updateSimilarity) && configured.updateSimilarity >= 0 && configured.updateSimilarity <= 1
    ? configured.updateSimilarity : 0.6;
  const relatedSimilarity = typeof configured.relatedSimilarity === "number" && Number.isFinite(configured.relatedSimilarity) && configured.relatedSimilarity >= 0 && configured.relatedSimilarity <= 1
    ? configured.relatedSimilarity : 0.25;
  const maxRelated = Number.isInteger(configured.maxRelated) && configured.maxRelated >= 0 ? configured.maxRelated : 3;
  const at = Number.isFinite(Number(now)) ? Number(now) : Date.now();

  const byId = new Map();
  for (const claim of Array.isArray(existing) ? existing : []) {
    if (claim && typeof claim === "object" && typeof claim.id === "string" && claim.id !== "") byId.set(claim.id, claim);
  }
  const live = () => [...byId.values()].filter((c) => c && typeof c === "object" && LIVE_STATES.has(c.state ?? "observed"));

  const operations = [];
  const toWrite = new Map();
  const write = (claim) => {
    if (claim && typeof claim.id === "string" && claim.id !== "") toWrite.set(claim.id, claim);
  };
  const summary = { add: 0, update: 0, delete: 0, noop: 0 };
  let skippedNoop = 0;

  const incomingList = Array.isArray(incoming) ? incoming.filter((c) => c && typeof c === "object" && typeof c.id === "string" && c.id !== "") : [];
  for (const raw of incomingList) {
    const opHint = typeof raw.op === "string" && VALID_OPS.has(raw.op) ? raw.op : null;
    const targetHint = typeof raw.targetClaimId === "string" && raw.targetClaimId !== "" ? raw.targetClaimId : null;
    const candidate = cleanIncoming(raw);
    const scope = normText(candidate.scopeKey);
    const pool = live().filter((c) => normText(c.scopeKey) === scope);
    const matches = pool
      .filter((c) => c.id !== candidate.id)
      .map((c) => ({ claim: c, similarity: textSimilarity(claimTextForMatch(c), claimTextForMatch(candidate)), sameKind: c.kind === candidate.kind }))
      .sort((a, b) => b.similarity - a.similarity);
    const exact = matches.find((m) => m.sameKind && m.similarity >= 0.999) ?? null;
    const bestSameKind = matches.find((m) => m.sameKind) ?? null;

    // 显式 DELETE：失效目标，不写入候选本身。
    if (opHint === "delete") {
      const target = targetHint ? byId.get(targetHint) : null;
      if (!target || !LIVE_STATES.has(target.state ?? "observed") || normText(target.scopeKey) !== scope) {
        operations.push({ op: "noop", claimId: candidate.id, reason: "delete-target-missing" });
        summary.noop += 1;
        skippedNoop += 1;
        continue;
      }
      const res = invalidateClaimCore(target, { at, reason: "reconciled:delete" });
      if (!res.ok) {
        operations.push({ op: "noop", claimId: candidate.id, targetId: target.id, reason: `delete-failed:${res.error?.code ?? "error"}` });
        summary.noop += 1;
        skippedNoop += 1;
        continue;
      }
      const ended = endValidity(res.claim, at);
      byId.set(target.id, ended);
      write(ended);
      operations.push({ op: "delete", claimId: candidate.id, targetId: target.id, reason: "reconciled:delete" });
      summary.delete += 1;
      continue;
    }

    // 显式 UPDATE 或自动判定：目标优先 targetClaimId，其次完全一致/最相似的同 kind。
    let targetMatch = null;
    if (targetHint) {
      const target = byId.get(targetHint);
      if (target && LIVE_STATES.has(target.state ?? "observed") && normText(target.scopeKey) === scope) {
        targetMatch = { claim: target, similarity: textSimilarity(claimTextForMatch(target), claimTextForMatch(candidate)), sameKind: target.kind === candidate.kind };
      }
    }
    if (!targetMatch && opHint === "update") {
      targetMatch = exact ?? (bestSameKind && bestSameKind.similarity >= updateSimilarity ? bestSameKind : null);
    }

    // NOOP：完全一致，或显式 NOOP 且能找到目标。
    if (opHint === "noop" || (opHint !== "update" && exact && normText(claimTextForMatch(exact.claim)) === normText(claimTextForMatch(candidate)))) {
      const target = targetMatch?.claim ?? exact?.claim ?? (targetHint ? byId.get(targetHint) : null);
      if (!target || !LIVE_STATES.has(target.state ?? "observed")) {
        operations.push({ op: "noop", claimId: candidate.id, reason: "noop-without-target" });
        summary.noop += 1;
        skippedNoop += 1;
        continue;
      }
      // 把新的 support 证据并入旧 claim（内容变化才会落盘；_store 不参与 sameContent）。
      const mergedSupport = mergeSupport(target.support, candidate.support);
      const changed = mergedSupport.length !== (Array.isArray(target.support) ? target.support.length : 0)
        || JSON.stringify(mergedSupport) !== JSON.stringify(target.support);
      if (changed) {
        const updated = { ...target, support: mergedSupport };
        byId.set(target.id, updated);
        write(updated);
      } else {
        skippedNoop += 1;
      }
      operations.push({ op: "noop", claimId: candidate.id, targetId: target.id, reason: "exact-match" });
      summary.noop += 1;
      continue;
    }

    // 自动 UPDATE：同 kind 且相似度达到阈值。
    if (!targetMatch && opHint !== "add" && bestSameKind && bestSameKind.similarity >= updateSimilarity) {
      targetMatch = bestSameKind;
    }

    if (targetMatch) {
      const old = targetMatch.claim;
      if (old.id === candidate.id) {
        // 同 id 原地更新：保留旧 _store（含 recordedBy），state 回到 observed。
        const updated = withMeta({ ...old, ...candidate, state: "observed" }, {
          reconcile: { op: "update", targetClaimId: old.id, at, similarity: Math.round(targetMatch.similarity * 1000) / 1000, mode: "in-place" },
        });
        byId.set(old.id, updated);
        write(updated);
        operations.push({ op: "update", claimId: updated.id, targetId: old.id, reason: "reconciled:in-place" });
        summary.update += 1;
        continue;
      }
      const res = supersedeClaimCore(old, { by: candidate.id, at, reason: "reconciled:update" });
      if (!res.ok) {
        operations.push({ op: "noop", claimId: candidate.id, targetId: old.id, reason: `update-failed:${res.error?.code ?? "error"}` });
        summary.noop += 1;
        skippedNoop += 1;
        continue;
      }
      const ended = endValidity(res.claim, at);
      byId.set(old.id, ended);
      write(ended);
      let next = {
        ...candidate,
        state: candidate.state ?? "observed",
        support: mergeSupport(candidate.support, old.support),
      };
      next = withMeta(next, {
        reconcile: { op: "update", targetClaimId: old.id, at, similarity: Math.round(targetMatch.similarity * 1000) / 1000 },
      });
      next = addLink(next, { type: "supersedes", claimId: old.id, at });
      byId.set(next.id, next);
      write(next);
      operations.push({ op: "update", claimId: next.id, targetId: old.id, reason: "reconciled:update" });
      summary.update += 1;
      continue;
    }

    // ADD：新 claim；与高相似旧 claim 建立 related 链接。
    let next = { ...candidate, state: candidate.state ?? "observed" };
    const related = (opHint === "add" ? matches : matches)
      .filter((m) => m.similarity >= relatedSimilarity && m.claim.id !== next.id)
      .slice(0, maxRelated);
    for (const rel of related) next = addLink(next, { type: "related", claimId: rel.claim.id, at, similarity: Math.round(rel.similarity * 1000) / 1000 });
    if (opHint) next = withMeta(next, { reconcile: { op: "add", at } });
    byId.set(next.id, next);
    write(next);
    operations.push({ op: "add", claimId: next.id, reason: "new" });
    summary.add += 1;
  }

  return {
    ok: true,
    operations,
    toWrite: [...toWrite.values()],
    summary,
    skippedNoop,
    settings: { updateSimilarity, relatedSimilarity, maxRelated },
  };
}

export default { reconcileClaims, textSimilarity };
