/**
 * contract/conformance.mjs —— 任何注册进注册表的算法都应通过的一致性检查（宿主用它验收）。
 *
 * 压缩端口（checkCompressionConformance(provider, sample)，**async**）：
 *   · 两种 provider 形态都验：对象形态（createSession → session.compress）优先，简单形态走 run；
 *   · extractive（缺省）：run 必须同步；跑两次结果必须逐字节相同（deterministic 声明的兑现）；
 *   · generative：可 async、不要求确定性（只跑一次）；digest.mode 必须写 "generative"（与 provider.mode 一致）；
 *   · 两轨都要：过 validateDigest（形状）、过 verifyDigest（extractive 全项逐字；generative 只有 quoted:true 的项逐字）；
 *   · 抛错 = conformance/throw；digest.covers 给了就必须落在 sample.events 的 seq 范围里（conformance/covers-out-of-range）。
 *
 * 写侧端口（checkExtractionConformance(provider, sample)，v1.7，**async**）：
 *   1. deterministic !== false 的提供方连跑两次结果必须逐字节相同（deterministic 声明的兑现）；deterministic:false 只跑一次；
 *   2. 输出必须是数组；每条 claim 过 validateClaim（claim/* 错误码原样带出），batch 内 claim.id 不许重复（extract/duplicate-id）；
 *   3. claim.scopeKey 必须 === sample.scopeKey（给了 scopeKey 时；否则 extract/scope-leak）；
 *   4. 每条 support：episode === sample.episode、seq 在 sample.events 里（否则 extract/source）；quote 必须是该 seq 事件原文（normalize 后）的逐字子串（否则 extract/quote）；
 *   5. sample.limit 给了就 claims.length ≤ limit（否则 extract/limit）。
 *
 * 记忆端口（checkMemoryConformance(provider, sample)，v1.9 起 **async**）：
 *   · 两种 provider 形态都验：对象形态（createSession → session.recall）优先，简单形态走 run；
 *   1. deterministic !== false 的提供方连跑两次结果必须逐字节相同；deterministic:false / usesModel 异步只跑一次；
 *      run 可以同步返回也可以返回 Promise（与 compression/extraction 端口一致）；
 *   2. 输出过 validateRecall（形状 + 预算）；
 *   3. 命中的 claimId 必须在输入的 claims 里（conformance/cite-unknown）；
 *   4. 给了 scopeKey 时，被命中的 claim 的 scopeKey 必须严格相等（conformance/scope-leak）；
 *   5. hit.cite 必须等于该 claim 的某一条 support 的 (episode, seq, quote)（conformance/cite-unknown）。
 *
 * 它不评价"选得好不好"（那是质量评估），只证明"合不合契约"。
 */
import { validateDigest, verifyDigest, validateRecall, validateClaim } from "./validate.mjs";
import { eventTextsBySeq, normalizeText } from "./session-log.mjs";
import { isScopeVisible, normalizeScopeKey } from "./scope.mjs";
import { validateProviderSession } from "./provider.mjs";

function noopJobBag() {
  return {
    after() { return () => {}; },
    every() { return () => {}; },
    cancel() {},
    clear() {},
    pending() { return 0; },
  };
}

function memoryStatePort() {
  const map = new Map();
  return {
    load(key) { return map.has(key) ? map.get(key) : null; },
    save(key, value) { map.set(key, value); return true; },
    remove(key) { return map.delete(key); },
    keys() { return [...map.keys()]; },
  };
}

/** 给对象形态 provider 的最小会话上下文（与 SessionContext 交给 createSession 的字段同形）。 */
function conformanceContext(kind, provider, sample) {
  const now = Number.isFinite(sample?.now) ? sample.now : Date.now();
  return {
    sessionId: typeof sample?.sessionId === "string" ? sample.sessionId : "conformance-session",
    scopeKey: typeof sample?.scopeKey === "string" ? sample.scopeKey : null,
    episode: typeof sample?.episode === "string" ? sample.episode : null,
    settings: sample?.settings && typeof sample.settings === "object" ? sample.settings : {},
    config: sample?.config && typeof sample.config === "object" ? sample.config : {},
    clock: { now: () => now },
    now: () => now,
    logger: { warn() {} },
    state: memoryStatePort(),
    store: { read: () => (kind === "memory" && Array.isArray(sample?.claims) ? sample.claims : []) },
    session: null,
    jobs: noopJobBag(),
    providerId: provider?.id ?? null,
  };
}

/**
 * 调一个对象形态 provider 的必需方法；每次调用新建会话并在结束后 dispose（确定性检查要两次等价于两次独立运行）。
 * @returns {Promise<{value?:any, errors?:{code:string,path:string,message:string}[]}>}
 */
async function invokeObjectMethod(kind, provider, method, sample, { requireSync = false } = {}) {
  let session;
  try {
    session = provider.createSession(conformanceContext(kind, provider, sample));
  } catch (error) {
    return { errors: [{ code: "conformance/throw", path: "createSession", message: String(error?.message ?? error) }] };
  }
  if (session && typeof session.then === "function") {
    return { errors: [{ code: "provider/invalid", path: "session", message: "createSession must return a session object synchronously (not a Promise)" }] };
  }
  const check = validateProviderSession(kind, session);
  if (!check.ok) return { errors: check.errors };
  try {
    let value = session[method](sample);
    if (requireSync && value && typeof value.then === "function") {
      return { errors: [{ code: "conformance/async-unsupported", path: "", message: `${kind} session.${method} must be synchronous for extractive providers; declare mode:"generative" to go async` }] };
    }
    if (value && typeof value.then === "function") value = await value;
    return { value };
  } catch (error) {
    return { errors: [{ code: "conformance/throw", path: "", message: String(error?.message ?? error) }] };
  } finally {
    try { if (typeof session?.dispose === "function") await session.dispose(); } catch { /* ignore */ }
  }
}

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
  const useSession = Boolean(provider && typeof provider.createSession === "function");
  if (!provider || (!useSession && typeof provider.run !== "function")) {
    return { ok: false, errors: [{ code: "provider/invalid", path: "run", message: "provider must provide run() or createSession()" }] };
  }
  const mode = provider.mode === "generative" ? "generative" : "extractive";
  let a;
  const callOnce = async () => {
    if (useSession) return invokeObjectMethod("compression", provider, "compress", sample, { requireSync: mode !== "generative" });
    try {
      const first = provider.run(sample);
      if (first && typeof first.then === "function") {
        if (mode !== "generative") {
          return { errors: [{ code: "conformance/async-unsupported", path: "", message: "extractive provider.run must be synchronous (returned a Promise); declare mode:\"generative\" to go async" }] };
        }
        return { value: await first };
      }
      return { value: first };
    } catch (error) {
      return { errors: [{ code: "conformance/throw", path: "", message: String(error?.message ?? error) }] };
    }
  };
  const first = await callOnce();
  if (first.errors) return { ok: false, errors: first.errors };
  a = first.value;
  if (mode === "extractive") {
    const second = await callOnce();
    if (second.errors) return { ok: false, errors: second.errors };
    if (JSON.stringify(a) !== JSON.stringify(second.value)) {
      errors.push({ code: "conformance/nondeterministic", path: "", message: "two runs with the same input differ" });
    }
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
 * @returns {Promise<{ok:boolean, errors:{code:string,path:string,message:string}[]}>}
 */
export async function checkMemoryConformance(provider, sample) {
  /** @type {{code:string,path:string,message:string}[]} */
  const errors = [];
  const useSession = Boolean(provider && typeof provider.createSession === "function");
  if (!provider || (!useSession && typeof provider.run !== "function")) {
    return { ok: false, errors: [{ code: "provider/invalid", path: "run", message: "provider must provide run() or createSession()" }] };
  }
  const deterministic = provider.deterministic !== false;
  let a;
  const callOnce = async () => {
    if (useSession) return invokeObjectMethod("memory", provider, "recall", sample);
    try {
      // v1.9：等待（同步/异步都支持）；deterministic:false 的调用方只跑一次（与 extraction 端口同口径）
      return { value: await provider.run(sample) };
    } catch (error) {
      return { errors: [{ code: "conformance/throw", path: "", message: String(error?.message ?? error) }] };
    }
  };
  const first = await callOnce();
  if (first.errors) return { ok: false, errors: first.errors };
  a = first.value;
  if (deterministic) {
    const second = await callOnce();
    if (second.errors) return { ok: false, errors: second.errors };
    if (JSON.stringify(a) !== JSON.stringify(second.value)) {
      errors.push({ code: "conformance/nondeterministic", path: "", message: "two runs with the same input differ" });
    }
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
    // v1.8：读侧按可见性 —— 同 scope / u: 对任意 w: / w: 祖先对子路径 可见；其余仍 conformance/scope-leak
    if (sample.scopeKey && !isScopeVisible(claim.scopeKey, sample.scopeKey)) {
      errors.push({ code: "conformance/scope-leak", path: `${at}.claimId`, message: `claim ${claim.id} scopeKey ${claim.scopeKey} is not visible from ${sample.scopeKey}` });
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

/**
 * 写侧一致性（v1.7）：extraction 提供方 —— 会话事件 → claims[]（待写入记忆的记录）。
 * 与 recall 的 checkMemoryConformance 对称：那边的 cite 必须对得上 claim.support，这边每一条 support 必须对得上事件原文。
 * @param {any} provider
 * @param {{events:any[], episode:string, scopeKey?:string|null, limit?:number, budgetTokens?:number, now?:number}} sample
 * @returns {Promise<{ok:boolean, errors:{code:string,path:string,message:string}[]}>}
 */
export async function checkExtractionConformance(provider, sample) {
  /** @type {{code:string,path:string,message:string}[]} */
  const errors = [];
  if (!provider || typeof provider.run !== "function") {
    return { ok: false, errors: [{ code: "provider/invalid", path: "run", message: "provider.run must be a function" }] };
  }
  const deterministic = provider.deterministic !== false;
  let a;
  try {
    a = await provider.run(sample);
    if (deterministic) {
      const b = await provider.run(sample);
      if (JSON.stringify(a) !== JSON.stringify(b)) {
        errors.push({ code: "conformance/nondeterministic", path: "", message: "two runs with the same input differ" });
      }
    }
  } catch (error) {
    return { ok: false, errors: [{ code: "conformance/throw", path: "", message: String(error?.message ?? error) }] };
  }
  if (!Array.isArray(a)) {
    return { ok: false, errors: [{ code: "extract/claims", path: "", message: "extraction provider.run must return an array of claims" }] };
  }
  const bySeq = eventTextsBySeq(sample?.events ?? []);
  // v1.8：sample.scopeKey（默认写层）与 sample.allowedScopes（可选，例如晋升后的 u:<user>）都算允许的 scope
  const allowedScopes = [];
  if (sample?.scopeKey) allowedScopes.push(sample.scopeKey);
  if (Array.isArray(sample?.allowedScopes)) allowedScopes.push(...sample.allowedScopes);
  const allowed = [...new Set(allowedScopes.map((x) => normalizeScopeKey(x)).filter(Boolean))];
  const seenIds = new Set();
  a.forEach((claim, index) => {
    const at = `claims.${index}`;
    if (claim && typeof claim === "object" && typeof claim.id === "string") {
      if (seenIds.has(claim.id)) errors.push({ path: `${at}.id`, code: "extract/duplicate-id", message: `duplicate claim.id "${claim.id}" in one extraction batch` });
      seenIds.add(claim.id);
    }
    errors.push(...validateClaim(claim).errors);
    if (claim && typeof claim === "object") {
      if (allowed.length > 0 && !allowed.includes(normalizeScopeKey(claim.scopeKey))) {
        errors.push({ path: `${at}.scopeKey`, code: "extract/scope-leak", message: `claim.scopeKey "${String(claim.scopeKey)}" not in allowed scopes [${allowed.join(", ")}]` });
      }
      for (const [si, sup] of (Array.isArray(claim.support) ? claim.support.entries() : [])) {
        const sat = `${at}.support.${si}`;
        if (!sup || typeof sup !== "object") continue;
        if (typeof sample?.episode === "string" && sup.episode !== sample.episode) {
          errors.push({ path: `${sat}.episode`, code: "extract/source", message: `support.episode "${String(sup.episode)}" != sample.episode "${sample.episode}"` });
        }
        if (!Number.isInteger(sup.seq) || !bySeq.has(sup.seq)) {
          errors.push({ path: `${sat}.seq`, code: "extract/source", message: `support.seq=${String(sup.seq)} is not an event seq of this episode` });
          continue;
        }
        const want = normalizeText(sup.quote);
        if (want === "" || !bySeq.get(sup.seq).includes(want)) {
          errors.push({ path: `${sat}.quote`, code: "extract/quote", message: `support.quote is not a verbatim substring of seq ${sup.seq}: ${JSON.stringify(String(sup.quote).slice(0, 50))}` });
        }
      }
    }
  });
  if (Number.isInteger(sample?.limit) && sample.limit >= 0 && a.length > sample.limit) {
    errors.push({ code: "extract/limit", path: "", message: `extraction returned ${a.length} claims > limit ${sample.limit}` });
  }
  return { ok: errors.length === 0, errors };
}

/**
 * 写库前闸门（v1.7-b，本仓侧）：把「一批已经产出的 claims」包装成一个一次性的 extraction provider，
 * 走同一套 `checkExtractionConformance`。
 *
 * 用途：归档流水线在把 claims 写进 store（store.putMany("claims", …)）**之前**，
 * 对同一批 claims 过这同一个闸门 —— 不绿就不写（由调用方决定；本函数只返回结果）。
 *
 * @param {any[]} claims 待写入的 claims（claim 形状）
 * @param {{events:any[], episode:string, scopeKey?:string|null, limit?:number}} sample
 * @param {{id?:string}} [opts]
 * @returns {Promise<{ok:boolean, errors:{code:string,path:string,message:string}[], checked:number}>}
 */
export async function claimsGate(claims, sample, opts = {}) {
  const provider = {
    id: opts.id ?? "archive-claims",
    version: 1,
    title: "archive claims batch",
    deterministic: true,
    usesModel: false,
    run: () => claims,
  };
  const result = await checkExtractionConformance(provider, sample);
  return { ok: result.ok, errors: result.errors, checked: Array.isArray(claims) ? claims.length : 0 };
}
