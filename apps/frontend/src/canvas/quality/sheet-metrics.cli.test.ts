/**
 * The body of `scripts/sheet-metrics.mjs` (#536). It runs under vitest because the
 * editor's own modules (the store, the router, the catalogue) are TypeScript, and this
 * is how this repository already runs them in Node. Without `SHEET_METRICS_FILES` it is
 * skipped, so the normal suite does not run it.
 */
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { expect, it } from "vitest";
import { formatSheetMetrics } from "./sheet-metrics";
import { measureSheetText } from "./sheet-report";

const files = JSON.parse(process.env.SHEET_METRICS_FILES ?? "[]") as string[];
const asJson = process.env.SHEET_METRICS_JSON === "1";

it.skipIf(files.length === 0)("prints the metrics of each sheet", () => {
  const lines: string[] = [];
  const all: Record<string, unknown> = {};
  for (const file of files) {
    const metrics = measureSheetText(readFileSync(file, "utf8"));
    all[file] = metrics;
    lines.push(formatSheetMetrics(basename(file), metrics));
  }
  const text = asJson ? JSON.stringify(all, null, 2) : lines.join("\n\n");
  // One marker per line, so the script can pick its output out of vitest's.
  process.stdout.write(
    `${text
      .split("\n")
      .map((line) => `@@metrics ${line}`)
      .join("\n")}\n`,
  );
  expect(files.length).toBeGreaterThan(0);
});
