/**
 * #577: deleting a part never changes the designator drawn beside another part.
 *
 * An unlabelled part is numbered by its place in the sheet (`deriveDisplayLabels`), so on the
 * buck example, deleting the input source V1 used to draw the gate drive as V1. The parts the
 * edit would renumber now store the designator they were drawn with, in the same edit.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it } from "vitest";

import type { Block } from "../model/types";
import { useGraphStore } from "../store";
import { deriveDisplayLabels, designatorSnapshot, keepDrawnDesignators } from "./refdes";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const BUCK = join(REPO_ROOT, "examples", "buck_converter.gsim_sch");

const graph = () => useGraphStore.getState();
const blocks = () => graph().document.model.blocks;
const drawn = () => deriveDisplayLabels(blocks());
const stored = () =>
  Object.fromEntries(
    blocks()
      .filter((block) => block.label !== undefined)
      .map((block) => [block.id, block.label]),
  );

/** The path every sheet edit takes (`mutateActiveModel` in App.tsx, at the top sheet). */
function deleteAsTheSheetDoes(ids: string[]): void {
  graph().transact("delete selection", () => {
    graph().mutateModelAtPath([], (model) => {
      const idSet = new Set(ids);
      model.blocks = model.blocks.filter((block) => !idSet.has(block.id));
      model.wires = model.wires.filter(
        (wire) => !idSet.has(wire.from.block) && !idSet.has(wire.to.block),
      );
    });
  });
}

describe("deleting a part on the buck example (#577)", () => {
  beforeEach(() => {
    graph().loadDocument(JSON.parse(readFileSync(BUCK, "utf8")));
  });

  it("the gate drive keeps V2 when the input source is deleted", () => {
    expect(drawn().get("gate_drive")).toBe("V2");
    deleteAsTheSheetDoes(["vin"]);
    expect(drawn().get("gate_drive")).toBe("V2");
    // Only the part that would have moved stores its name.
    expect(stored()).toEqual({ gate_drive: "V2" });
  });

  it("the store's own deleteBlocks keeps it too", () => {
    graph().transact("delete", () => graph().deleteBlocks(["vin"]));
    expect(drawn().get("gate_drive")).toBe("V2");
  });

  it("deleting several parts keeps every remaining designator", () => {
    const before = new Map(drawn());
    deleteAsTheSheetDoes(["vin", "rload", "dfw"]);
    for (const [id, designator] of drawn()) {
      expect(designator, id).toBe(before.get(id));
    }
  });

  it("an edit that moves no designator stores nothing", () => {
    graph().transact("move", () => graph().moveBlocks(["l1"], [20, 0]));
    deleteAsTheSheetDoes(["gate_drive"]);
    expect(stored()).toEqual({});
  });

  it("undo takes the stored name back with the deleted part", () => {
    deleteAsTheSheetDoes(["vin"]);
    graph().undo();
    expect(stored()).toEqual({});
    expect(drawn().get("vin")).toBe("V1");
    expect(drawn().get("gate_drive")).toBe("V2");
  });
});

describe("keepDrawnDesignators (#577)", () => {
  const part = (id: string, type: string, label?: string) =>
    ({ id, type, paradigm: "physical-network", params: {}, label }) as Block;

  it("lets a part move when another part now stores its name", () => {
    const before = [part("a", "passive.resistor"), part("b", "passive.resistor")];
    // The author names `a` "R2", so `b`, drawn as R2, becomes R1.
    const after = [part("a", "passive.resistor", "R2"), part("b", "passive.resistor")];
    expect(keepDrawnDesignators(designatorSnapshot(before), after)).toBe(after);
  });

  it("lets a part move when its own type changed prefix", () => {
    const before = [part("a", "passive.resistor"), part("b", "passive.resistor")];
    const after = [part("a", "passive.resistor"), part("b", "passive.capacitor")];
    expect(keepDrawnDesignators(designatorSnapshot(before), after)).toBe(after);
  });

  it("does not put back a label the author cleared", () => {
    const before = [part("a", "passive.resistor", "Rsense"), part("b", "passive.resistor")];
    const after = [part("a", "passive.resistor"), part("b", "passive.resistor")];
    const kept = keepDrawnDesignators(designatorSnapshot(before), after);
    expect(kept.find((block) => block.id === "a")?.label).toBeUndefined();
  });
});
