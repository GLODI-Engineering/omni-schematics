/**
 * #536: the drawings are held to the metrics.
 *
 * - **The gallery** (`tests/fixtures/gallery/`) is the target: textbook drawings of each
 *   topology, placed by pin tip and wired by hand. Opened as the editor opens them, each has
 *   no wire through a body, no lead drawn back into its symbol, no unmerged same-net run and
 *   no overlap between nets, and no more crossings than its topology needs (recorded in
 *   `metrics-baseline.json`, with the reason in the gallery README). Each also compiles, so a
 *   gallery sheet is a circuit and not only a picture.
 * - **The shipped examples** are not there yet. Their numbers today are recorded as ceilings,
 *   so a router change can only make them better. A change that improves one lowers its
 *   ceiling in `metrics-baseline.json` in the same commit; one that raises a ceiling must buy a
 *   larger drop in a worse fault on the same sheet, and says so (gallery README).
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readDiagnostic } from "@gensim/webview-protocol";
import { beforeAll, describe, expect, it } from "vitest";
import { compileSchematic, initEngine, resetEngineForTests } from "../../engine/engine";
import { deserialize } from "../../file/deserializer";
import type { SheetMetrics } from "./sheet-metrics";
import { measureSheetText } from "./sheet-report";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..", "..");
const GALLERY = join(ROOT, "tests/fixtures/gallery");
const EXAMPLES = join(ROOT, "examples");

interface Counts {
  bodyCrossings: number;
  wrongWayLeads: number;
  unmergedRuns: number;
  crossings: number;
  overlaps: number;
  /** #151: names and values a wire or another symbol is drawn through. */
  labelCrossings: number;
}
const baseline = JSON.parse(readFileSync(join(GALLERY, "metrics-baseline.json"), "utf8")) as {
  gallery: Record<string, { crossings: number }>;
  examples: Record<string, Counts>;
};

function counts(m: SheetMetrics): Counts {
  return {
    bodyCrossings: m.bodyCrossings.length,
    wrongWayLeads: m.wrongWayLeads.length,
    unmergedRuns: m.unmergedRuns.length,
    crossings: m.netCrossings.filter((c) => c.kind === "cross").length,
    overlaps: m.netCrossings.filter((c) => c.kind === "overlap").length,
    labelCrossings: m.labelCrossings.length,
  };
}

const gallery = readdirSync(GALLERY)
  .filter((name) => name.endsWith(".gsim_sch"))
  .sort();
const examples = readdirSync(EXAMPLES)
  .filter((name) => name.endsWith(".gsim_sch"))
  .sort();

describe("the gallery is a textbook drawing (#536)", () => {
  let engine: Awaited<ReturnType<typeof initEngine>>;
  beforeAll(async () => {
    resetEngineForTests();
    engine = await initEngine(
      new Uint8Array(readFileSync(join(ROOT, "packages/gsim-wasm/pkg/gsim_wasm_bg.wasm"))),
    );
  });

  it("has a baseline entry for every sheet, and a sheet for every entry", () => {
    expect(Object.keys(baseline.gallery).sort()).toEqual(gallery);
    expect(Object.keys(baseline.examples).sort()).toEqual(examples);
  });

  for (const name of gallery) {
    it(`${name} meets the targets`, () => {
      const got = counts(measureSheetText(readFileSync(join(GALLERY, name), "utf8")));
      expect(got).toEqual({
        bodyCrossings: 0,
        wrongWayLeads: 0,
        unmergedRuns: 0,
        crossings: baseline.gallery[name]?.crossings,
        overlaps: 0,
        labelCrossings: 0,
      });
    });

    it(`${name} compiles`, () => {
      const document = deserialize(readFileSync(join(GALLERY, name), "utf8"));
      let refused: unknown = null;
      try {
        compileSchematic(engine, document.model);
      } catch (error) {
        refused = readDiagnostic(error) ?? error;
      }
      expect(refused).toBeNull();
    });
  }
});

describe("the shipped examples do not get worse (#536)", () => {
  for (const name of examples) {
    it(name, () => {
      const got = counts(measureSheetText(readFileSync(join(EXAMPLES, name), "utf8")));
      const ceiling = baseline.examples[name] as Counts;
      for (const key of Object.keys(ceiling) as (keyof Counts)[]) {
        expect(got[key], `${name}: ${key}`).toBeLessThanOrEqual(ceiling[key]);
      }
    });
  }
});
