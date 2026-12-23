#!/usr/bin/env node
/**
 * scripts/contract-report.mjs —— 打印当前契约的"目录"（机器可读，也可人看）。
 *
 *   node scripts/contract-report.mjs [--json]
 *
 * 输出：契约版本、形状清单、封闭集规模、已注册算法（id/version/title/deterministic/usesModel）、默认选择。
 * 只读：不写盘、不改注册表。
 */
import path from "node:path";
import { fileURLToPath } from "node:url";

import { closedSet, CONTRACT_VERSION, REQUIRED } from "@morning-start/dsh-context-forge-core/contract/names.mjs";
import { REGISTRY, DEFAULT_SELECTION } from "@morning-start/dsh-context-forge-core/index.mjs";
import { defaultSelection } from "@morning-start/dsh-context-forge-core/contract/selection.mjs";
import { buildCatalog } from "@morning-start/dsh-context-forge-core/contract/catalog.mjs";

export function contractReport() {
  const closed = closedSet();
  const describe = (d) => ({
    id: d.id,
    version: d.version,
    title: d.title,
    deterministic: d.deterministic,
    usesModel: d.usesModel,
    ...(d.lossless !== undefined ? { lossless: d.lossless } : {}),
  });
  const catalog = buildCatalog(REGISTRY);
  return {
    contractVersion: CONTRACT_VERSION,
    shapes: Object.keys(REQUIRED),
    enums: Object.fromEntries(Object.entries(closed.enums).map(([k, v]) => [k, v.length])),
    errorCodes: closed.errorCodes.length,
    algorithms: {
      compression: REGISTRY.list("compression").map(describe),
      memory: REGISTRY.list("memory").map(describe),
    },
    catalogSections: catalog.sections.map((sec) => ({
      kind: sec.kind,
      title: sec.title,
      algorithms: sec.algorithms.map((a) => ({ id: a.id, title: a.title, summary: a.summary, bestFor: a.bestFor, recommendation: a.recommendation, ...(a.autoTrigger ? { autoTrigger: a.autoTrigger } : {}) })),
    })),
    defaultSelection: { ...DEFAULT_SELECTION },
    computedDefault: { ...defaultSelection(REGISTRY) },
  };
}

export function renderReport(rep) {
  const lines = [];
  lines.push(`contract v${rep.contractVersion}`);
  lines.push(`  shapes (${rep.shapes.length}): ${rep.shapes.join(", ")}`);
  lines.push(`  enums: ${Object.entries(rep.enums).map(([k, n]) => `${k}×${n}`).join(" · ")}`);
  lines.push(`  errorCodes: ${rep.errorCodes}`);
  lines.push("  algorithms:");
  for (const kind of ["compression", "memory"]) {
    for (const a of rep.algorithms[kind]) {
      lines.push(`    [${kind}] ${a.id} v${a.version} — ${a.title} · deterministic=${a.deterministic} usesModel=${a.usesModel}${a.lossless !== undefined ? ` lossless=${a.lossless}` : ""}`);
    }
  }
  lines.push(`  defaultSelection: compression=${rep.defaultSelection.compression} · memory=${rep.defaultSelection.memory}`);
  if (Array.isArray(rep.catalogSections)) {
    lines.push("  catalog (设置页顺序：压缩上 / 记忆下):");
    for (const sec of rep.catalogSections) {
      lines.push(`    [${sec.kind}] ${sec.title}`);
      for (const a of sec.algorithms) {
        lines.push(`      · ${a.title} (${a.id}) · 擅长：${(a.bestFor || []).join(" / ")}${a.autoTrigger ? " · 自动触发 " + Math.round(a.autoTrigger.pressureThreshold * 100) + "%(" + (a.autoTrigger.source === "algorithm" ? "自带" : "默认") + ")" : ""}${a.recommendation ? " · ★ " + a.recommendation.text : ""}`);
      }
    }
  }
  return `${lines.join("\n")}\n`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const rep = contractReport();
  process.stdout.write(process.argv.includes("--json") ? `${JSON.stringify(rep, null, 2)}\n` : renderReport(rep));
  process.exit(0);
}