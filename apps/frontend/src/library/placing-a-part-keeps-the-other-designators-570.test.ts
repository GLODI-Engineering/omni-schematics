/**
 * #570: placing a part never changes the designator drawn beside another part.
 *
 * The examples store no `label` on their parts; the sheet numbers them where it
 * draws them (`deriveDisplayLabels`): on the buck, the input source is V1 and
 * the gate drive V2. A placed part stores the label `assignRefdes` gives it, and
 * that used to count only stored labels, so a new source took V1 and the
 * example's own sources moved to V2 and V3.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it } from "vitest";

import { useGraphStore } from "../store";
import { loadCatalogFromManifest } from "./catalog";
import { insertCatalogBlock } from "./insert";
import { assignRefdes, deriveDisplayLabels } from "./refdes";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const BUCK = join(REPO_ROOT, "examples", "buck_converter.gsim_sch");
const catalog = loadCatalogFromManifest();

const blocks = () => useGraphStore.getState().document.model.blocks;
const drawn = () => deriveDisplayLabels(blocks());

describe("placing a part on the buck example (#570)", () => {
  beforeEach(() => {
    useGraphStore.getState().loadDocument(JSON.parse(readFileSync(BUCK, "utf8")));
  });

  it("draws the example's sources as V1 and V2 and stores nothing for them", () => {
    expect(drawn().get("vin")).toBe("V1");
    expect(drawn().get("gate_drive")).toBe("V2");
    // Loading writes no label, so an opened sheet is left as its file has it.
    expect(blocks().filter((block) => block.label !== undefined)).toEqual([]);
  });

  it("a placed source takes V3 and the example's sources keep V1 and V2", () => {
    const before = new Map(drawn());
    insertCatalogBlock(catalog["source.voltage.dc"]);

    const placed = blocks().at(-1);
    expect(placed?.type).toBe("source.voltage.dc");
    expect(placed?.label).toBe("V3");

    const after = drawn();
    for (const [id, designator] of before) {
      expect(after.get(id), id).toBe(designator);
    }
    expect(after.get("vin")).toBe("V1");
    expect(after.get("gate_drive")).toBe("V2");
  });

  it("keeps every existing designator across several placements of different kinds", () => {
    const before = new Map(drawn());
    for (const type of [
      "source.voltage.dc",
      "passive.resistor",
      "passive.capacitor",
      "passive.inductor",
      "source.voltage.dc",
    ]) {
      insertCatalogBlock(catalog[type]);
    }
    const after = drawn();
    for (const [id, designator] of before) {
      expect(after.get(id), id).toBe(designator);
    }
    const placed = blocks()
      .slice(-5)
      .map((block) => block.label);
    expect(placed).toEqual(["V3", "R2", "C2", "L2", "V4"]);
    // No two parts are drawn with the same designator.
    const names = [...after.values()];
    expect(new Set(names).size).toBe(names.length);
  });
});

describe("assignRefdes counts drawn designators (#570)", () => {
  it("goes past an unlabelled part's derived number", () => {
    const sheet = [
      { id: "a", type: "passive.resistor", paradigm: "physical-network", params: {} },
      { id: "b", type: "passive.resistor", paradigm: "physical-network", params: {} },
    ] as never;
    expect(assignRefdes("passive.resistor", sheet)).toBe("R3");
  });
});
