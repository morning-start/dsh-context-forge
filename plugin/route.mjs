/**
 * plugin/route.mjs —— 把 plugin/api.mjs 挂成 DSH 的 HTTP 路由。
 *
 *   POST /context-forge/api   { action: "state" | "save" | "reset" | "extract", selection?, session? , scope?, limit? }
 *
 * 只接受 POST + application/json；响应永远是 JSON。读请求体的写法照 DSH 的 Node 风格 req/res（与 compact 的
 * `/gokifu/api` 同款：ctx.webServer.register({ kind:"prefix", path, handler(req,res) })）。
 */
import { handleApi } from "./api.mjs";

export const API_PATH = "/context-forge/api";

/** @param {any} res @param {number} status @param {any} body */
function sendJson(res, status, body) {
  res.statusCode = status;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("cache-control", "no-store");
  res.end(JSON.stringify(body));
}

/** @param {any} req @returns {Promise<any>} */
async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 64 * 1024) throw new Error("body too large");
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (text === "") return {};
  return JSON.parse(text);
}

/**
 * @param {{home:string, registry:any, ctx?:any, sessionCache?:any}} deps
 */
export function createRoute({ home, registry, ctx = null, sessionCache = null }) {
  return {
    kind: "prefix",
    path: API_PATH,
    handler: async (req, res) => {
      try {
        if (req.method !== "POST") return sendJson(res, 405, { ok: false, error: { code: "api/method-not-allowed", message: "只接受 POST" } });
        const type = String(req.headers?.["content-type"] ?? "");
        if (!type.toLowerCase().includes("application/json")) {
          return sendJson(res, 415, { ok: false, error: { code: "api/bad-content-type", message: "只接受 content-type: application/json" } });
        }
        let input;
        try {
          input = await readJsonBody(req);
        } catch (error) {
          return sendJson(res, 400, { ok: false, error: { code: "api/bad-json", message: String(error?.message ?? error) } });
        }
        const out = await handleApi(input, { home, registry, ctx, sessionCache });
        return sendJson(res, out.status, out.body);
      } catch (error) {
        return sendJson(res, 500, { ok: false, error: { code: "api/internal", message: String(error?.message ?? error) } });
      }
    },
  };
}
