/**
 * #573: a block's name and value can be pinned by hand. A pinned label keeps the face and offset
 * the author gave it: the placer (#151) leaves it alone and still measures it, so a pin that covers
 * a wire is counted in `labelCrossings`. Dragging a selected block's label writes the pin, and
 * **Reset label position** removes it, handing the label back to automatic placement.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { validateGsimSchDocument } from "../generated/validators/gsim-sch";
import engineCatalog from "../library/engine-catalog.json";
import type { Block, BlockMetadata, Model, Wire } from "../model/types";
import { useGraphStore } from "../store";
import { labelCrossings, pinFromDrag, placeLabels } from "./label-placement";
import { BlockSymbol, blockLabelPlan, labelBoxes } from "./nodes/BlockSymbol";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const catalog: Record<string, BlockMetadata> = Object.fromEntries(
  (engineCatalog as unknown as { metadata: BlockMetadata }[]).map((entry) => [
    entry.metadata.name,
    entry.metadata,
  ]),
);
const metadataFor = (block: Block) => catalog[block.type] ?? null;
const RESISTOR = catalog["passive.resistor"] as BlockMetadata;

function block(id: string, type: string, position: [number, number], extra = {}): Block {
  return {
    id,
    type,
    paradigm: "physical-network",
    domain: "physical-electrical",
    fidelity: "ideal",
    position,
    rotation: 0,
    mirror: "none",
    params: type === "passive.resistor" ? { R: 10000 } : {},
    ic: {},
    ...extra,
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

/** The resistor's name box on `side`, in sheet coordinates. */
function nameBox(side: "top" | "bottom" | "left" | "right") {
  const plan = blockLabelPlan(RESISTOR, 0, "none", { R: 10000 }, [200, 200], "R1", side);
  const box = labelBoxes(plan)[0];
  if (!box) throw new Error("the resistor draws no name");
  return { ...box, x: box.x + 200, y: box.y + 200 };
}

/** A resistor whose default face, below it, has a wire run through its name. */
function sheet(pin?: Block["label_pin"]): { model: Model; labels: Map<string, string> } {
  const below = nameBox("bottom");
  const y = Math.round(below.y + below.height / 2);
  return {
    model: {
      blocks: [
        block("r1", "passive.resistor", [200, 200], pin ? { label_pin: pin } : {}),
        block("ja", "routing.junction", [120, y]),
        block("jb", "routing.junction", [420, y]),
      ],
      wires: [wire("w", "ja", "jb")],
      grid: 20,
    } as unknown as Model,
    labels: new Map([["r1", "R1"]]),
  };
}

describe("a pinned label (#573)", () => {
  it("is moved off a covered face when it is not pinned", () => {
    const { model, labels } = sheet();
    expect(placeLabels(model, metadataFor, labels).get("r1")).toBe("top");
    expect(labelCrossings(model, metadataFor, labels)).toEqual([]);
  });

  it("stays on the face it is pinned to, and the wire through it is counted", () => {
    const { model, labels } = sheet({ side: "bottom" });
    expect(placeLabels(model, metadataFor, labels).get("r1")).toBe("bottom");
    expect(labelCrossings(model, metadataFor, labels)).toContainEqual({
      block: "r1",
      text: "R1",
      wire: "w",
    });
  });

  it("is measured where its offset puts it", () => {
    // Pinned below, but moved 40 units further down: clear of the wire.
    const { model, labels } = sheet({ side: "bottom", offset: [0, 40] });
    expect(labelCrossings(model, metadataFor, labels)).toEqual([]);
  });

  it("is a valid document field, and a wrong face is refused", () => {
    const doc = JSON.parse(
      readFileSync(join(REPO_ROOT, "examples", "sensed_series_rl.gsim_sch"), "utf8"),
    );
    const r1 = doc.model.blocks.find((b: Block) => b.id === "r1");
    r1.label_pin = { side: "left", offset: [-4, 10] };
    expect(validateGsimSchDocument(doc)).toBe(true);
    r1.label_pin = { side: "middle" };
    expect(validateGsimSchDocument(doc)).toBe(false);
  });
});

describe("dragging a label writes its pin (#573)", () => {
  const r1 = block("r1", "passive.resistor", [200, 200]);
  const from = { side: "bottom" as const, offset: [0, 0] as const };

  it("keeps the face and records the offset for a short drag", () => {
    expect(pinFromDrag(r1, RESISTOR, "R1", from, [12, 6])).toEqual({
      side: "bottom",
      offset: [12, 6],
    });
  });

  it("changes face when the text lands nearer another face's own place", () => {
    const top = nameBox("top");
    const bottom = nameBox("bottom");
    const toTop: [number, number] = [
      Math.round(top.x + top.width / 2 - (bottom.x + bottom.width / 2)),
      Math.round(top.y + top.height / 2 - (bottom.y + bottom.height / 2)),
    ];
    expect(pinFromDrag(r1, RESISTOR, "R1", from, toTop)).toEqual({ side: "top" });
  });

  it("adds to an offset already pinned", () => {
    expect(pinFromDrag(r1, RESISTOR, "R1", { side: "bottom", offset: [12, 6] }, [-2, 4])).toEqual({
      side: "bottom",
      offset: [10, 10],
    });
  });
});

describe("the label is drawn where it is pinned (#573)", () => {
  it("translates the name and value by the offset", () => {
    const { getByTestId } = render(
      <BlockSymbol
        metadata={RESISTOR}
        rotation={0}
        mirror="none"
        params={{ R: 10000 }}
        label="R1"
        labelSide="bottom"
        labelOffset={[12, 6]}
      />,
    );
    const group = getByTestId("block-labels");
    expect(group.getAttribute("transform")).toBe("translate(12 6)");
    expect(group.textContent).toContain("R1");
  });
});

describe("pinning and unpinning is one undo step each (#573)", () => {
  beforeEach(() => {
    useGraphStore.setState(useGraphStore.getInitialState());
    const doc = JSON.parse(
      readFileSync(join(REPO_ROOT, "examples", "sensed_series_rl.gsim_sch"), "utf8"),
    );
    useGraphStore.getState().loadDocument(doc);
  });

  const r1 = () =>
    useGraphStore.getState().document.model.blocks.find((b) => b.id === "r1") as Block;

  it("writes the pin, removes it, and undo brings it back", () => {
    const graph = useGraphStore.getState();
    graph.transact("pin label", () => graph.setLabelPin("r1", { side: "top", offset: [0, -8] }));
    expect(r1().label_pin).toEqual({ side: "top", offset: [0, -8] });
    graph.transact("unpin label", () => graph.setLabelPin("r1", undefined));
    expect("label_pin" in r1()).toBe(false);
    useGraphStore.getState().undo();
    expect(r1().label_pin).toEqual({ side: "top", offset: [0, -8] });
  });
});
