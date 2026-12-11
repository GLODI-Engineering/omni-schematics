#!/usr/bin/env node
/**
 * The packaged .vsix carries the licence the extension declares (#482; write-a-gate rule 4).
 *
 * `apps/vscode-extension/package.json` declares `AGPL-3.0-or-later`, and the text is the
 * repository's root `LICENSE`. vsce looks for a licence file only in the extension's own
 * directory, so every release up to v0.18.0 shipped with none. vsce printed a warning, the
 * package built anyway, and no check saw the omission. `pnpm package` now stages the root file
 * into the extension directory as a build output; this reads the archive vsce actually wrote and
 * fails unless it holds a licence byte-identical to the root's.
 *
 * Usage: node scripts/check-vsix-licence.mjs [path/to/omni-schematics.vsix]
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const vsix = resolve(process.argv[2] ?? join(ROOT, "omni-schematics.vsix"));

function fail(message, hint) {
  console.error(`✗ ${message}`);
  if (hint) console.error(`  hint: ${hint}`);
  process.exit(1);
}

if (!existsSync(vsix)) fail(`${vsix} does not exist`, "build it with `pnpm package` first");

const entries = execFileSync("unzip", ["-Z1", vsix], { encoding: "utf8" })
  .split("\n")
  .filter(Boolean);
if (entries.length === 0) fail(`${vsix} lists no files`);

const licences = entries.filter((name) => /^extension\/LICENSE(\.md|\.txt)?$/i.test(name));
if (licences.length === 0) {
  fail(
    `${vsix} carries no licence file among its ${entries.length} entries`,
    "`pnpm package` copies the root LICENSE into apps/vscode-extension/ before vsce runs; check that step",
  );
}

const expected = readFileSync(join(ROOT, "LICENSE"));
for (const name of licences) {
  const shipped = execFileSync("unzip", ["-p", vsix, name]);
  if (!shipped.equals(expected)) {
    fail(`${name} in ${vsix} differs from the repository's LICENSE`, "re-run `pnpm package`");
  }
  console.log(`✓ ${name} is the repository's LICENSE, byte for byte`);
}
