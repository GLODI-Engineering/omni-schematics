/**
 * Every block a fixture under `tests/fixtures/` names is a type the catalogue has — #477.
 *
 * `tests/fixtures/gsim_sch/buck_converter.gsim_sch` named `passive.switch.voltage`, a type the
 * engine stopped declaring, and nothing failed: the sheet `render-schematic.mjs` names in its own
 * usage line drew its switch as the red "unknown block" placeholder, with its wires landing on
 * that. `buck_converter_synchronous.gsim_sch` had the same fault twice over, with
 * `physical-electrical.semiconductor.mosfet_n`.
 *
 * The catalogue is the only source of truth here (write-a-gate, rule 1). This test does not list
 * the known types: it loads `engine-catalog.json` through `loadCatalogFromManifest`, the loader
 * the editor itself uses, so a name resolves here exactly when it resolves on the canvas -- by
 * name, by the `physical-electrical.` prefix, or by an alias the engine declares.
 *
 * A block is any object in a fixture with a string `type` and a string `paradigm`, wherever it is
 * nested, so a block inside a subsystem body or a `.SUBCKT` definition is checked too. The two
 * `spice-subckt` types are the exception, and the only one: an instance draws from the
 * document's own `.SUBCKT` definition and a boundary from the definition that owns it, never from
 * the catalogue (`resolveBlockMetadata` in `canvas/subckt-metadata.ts`).
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { SUBCKT_BOUNDARY_TYPE, isSubcktInstance } from "../canvas/subckt-metadata";
import type { Block } from "../model/types";
import { loadCatalogFromManifest } from "./catalog";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const FIXTURES = join(REPO, "tests", "fixtures");

interface Found {
  path: string;
  type: string;
  paradigm: string;
}

function documents(): string[] {
  return readdirSync(FIXTURES, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".gsim_sch") || name.endsWith(".json"))
    .map((name) => join(FIXTURES, name))
    .sort();
}

function blocksIn(node: unknown, path: string, out: Found[]): Found[] {
  if (Array.isArray(node)) {
    node.forEach((item, i) => blocksIn(item, `${path}[${i}]`, out));
  } else if (node && typeof node === "object") {
    const record = node as Record<string, unknown>;
    if (typeof record.type === "string" && typeof record.paradigm === "string") {
      out.push({ path, type: record.type, paradigm: record.paradigm });
    }
    for (const [key, value] of Object.entries(record)) blocksIn(value, `${path}.${key}`, out);
  }
  return out;
}

function namedByItsDocument(block: Found): boolean {
  const asBlock = { type: block.type, paradigm: block.paradigm } as Pick<
    Block,
    "type" | "paradigm"
  >;
  // A junction dot is the editor's own block: its wire tap inserts one where a wire is tapped
  // (`canvas/wire-tap.ts`), the engine compiles it, and it has no catalogue entry to draw from.
  // The textbook gallery (#536) is drawn with them.
  return (
    isSubcktInstance(asBlock) ||
    block.type === SUBCKT_BOUNDARY_TYPE ||
    block.type === "routing.junction"
  );
}

describe("#477: every fixture names block types the catalogue has", () => {
  const catalog = loadCatalogFromManifest();
  const files = documents();

  it("finds fixtures to check, and blocks in every schematic", () => {
    // A gate that found nothing has checked nothing: a moved directory or a renamed field must
    // fail here, not pass with an empty list.
    expect(files.length).toBeGreaterThan(0);
    const sheets = files.filter((file) => file.endsWith(".gsim_sch"));
    expect(sheets.length).toBeGreaterThan(0);
    const empty = sheets.filter(
      (file) => blocksIn(JSON.parse(readFileSync(file, "utf8")), "", []).length === 0,
    );
    expect(empty.map((file) => relative(REPO, file))).toEqual([]);
  });

  for (const file of files) {
    const label = relative(REPO, file);
    it(`${label}: every block type is in the catalogue`, () => {
      const unknown = blocksIn(JSON.parse(readFileSync(file, "utf8")), "", [])
        .filter((block) => !namedByItsDocument(block) && !(block.type in catalog))
        .map((block) => `${label}${block.path}: unknown block type "${block.type}"`);
      // hint: use the type `apps/frontend/src/library/engine-catalog.json` declares (its
      // `metadata.name`, or one of its `aliases`); that file is generated from the engine.
      expect(unknown, "hint: name a type engine-catalog.json declares").toEqual([]);
    });
  }
});
