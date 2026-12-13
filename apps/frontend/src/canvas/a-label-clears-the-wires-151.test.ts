/**
 * #151: a block's name and value are placed after routing, on a face the drawn wires leave clear,
 * and what is still covered is counted by the sheet metrics.
 *
 * A resistor drawn horizontally puts `R1` and `10 kΩ` below itself. A wire run through that text
 * (here between two junctions, so it does not touch the resistor) used to cover it; the label now
 * goes to the next face, above, and the metric that would have counted it reads zero.
 */
import { describe, expect, it } from "vitest";

import engineCatalog from "../library/engine-catalog.json";
import type { Block, BlockMetadata, Model, Wire } from "../model/types";
import { labelCrossings, placeLabels } from "./label-placement";
import { blockLabelPlan, labelBoxes } from "./nodes/BlockSymbol";
import { sheetMetrics } from "./quality/sheet-metrics";
import { labelCrossingsOf } from "./quality/sheet-report";

const catalog: Record<string, BlockMetadata> = Object.fromEntries(
  (engineCatalog as unknown as { metadata: BlockMetadata }[]).map((entry) => [
    entry.metadata.name,
    entry.metadata,
  ]),
);
const metadataFor = (block: Block) => catalog[block.type] ?? null;

function block(id: string, type: string, position: [number, number], params = {}): Block {
  return {
    id,
    type,
    paradigm: "physical",
    domain: "electrical",
    fidelity: "ideal",
    position,
    rotation: 0,
    mirror: "none",
    params,
    ic: {},
  } as unknown as Block;
}

function wire(id: string, from: string, to: string): Wire {
  return {
    id,
    from: { block: from, port: "node" },
    to: { block: to, port: "node" },
    waypoints: [],
    pinned: true,
    net: null,
    kind: "physical-electrical",
  };
}

/** A resistor, and a wire between two junctions through the middle of the text below it. */
function sheet(): { model: Model; labels: Map<string, string> } {
  const resistor = block("r1", "passive.resistor", [200, 200], { R: 10000 });
  const labels = new Map([["r1", "R1"]]);
  const plan = blockLabelPlan(
    catalog["passive.resistor"] as BlockMetadata,
    0,
    "none",
    resistor.params,
    resistor.position,
    "R1",
  );
  const [name] = labelBoxes(plan);
  if (!name) throw new Error("the resistor draws no name");
  const y = Math.round(200 + name.y + name.height / 2);
  return {
    model: {
      blocks: [
        resistor,
        block("ja", "routing.junction", [120, y]),
        block("jb", "routing.junction", [420, y]),
      ],
      wires: [wire("w", "ja", "jb")],
      grid: 20,
    } as unknown as Model,
    labels,
  };
}

describe("a block's label clears the wires (#151)", () => {
  it("leaves its default face, below the part, for the top", () => {
    const { model, labels } = sheet();
    const plan = blockLabelPlan(
      catalog["passive.resistor"] as BlockMetadata,
      0,
      "none",
      { R: 10000 },
      [200, 200],
      "R1",
    );
    expect(plan.labelSide).toBe("bottom");
    expect(placeLabels(model, metadataFor, labels).get("r1")).toBe("top");
  });

  it("moves to a clear face, and the metric counts nothing", () => {
    const { model, labels } = sheet();
    expect(labelCrossings(model, metadataFor, labels)).toEqual([]);
    expect(sheetMetrics(model, metadataFor, { labels: labelCrossingsOf }).labelCrossings).toEqual(
      [],
    );
  });

  it("is counted when no face is clear", () => {
    const { model, labels } = sheet();
    // Box the resistor in: a wire through every face's text.
    const resistor = model.blocks[0] as Block;
    const meta = catalog["passive.resistor"] as BlockMetadata;
    const add: Block[] = [];
    const wires: Wire[] = [];
    for (const side of ["top", "left", "right"] as const) {
      const plan = blockLabelPlan(meta, 0, "none", resistor.params, resistor.position, "R1", side);
      const [box] = labelBoxes(plan);
      if (!box) continue;
      const y = Math.round(200 + box.y + box.height / 2);
      const x0 = Math.round(200 + box.x - 40);
      const x1 = Math.round(200 + box.x + box.width + 40);
      add.push(
        block(`a${side}`, "routing.junction", [x0, y]),
        block(`b${side}`, "routing.junction", [x1, y]),
      );
      wires.push(wire(`w${side}`, `a${side}`, `b${side}`));
    }
    model.blocks.push(...add);
    model.wires.push(...wires);
    const left = labelCrossings(model, metadataFor, labels);
    expect(left.length).toBeGreaterThan(0);
    expect(left[0]).toMatchObject({ block: "r1" });
  });
});
