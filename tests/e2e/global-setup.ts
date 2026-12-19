/**
 * The suite must run against *this checkout's* build (#485).
 *
 * `webServer.reuseExistingServer` is true off CI, which is what makes a local `pnpm e2e` quick:
 * a preview already on :5173 is used as it stands, and the `build` half of `webServer.command`
 * never runs. Playwright decides that from whether the base URL answers, and nothing asked whose
 * files answered it. Two `vite preview` processes from another clone of this repository held the
 * port on 2026-12-12 and a whole run went green against their build.
 *
 * Green is the damage. The e2e job is the only check that exercises what this application is for
 * (milestone "The check that draws a sheet is green"), so a run that passes against code from
 * another working tree is worse than a red one: it is a branch that looks tested.
 *
 * Playwright runs plugins before global setup -- `createGlobalSetupTasks` is
 * `[removeOutputDirs, ...pluginSetups, ...globalSetups]`, and `webServer` is a plugin -- so by
 * the time this runs the server is up, whether Playwright started it or adopted a stranger. That
 * is the moment to ask which it is, and the only moment that can see both cases.
 *
 * On CI `reuseExistingServer` is false and the server is always Playwright's own, so the check
 * is a formality there. It costs one GET.
 */

import path from "node:path";

import type { FullConfig } from "@playwright/test";

import { previewIsReusable } from "../../scripts/preview-identity.mjs";

import { WEB_BASE_URL } from "./fixtures/build";

/**
 * The checkout is Playwright's own, not this file's.
 *
 * `import.meta.url` is the obvious way to find it and it does not work here: Playwright compiles
 * a global setup to CommonJS, and the root package.json declares no `"type": "module"`, so the
 * file loads with `SyntaxError: Cannot use 'import.meta' outside a module`. `configFile` is the
 * absolute path of the playwright.config.ts that named this file, which is the same answer by a
 * route the loader allows.
 */
function repoRootOf(config: FullConfig): string {
  return config.configFile ? path.dirname(config.configFile) : config.rootDir;
}

export default async function globalSetup(config: FullConfig): Promise<void> {
  // Throws, with the port named, when the server is serving a build this checkout did not make.
  // `false` cannot happen here: Playwright has already waited for the URL to answer.
  await previewIsReusable({
    base: WEB_BASE_URL,
    repoRoot: repoRootOf(config),
    hint: "run against it deliberately with E2E_BASE_URL=<url>",
  });
}
