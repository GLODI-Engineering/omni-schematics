/**
 * The editor places every block with a domain the engine accepts (gsim-core#270).
 *
 * Since gsim-core#270, the engine's `addBlock` refuses a domain the format's
 * `PortKind` does not list, as `invalid-block`, with the closest listed domain
 * in its hint. Before it, `addBlock` kept any string, and examples wrote the
 * shortened `"electrical"`. The editor never sent that spelling: a placed
 * block takes the catalogue's own `domain` (`blockDomainOf`), and since
 * gsim-core#268 every catalogue domain is a listed one. This test holds both
 * halves against the committed engine bundle, so a catalogue entry or an
 * editor change that produced an unlisted domain fails here rather than when
 * someone drops the block on a sheet.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Engine } from "@gensim/gsim-wasm/compile";
import { initEngine, resetEngineForTests } from "../engine/engine";
import { loadCatalogFromManifest } from "./catalog";
import { createBlockFromMetadata } from "./insert";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const WASM = join(REPO_ROOT, "packages", "gsim-wasm", "pkg", "gsim_wasm_bg.wasm");
const SCHEMA = join(
  REPO_ROOT,
  "packages",
  "schemas",
  "definitions",
  "model",
  "gsim_sch.schema.json",
);

const listed: string[] = JSON.parse(readFileSync(SCHEMA, "utf8")).$defs.PortKind.enum;
const catalog = loadCatalogFromManifest();
const types = Object.keys(catalog).sort();

describe("a placed block carries a domain the format lists (gsim-core#270)", () => {
  let engine: Engine;

  beforeAll(async () => {
    resetEngineForTests();
    engine = await initEngine(new Uint8Array(readFileSync(WASM)));
  }, 30_000);

  afterAll(() => {
    resetEngineForTests();
  });

  it("every catalogue component is placed with a listed domain", () => {
    const unlisted = types
      .map((type) => [type, createBlockFromMetadata(catalog[type], [0, 0]).domain] as const)
      .filter(([, domain]) => !listed.includes(domain));
    expect(unlisted).toEqual([]);
  });

  it("the engine's addBlock accepts every block as the editor places it", () => {
    const refused: string[] = [];
    for (const type of types) {
      const block = createBlockFromMetadata(catalog[type], [0, 0]);
      const spec = JSON.stringify({ ...block, id: "b1" });
      try {
        engine.addBlock(engine.newModel("m", "M", 10n), spec);
      } catch (error) {
        refused.push(`${type} (${block.domain}): ${String(error).slice(0, 120)}`);
      }
    }
    expect(refused).toEqual([]);
  });

  it("the engine refuses the shortened spelling, so the check above is a real one", () => {
    const block = createBlockFromMetadata(catalog["passive.resistor"], [0, 0]);
    const spec = JSON.stringify({ ...block, id: "b1", domain: "electrical" });
    expect(() => engine.addBlock(engine.newModel("m", "M", 10n), spec)).toThrow(
      /physical-electrical/,
    );
  });
});
