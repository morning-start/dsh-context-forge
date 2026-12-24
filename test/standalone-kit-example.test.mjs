import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("独立示例：examples/standalone-kit/run.mjs 在普通 Node 跑通（不装 DSH/宿主）", () => {
  const out = execFileSync(process.execPath, [path.join(root, "examples", "standalone-kit", "run.mjs")], {
    cwd: root,
    encoding: "utf8",
    timeout: 60000,
  });
  const result = JSON.parse(out);
  assert.equal(result.ok, true);
  assert.equal(result.dshLoaded, false);
  assert.deepEqual(result.steps.map((s) => s.step), ["beforeModelStep", "recall", "extract"]);
  assert.ok(result.steps.every((s) => s.ok === true));
});
