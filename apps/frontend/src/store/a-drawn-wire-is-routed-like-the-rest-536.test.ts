import { beforeEach, describe, expect, it } from "vitest";

import { sheetMetrics } from "../canvas/quality/sheet-metrics";
import { loadCatalogFromManifest } from "../library/catalog";
import type { Block, Model, Wire } from "../model/types";
import { rerouteWiresForBlocks } from "./graph";
import { useLibraryStore } from "./library";

/**
 * #536: a wire drawn pin to pin gets the router a moved part's wires get.
 *
 * The buck-boost drawn by mouse showed two faults the metrics count, both at the inductor's lower
 * pin, which faces down like the source's lower pin it was wired to. The router's Z put its
 * middle run between the two pins, so the inductor's lead climbed back over its own pin; and the
 * capacitor's return, drawn after, ran a grid step below the first rail instead of joining it.
 * The placement here is the one that sheet had.
 */
function block(
  id: string,
  type: string,
  position: [number, number],
  rotation: number,
  mirror: "none" | "x" = "none",
): Block {
  return {
    id,
    type,
    paradigm: "physical-network",
    domain: "physical-electrical",
    fidelity: "ideal",
    position,
    rotation,
    mirror,
    params: {},
    ic: {},
  };
}

function wire(id: string, fb: string, fp: string, tb: string, tp: string): Wire {
  return {
    id,
    from: { block: fb, port: fp },
    to: { block: tb, port: tp },
    waypoints: [],
    pinned: false,
    net: null,
    kind: "physical-electrical",
  };
}

function sheet(wires: Wire[]): Model {
  return {
    id: "m",
    name: "m",
    grid: 10,
    params: [],
    blocks: [
      block("vin", "source.voltage.dc", [60, 280], 90),
      block("l1", "passive.inductor", [600, 420], 90),
      block("cout", "passive.capacitor", [880, 280], 270),
      block("gnd", "routing.ground", [60, 660], 0),
    ],
    wires,
    lines: [],
    nets: [],
    simulation: {},
    metadata: {},
  } as unknown as Model;
}

/** Draw `w` onto the sheet the way the canvas does: route it alone, keep the rest. */
function draw(model: Model, w: Wire): void {
  model.wires.push(w);
  rerouteWiresForBlocks(model, new Set([w.from.block, w.to.block]), {
    onlyWires: new Set([w.id]),
  });
}

describe("a wire drawn pin to pin (#536)", () => {
  beforeEach(() => {
    useLibraryStore.setState({ catalog: loadCatalogFromManifest() });
  });

  const metadataFor = (b: Block) => useLibraryStore.getState().catalog[b.type] ?? null;

  it("between two pins facing down, runs below both instead of back over one", () => {
    const model = sheet([wire("ground", "vin", "n", "gnd", "gnd")]);
    draw(model, wire("return", "l1", "n", "vin", "n"));

    expect(sheetMetrics(model, metadataFor).wrongWayLeads).toEqual([]);
  });

  it("joins the rail of its own net rather than running a step beside it", () => {
    const model = sheet([wire("ground", "vin", "n", "gnd", "gnd")]);
    draw(model, wire("return", "l1", "n", "vin", "n"));
    draw(model, wire("output", "cout", "p", "l1", "n"));

    const metrics = sheetMetrics(model, metadataFor, { parallelGap: 40 });
    expect(metrics.wrongWayLeads).toEqual([]);
    expect(metrics.unmergedRuns).toEqual([]);
    // One ground rail: both wires cross the sheet at the same height.
    const railOf = (id: string) => {
      const w = model.wires.find((candidate) => candidate.id === id);
      return w?.waypoints.at(-1)?.[1] ?? w?.waypoints[0]?.[1];
    };
    expect(railOf("output")).toBe(model.wires.find((w) => w.id === "return")?.waypoints[0]?.[1]);
  });

  it("leaves every other wire as it was drawn", () => {
    const model = sheet([wire("ground", "vin", "n", "gnd", "gnd")]);
    draw(model, wire("return", "l1", "n", "vin", "n"));
    const before = structuredClone(model.wires);
    draw(model, wire("output", "cout", "p", "l1", "n"));

    expect(model.wires.slice(0, before.length)).toEqual(before);
  });
});
