#!/usr/bin/env node
/**
 * Print how close each sheet is to a textbook drawing (#536).
 *
 *   node scripts/sheet-metrics.mjs tests/fixtures/gallery/*.gsim_sch examples/*.gsim_sch
 *   node scripts/sheet-metrics.mjs --json examples/buck_converter.gsim_sch
 *
 * For each file, opened as the editor opens it (unpinned wires re-routed):
 *   - wires through a symbol body       (target 0)
 *   - leads drawn back into a symbol    (target 0)
 *   - unmerged same-net parallel runs   (target 0)
 *   - crossings and overlaps between different nets (as few as the topology allows)
 *   - bends and total wire length
 *   - labels a wire or another symbol is drawn through (target 0, #151)
 *
 * The measuring is `apps/frontend/src/canvas/quality/sheet-metrics.ts`, on the editor's own
 * geometry; this script runs it through vitest, which is how the editor's TypeScript runs in
 * Node here. Exit status is vitest's.
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const json = args.includes("--json");
const files = args.filter((arg) => arg !== "--json").map((file) => path.resolve(file));
if (files.length === 0) {
  console.error("usage: node scripts/sheet-metrics.mjs [--json] <file.gsim_sch>...");
  process.exit(2);
}

const result = spawnSync(
  "pnpm",
  [
    "--filter",
    "@gensim/frontend",
    "exec",
    "vitest",
    "run",
    "src/canvas/quality/sheet-metrics.cli.test.ts",
    "--reporter=dot",
  ],
  {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      SHEET_METRICS_FILES: JSON.stringify(files),
      SHEET_METRICS_JSON: json ? "1" : "0",
    },
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  },
);
const out = `${result.stdout ?? ""}`;
const lines = out
  .split("\n")
  .filter((line) => line.startsWith("@@metrics "))
  .map((line) => line.slice("@@metrics ".length));
if (lines.length > 0) console.log(lines.join("\n"));
if (result.status !== 0) {
  process.stderr.write(out + (result.stderr ?? ""));
}
process.exit(result.status ?? 1);
