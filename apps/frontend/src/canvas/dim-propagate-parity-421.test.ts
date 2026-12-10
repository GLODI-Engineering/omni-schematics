/**
 * #421: the editor's port signatures are the engine's, so the dim overlay cannot drift from it.
 *
 * `dim-propagate.ts` no longer parses a signature: the engine reads each one (`portSig`) and the
 * overlay walks the graph it describes. What the editor still holds is the signature strings
 * themselves, in the catalogue it was generated with. This runs every catalogue component through
 * both: the strings must be the engine's own (`portSigs`), and the engine must read every one of
 * them into a form the walk knows. A form the engine adds and the walk does not is caught here,
 * rather than by a sheet whose overlay quietly shows nothing.
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { Engine } from "@gensim/gsim-wasm/compile";
import { beforeAll, describe, expect, it } from "vitest";

import { initEngine } from "../engine/engine";
import { loadCatalogFromManifest } from "../library/catalog";
import { getPortSigs } from "../library/catalog-core";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const WASM = join(REPO_ROOT, "packages", "gsim-wasm", "pkg", "gsim_wasm_bg.wasm");

/** Every form `propagate` handles: a width from the parameters, or a walk of the wiring. */
const WALKED = new Set(["literal", "shape", "rows", "inherit", "from", "sum", "partition"]);

let engine: Engine;
beforeAll(async () => {
  engine = await initEngine(new Uint8Array(readFileSync(WASM)));
});

const TYPES = Object.keys(loadCatalogFromManifest())
  .filter((type) => getPortSigs(type) !== null)
  .sort();

describe("the editor's port signatures are the engine's (#421)", () => {
  it("finds the components that declare signatures", () => {
    expect(TYPES.length).toBeGreaterThan(3);
  });

  it.each(TYPES)("%s", (type) => {
    const editor = getPortSigs(type) ?? {};
    const raw = engine.portSigs(type, "{}");
    const fromEngine = JSON.parse(raw) as Record<string, { sig: string; form: string | null }>;
    expect(fromEngine).not.toBeNull();
    const engineStrings = Object.fromEntries(
      Object.entries(fromEngine).map(([port, read]) => [port, read.sig]),
    );
    expect(editor).toEqual(engineStrings);
    for (const [port, read] of Object.entries(fromEngine)) {
      expect(
        WALKED.has(read.form ?? ""),
        `${type}.${port}: ${read.sig} reads as ${read.form}`,
      ).toBe(true);
    }
  });
});
