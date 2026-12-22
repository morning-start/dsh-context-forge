/**
 * Host 半边（DSH bundle 入口）：注册设置页要用的 HTTP 接口。
 *   POST /compress-memory-container/api  { action: "state" | "save" | "reset", selection? }
 * 只读写 <DSH_HOME>/compress-memory-container.json；算法与契约全部来自本包的 algorithms/ 与 contract/。
 */
import os from "node:os";
import path from "node:path";

import { REGISTRY } from "./algorithms/index.mjs";
import { createRoute } from "./plugin/route.mjs";

export const name = "dsh-compress-memory-container";
export const inject = ["webServer"];

export function apply(ctx) {
  const home = process.env.DSH_HOME || path.join(os.homedir(), ".dsh");
  const route = createRoute({ home, registry: REGISTRY });
  const register = () => ctx.webServer.register(route);
  if (typeof ctx.effect === "function") ctx.effect(register, "compress-memory-container: api route");
  else register();
}