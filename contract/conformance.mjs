/**
 * contract/conformance.mjs —— 任何注册进注册表的算法都应通过的一致性检查（宿主用它验收）。
 *
 * 压缩端口（checkCompressionConformance(provider, sample)，**async**）：
 *   · extractive（缺省）：run 必须同步；跑两次结果必须逐字节相同（deterministic 声明的兑现）；
 *   · generative：可 async、不要求确定性（只跑一次）；digest.mode 必须写 "generative"（与 provider.mode 一致）；
 *   · 两轨都要：过 validateDigest（形状）、过 verifyDigest（extractive 全项逐字；generative 只有 quoted:true 的项逐字）；
 *   · 抛错 = conformance/throw；digest.covers 给了就必须落在 sample.events 的 seq 范围里（conformance/covers-out-of-range）。
 *
 * 记忆端口（checkMemoryConformance(provider, sample)）：
 *   1. 同上两次一致；
 *   2. 输出过 validateRecall（形状 + 预算）；
 *   3. 命中的 claimId 必须在输入的 claims 里（conformance/cite-unknown）；
 *   4. 给了 scopeKey 时，被命中的 claim 的 scopeKey 必须严格相等（conformance/scope-leak）；
 *   5. hit.cite 必须等于该 claim 的某一条 support 的 (episode, seq, quote)（conformance/cite-unknown）。
 *
 * 它不评价"选得好不好"（那是质量评估），只证明"合不合契约"。
 */
import { validateDigest, verifyDigest, validateRecall } from "./validate.mjs";

/**
 * 压缩端口一致性（v1.6-c：async，双轨）。
 *   · provider.mode 缺省 "extractive"：run 必须同步（返回 Promise → conformance/async-unsupported）；连跑两次结果逐字节相同；
 *   · provider.mode === "generative"：可 async / 可调模型；不要求确定性（只跑一次）；
 *   · 两轨都要：digest.mode 必须等于 provider.mode（否则 conformance/mode-mismatch）、validateDigest、verifyDigest（按 mode 分轨）、covers 在 sample.events 范围内。
 * @param {any} provider
 * @param {{events:any[], graph?:any, episode:string, budgetTokens?:number}} sample
 * @returns {Promise<{ok:boolean, errors:{code:string,path:string,message:string}[]}>}
 */
export async function checkCompressionConformance(provider, sample) {
  /** @type {{code:string,path:string,message:string}[]} */
  const errors = [];
  if (!provider || typeof provider.run !== "function") {
    return { ok: false, errors: [{ code: "provider/invalid", path: "run", message: "provider.run must be a function" }] };
  }
  const mode = provider.mode === "generative" ? "generative" : "extractive";
  let a;
  try {
    const first = provider.run(sample);
    if (first && typeof first.then === "function") {
      if (mode !== "generative") {
        return { ok: false, errors: [{ code: "conformance/async-unsupported", path: "", message: "extractive provider.run must be synchronous (returned a Promise); declare mode:\"generative\" to go async" }] };
      }
      a = await first;
    } else {
      a = first;
    }
    if (mode === "extractive") {
      const second = provider.run(sample);
      if (second && typeof second.then === "function") {
        return { ok: false, errors: [{ code: "conformance/async-unsupported", path: "", message: "extractive provider.run must be synchronous (returned a Promise)" }] };
      }
      if (JSON.stringify(a) !== JSON.stringify(second)) {
        errors.push({ code: "conformance/nondeterministic", path: "", message: "two runs with the same input differ" });
      }
    }
  } catch (error) {
    return { ok: false, errors: [{ code: "conformance/throw", path: "", message: String(error?.message ?? error) }] };
  }
  const digestMode = a?.mode === undefined ? "extractive" : a.mode;
  if (digestMode !== mode) {
    errors.push({ code: "conformance/mode-mismatch", path: "mode", message: `provider.mode="${mode}" but digest.mode="${String(a?.mode)}"` });
  }
  errors.push(...validateDigest(a).errors);
  errors.push(...verifyDigest(a, { events: sample.events ?? [] }).errors);
  const covers = a?.covers;
  if (covers && Number.isInteger(covers.startSeq) && Number.isInteger(covers.endSeq)) {
    const seqs = (sample.events ?? []).map((e) => e?.seq).filter((n) => Number.isInteger(n));
    const lo = seqs.length > 0 ? Math.min(...seqs) : null;
    const hi = seqs.length > 0 ? Math.max(...seqs) : null;
    if (lo === null || covers.startSeq < lo || covers.endSeq > hi) {
      errors.push({ code: "conformance/covers-out-of-range", path: "covers", message: `digest.covers [${covers.startSeq}, ${covers.endSeq}] is outside sample.events seq range [${lo}, ${hi}]` });
    }
  }
  return { ok: errors.length === 0, errors };
}

/**
 * @param {any} provider
 * @param {{claims:any[], query:string, scopeKey?:string|null, budgetTokens?:number, limit?:number}} sample
 * @returns {{ok:boolean, errors:{code:string,path:string,message:string}[]}}
 */
export function checkMemoryConformance(provider, sample) {
  /** @type {{code:string,path:string,message:string}[]} */
  const errors = [];
  if (!provider || typeof provider.run !== "function") {
    return { ok: false, errors: [{ code: "provider/invalid", path: "run", message: "provider.run must be a function" }] };
  }
  let a;
  let b;
  try {
    a = provider.run(sample);
    b = provider.run(sample);
  } catch (error) {
    return { ok: false, errors: [{ code: "conformance/throw", path: "", message: String(error?.message ?? error) }] };
  }
  if (JSON.stringify(a) !== JSON.stringify(b)) {
    errors.push({ code: "conformance/nondeterministic", path: "", message: "two runs with the same input differ" });
  }
  errors.push(...validateRecall(a).errors);

  const claims = Array.isArray(sample.claims) ? sample.claims : [];
  const byId = new Map(claims.map((c) => [c?.id, c]));
  const hits = Array.isArray(a?.hits) ? a.hits : [];
  hits.forEach((hit, index) => {
    const at = `hits.${index}`;
    const claim = byId.get(hit?.claimId);
    if (!claim) {
      errors.push({ code: "conformance/cite-unknown", path: `${at}.claimId`, message: `hit references claim ${JSON.stringify(hit?.claimId)} not in input claims` });
      return;
    }
    if (sample.scopeKey && claim.scopeKey !== sample.scopeKey) {
      errors.push({ code: "conformance/scope-leak", path: `${at}.claimId`, message: `claim ${claim.id} scopeKey ${claim.scopeKey} != ${sample.scopeKey}` });
    }
    const supports = Array.isArray(claim.support) ? claim.support : [];
    const cite = hit?.cite;
    const same = supports.some((s) => s && s.episode === cite?.episode && s.seq === cite?.seq && s.quote === cite?.quote);
    if (!same) {
      errors.push({ code: "conformance/cite-unknown", path: `${at}.cite`, message: `cite does not match any support of claim ${claim.id}` });
    }
  });
  return { ok: errors.length === 0, errors };
}
/**
 * 保真一致性（v1.6-b，借 gokifu 的「重注入契约」）：provider 声明的 guarantees 是「至少保一条」的下限。
 * expectations = 样本里**确实存在**的各类数量（>0 即存在）；对每个 declared guarantee：
 *   expectations[role] > 0 且 digest.items 里没有该 role 的项 → conformance/retention-missing。
 * 省略 expectations 时，把每个 guarantee 都当作「样本里存在」（=1）。
 * @param {any} provider
 * @param {{events:any[], graph?:any, episode:string, budgetTokens?:number}} sample
 * @param {{[role:string]:number}|null} [expectations]
 * @returns {Promise<{ok:boolean, errors:{code:string,path:string,message:string}[], guaranteed:string[], missing:string[]}>}
 */
export async function checkRetentionConformance(provider, sample, expectations = null) {
  const errors = [];
  const guarantees = Array.isArray(provider?.guarantees) ? provider.guarantees : [];
  let digest;
  try {
    digest = await provider.run(sample); // v1.6-c：generative 提供方的 run 可能是 async
  } catch (error) {
    return { ok: false, errors: [{ code: "conformance/throw", path: "", message: String(error?.message ?? error) }], guaranteed: guarantees, missing: [] };
  }
  const exp = expectations ?? Object.fromEntries(guarantees.map((g) => [g, 1]));
  const items = Array.isArray(digest?.items) ? digest.items : [];
  const countOf = (role) => items.filter((it) => it && it.role === role).length;
  const missing = [];
  for (const g of guarantees) {
    const need = Number(exp?.[g] ?? 0);
    if (need > 0 && countOf(g) === 0) missing.push(g);
  }
  if (missing.length > 0) {
    errors.push({ code: "conformance/retention-missing", path: "items", message: `declared guarantees missing from digest items: ${missing.join(", ")}` });
  }
  return { ok: errors.length === 0, errors, guaranteed: guarantees, missing };
}
