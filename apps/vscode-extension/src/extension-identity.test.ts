/**
 * The extension's identity is `publisher.name`, and it is written down twice:
 * in the manifest, which decides what the Marketplace serves, and in
 * `EXTENSION_ID`, which is how every integration test finds the extension.
 *
 * Both copies were wrong in the same direction and for a long time. The
 * manifest said `gensim`, a publisher that returns 404 on the Marketplace —
 * the same status a random string returns — while the registered publisher,
 * `GLODI-Engineering`, was named nowhere in this repository. Neither a build,
 * a typecheck nor the integration suite could notice: the suite resolves the
 * extension by the same literal the manifest declares, so the two agreed with
 * each other while agreeing with nothing outside.
 *
 * A publisher ID cannot be renamed once it is registered, so the manifest is
 * the copy that has to follow. These tests make the manifest the single source
 * and fail the moment the other copy drifts from it.
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { EXTENSION_ID } from "./test-api";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const pkg = JSON.parse(
  readFileSync(join(REPO_ROOT, "apps/vscode-extension/package.json"), "utf8"),
) as { publisher?: string; name?: string };

describe("the extension identity is the manifest's, in one place", () => {
  it("composes EXTENSION_ID from the manifest's publisher and name", () => {
    expect(EXTENSION_ID).toBe(`${pkg.publisher}.${pkg.name}`);
  });

  it("declares a publisher ID that vsce will accept", () => {
    // vsce's own check, copied from its validation.ts: an identifier, not a
    // human-friendly name. `vsce package` refuses "GLODI Engineering" and
    // every other spelling with a space or a dot in it, and that refusal
    // arrives at release time rather than here.
    expect(pkg.publisher).toMatch(/^[a-z0-9][a-z0-9-]*$/i);
  });

  it("declares an extension name that vsce will accept", () => {
    expect(pkg.name).toMatch(/^[a-z0-9][a-z0-9-]*$/i);
  });
});
