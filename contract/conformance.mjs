/**
 * contract/conformance.mjs —— 任何注册进注册表的算法都应通过的一致性检查（宿主用它验收）。
 *
 * 压缩端口（checkCompressionConformance(provider, sample)）：
 *   1. run(sample) 跑两次，结果必须逐字节相同（deterministic 声明的兑现）；
 *   2. 输出过 validateDigest（形状）；
 *   3. 输出过 verifyDigest(…, {events})（每一项都是事件原文的逐字子串）；
 *   4. 抛错 = conformance/throw；
 *   5. digest.covers 给了就必须落在 sample.events 的 seq 范围里（conformance/covers-out-of-range）。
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
 * @param {any} provider
 * @param {{events:any[], graph?:any, episode:string, budgetTokens?:number}} sample
 * @returns {{ok:boolean, errors:{code:string,path:string,message:string}[]}}
 */
export function checkCompressionConformance(provider, sample) {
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