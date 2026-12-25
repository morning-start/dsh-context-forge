/**
 * plugin/model-port.mjs —— 用 DSH 自己的 `llm` / `agentDefaultModel` 服务实现 SDK 的 ModelPort。
 *
 * SDK 的 ModelPort 只认 `invoke(input)`；本适配器把请求翻译成 DSH 的
 * `llm.stream({ provider, model, messages, system, maxTokens, temperature, signal })`。
 * 不在插件里存 endpoint / API key；选 provider/model，鉴权交给宿主。
 *
 * 配置来自 context-forge.json 的 `model`（见 plugin/model-config.mjs），按角色区分：
 *   compression → 生成式压缩；memory → 记忆提取/记忆侧模型
 *   follow → 每次读 agentDefaultModel.currentSelection()
 *   fixed  → 用配置里的 provider/model
 */
import { normalizeModelConfig } from "./model-config.mjs";

function serviceOf(ctx, key) {
  try {
    if (typeof ctx?.get === "function") {
      const value = ctx.get(key);
      if (value) return value;
    }
  } catch {
    /* 服务未注入 / 不可读 → 走属性回退 */
  }
  try {
    return ctx?.[key] ?? null;
  } catch {
    return null;
  }
}

function textOfContent(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => (part && part.type === "text" && typeof part.text === "string" ? part.text : ""))
    .filter(Boolean)
    .join("\n");
}

/** input（ModelPort）→ DSH GenerateOptions 的 messages/system。 */
function normalizeRequest(input = {}) {
  const messages = [];
  let system = typeof input.system === "string" ? input.system : "";
  const rawMessages = Array.isArray(input.messages) ? input.messages : [];
  for (const message of rawMessages) {
    if (!message || typeof message !== "object") continue;
    const text = textOfContent(message.content);
    if (!text) continue;
    if (message.role === "system" || message.role === "developer") {
      system = system ? `${system}\n${text}` : text;
      continue;
    }
    messages.push({
      role: message.role === "assistant" ? "assistant" : "user",
      content: [{ type: "text", text }],
    });
  }
  if (typeof input.prompt === "string" && input.prompt !== "") {
    messages.push({ role: "user", content: [{ type: "text", text: input.prompt }] });
  }
  return { messages, system };
}

function finishError(finish) {
  const failure = finish?.failure;
  return failure?.message ?? failure?.error?.message ?? failure?.kind ?? finish?.kind ?? "unknown";
}

/**
 * @param {{ctx:any, readConfig:()=>any, role?:"compression"|"memory", onEvent?:(event:any)=>void}} deps
 * @returns {{invoke:(input?:any)=>Promise<{text:string, usage?:any, finish?:any}>}}
 */
export function createHostModelPort({ ctx, readConfig, role = "compression" }) {
  const activeRole = role === "memory" ? "memory" : "compression";
  function resolveSelection() {
    let cfg = null;
    try {
      cfg = readConfig() ?? {};
    } catch {
      cfg = {};
    }
    const models = normalizeModelConfig(cfg.model);
    const model = models[activeRole] ?? models.compression;
    if (model.mode === "fixed" && typeof model.provider === "string" && model.provider !== "" && typeof model.model === "string" && model.model !== "") {
      return { provider: model.provider, model: model.model, maxTokens: model.maxTokens, temperature: model.temperature };
    }
    const selector = serviceOf(ctx, "agentDefaultModel");
    let selection = null;
    try {
      selection = typeof selector?.currentSelection === "function" ? selector.currentSelection() : null;
    } catch {
      selection = null;
    }
    const provider = selection?.provider ?? (typeof model.provider === "string" ? model.provider : "");
    const modelId = selection?.model ?? (typeof model.model === "string" ? model.model : "");
    if (!provider || !modelId) throw new Error("模型未配置：请在「压缩与记忆 → 模型配置」固定 provider/model，或确保 DSH 有当前默认模型");
    return {
      provider,
      model: modelId,
      maxTokens: Number.isInteger(model.maxTokens) ? model.maxTokens : undefined,
      temperature: typeof model.temperature === "number" ? model.temperature : undefined,
    };
  }

  async function invoke(input = {}) {
    const llm = serviceOf(ctx, "llm");
    if (!llm || typeof llm.stream !== "function") throw new Error("宿主没有 llm 服务（无法调用模型）");
    const selection = resolveSelection();
    const { messages, system } = normalizeRequest(input);
    if (messages.length === 0) throw new Error("模型调用缺少 messages/prompt");
    const options = {
      provider: selection.provider,
      model: selection.model,
      messages,
      ...(system ? { system } : {}),
      ...(Number.isInteger(input.maxTokens) && input.maxTokens > 0 ? { maxTokens: input.maxTokens } : Number.isInteger(selection.maxTokens) ? { maxTokens: selection.maxTokens } : {}),
      ...(typeof input.temperature === "number" && Number.isFinite(input.temperature) ? { temperature: input.temperature } : typeof selection.temperature === "number" ? { temperature: selection.temperature } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
      ...(typeof input.sessionId === "string" && input.sessionId ? { sessionId: input.sessionId } : {}),
    };
    let text = "";
    let usage = null;
    let finish = null;
    for await (const chunk of llm.stream(options)) {
      if (!chunk || typeof chunk !== "object") continue;
      if (chunk.type === "text-delta" && typeof chunk.text === "string") {
        text += chunk.text;
      } else if (chunk.type === "usage") {
        usage = chunk.usage ?? usage;
      } else if (chunk.type === "finish") {
        finish = chunk.reason ?? null;
        const kind = finish?.kind;
        if (kind === "error" || kind === "aborted") {
          throw new Error(`模型调用${kind === "aborted" ? "被中止" : "失败"}：${finishError(finish)}`);
        }
      }
    }
    return {
      text,
      ...(usage ? { usage } : {}),
      ...(finish ? { finish } : {}),
    };
  }

  return Object.freeze({ invoke });
}

/** 按角色包一层端口；SDK 通过 `ports.model.compression` / `ports.model.memory` 取用。 */
export function createHostModelPorts({ ctx, readConfig }) {
  return Object.freeze({
    compression: createHostModelPort({ ctx, readConfig, role: "compression" }),
    memory: createHostModelPort({ ctx, readConfig, role: "memory" }),
  });
}

export default { createHostModelPort, createHostModelPorts };
