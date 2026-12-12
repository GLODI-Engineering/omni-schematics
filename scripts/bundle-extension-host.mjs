#!/usr/bin/env node
import { createRequire } from "node:module";
/**
 * Bundle the extension host into one file, `apps/vscode-extension/out/extension.js`.
 *
 * `vsce package --no-dependencies` ships no `node_modules`, and `tsc` leaves every import as a
 * `require()`. So a host that imports anything at runtime from a package fails to activate on
 * a user's machine with "Cannot find module". 0.18.0 shipped exactly that:
 * `run-simulation.ts` value-imports `indexProvenance` from `@gensim/webview-protocol`, and the
 * extension never activated (#491). Nothing on the development path could see it, because a
 * checkout has the workspace's `node_modules` beside `out/`.
 *
 * Bundling inlines every import except `vscode`, which the editor provides, and the Node
 * built-ins. `scripts/check-vsix-requires.mjs` then reads the packaged `.vsix` and refuses any
 * other `require()` left in it, so a new runtime dependency cannot reintroduce the fault.
 *
 * Usage:
 *   node scripts/bundle-extension-host.mjs
 */
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const EXTENSION = join(REPO, "apps", "vscode-extension");
// esbuild is the extension's own dev dependency, so resolve it from there.
const { build } = createRequire(join(EXTENSION, "package.json"))("esbuild");

const result = await build({
  entryPoints: [join(EXTENSION, "src", "extension.ts")],
  outfile: join(EXTENSION, "out", "extension.js"),
  bundle: true,
  platform: "node",
  format: "cjs",
  // The engine floor in package.json is VS Code 1.90, whose extension host is Node 20.
  target: "node20",
  external: ["vscode"],
  sourcemap: false,
  logLevel: "warning",
  metafile: true,
});

const inputs = Object.keys(result.metafile.inputs);
const fromPackages = inputs.filter(
  (input) => input.includes("node_modules") || input.startsWith(".."),
);
console.log(
  `bundle-extension-host: out/extension.js from ${inputs.length} file(s), ` +
    `${fromPackages.length} of them outside the extension's own src/`,
);
