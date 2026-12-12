#!/usr/bin/env node
/**
 * The packaged `.vsix` requires nothing it does not carry (#491).
 *
 * `vsce package --no-dependencies` ships no `node_modules`. Every `require()` of a bare package
 * name in the package's JavaScript is therefore a module that will not be there on a user's
 * machine, except `vscode` (the editor provides it) and Node's built-ins. 0.18.0 shipped a
 * host that required `@gensim/webview-protocol` and never activated.
 *
 * Reads the archive, not the working tree, because the archive is what a user installs.
 *
 * Usage:
 *   node scripts/check-vsix-requires.mjs <path/to/extension.vsix>
 */
import { execFileSync } from "node:child_process";
import { builtinModules } from "node:module";
import process from "node:process";

const vsix = process.argv[2];
if (!vsix) {
  console.error("usage: check-vsix-requires.mjs <extension.vsix>");
  process.exit(2);
}

const PROVIDED = new Set(["vscode", ...builtinModules, ...builtinModules.map((m) => `node:${m}`)]);

const entries = execFileSync("unzip", ["-Z1", vsix], { encoding: "utf8" })
  .split("\n")
  .filter((name) => /^extension\/.*\.c?js$/.test(name) && !name.startsWith("extension/media/"));

const missing = [];
for (const entry of entries) {
  const text = execFileSync("unzip", ["-p", vsix, entry], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  for (const match of text.matchAll(/\brequire\(\s*["']([^"']+)["']\s*\)/g)) {
    const spec = match[1];
    if (spec.startsWith(".") || spec.startsWith("/")) continue;
    const root = spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : spec.split("/")[0];
    if (PROVIDED.has(spec) || PROVIDED.has(root)) continue;
    missing.push(`${entry}: require("${spec}")`);
  }
}

if (missing.length > 0) {
  console.error(
    `check-vsix-requires: ${vsix} requires ${missing.length} module(s) it does not ship, ` +
      "so the extension fails to activate on a machine without this checkout's node_modules:\n  " +
      missing.join("\n  ") +
      "\n\nBundle the import (scripts/bundle-extension-host.mjs) rather than adding node_modules.",
  );
  process.exit(1);
}
console.log(
  `check-vsix-requires: ${entries.length} script(s) in ${vsix}, every require() is shipped, ` +
    "built in, or vscode.",
);
