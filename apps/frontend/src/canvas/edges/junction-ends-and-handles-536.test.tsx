/**
 * #536, the router findings on hand-drawn sheets:
 *
 * - a wire ending on a junction had no ends on the canvas, so it took no part in the junction
 *   dots or the hops;
 * - an edge was drawn from React Flow's handle box, which can sit a pixel off its port, so the
 *   wire leaned and its neighbouring waypoint was moved to straighten it;
 * - a pinned wire showed its blue waypoint squares all the time, not only when selected;
 * - opening a sheet re-routed every unpinned wire, replacing a path the author drew.
 */
import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { loadCatalogFromManifest } from "../../library/catalog";
import type { Block, ModelDocument, Wire } from "../../model/types";
import { useGraphStore, useLibraryStore } from "../../store";
import { WireEdge } from "./WireEdge";
import { wireEndTips } from "./end-tips";
import { computeHops } from "./hops";
import { computeJunctions } from "./junctions";
import { edgeEnd } from "./wire-path";

function block(id: string, type: string, position: [number, number]): Block {
  return {
    id,
    type,
    position,
    rotation: 0,
    mirror: "none",
    params: {},
    domain: "physical-electrical",
    paradigm: "physical",
  } as unknown as Block;
}

function wire(id: string, from: [string, string], to: [string, string], waypoints = []): Wire {
  return {
    id,
    from: { block: from[0], port: from[1] },
    to: { block: to[0], port: to[1] },
    waypoints: waypoints as Array<[number, number]>,
    pinned: false,
    net: null,
    kind: "physical-electrical",
  };
}

describe("a wire ending on a junction has ends on the canvas (#536)", () => {
  it("the junction's port is where the junction stands", () => {
    const { tips, sides } = wireEndTips([block("j1", "routing.junction", [200, 100])], () => null);
    expect(tips.get("j1:node")).toEqual([200, 100]);
    expect(sides.has("j1:node")).toBe(false);
  });

  it("three wires meeting at a junction draw a dot there, and a crossing wire hops", () => {
    // Three wires meet at the junction at (200, 100); a fourth, of another net, crosses the
    // vertical one below it.
    const tips = new Map<string, [number, number]>([
      ["j1:node", [200, 100]],
      ["a:p", [100, 100]],
      ["b:p", [300, 100]],
      ["c:p", [200, 300]],
      ["d:p", [100, 200]],
      ["e:p", [300, 200]],
    ]);
    const wires = [
      wire("w1", ["a", "p"], ["j1", "node"]),
      wire("w2", ["j1", "node"], ["b", "p"]),
      wire("w3", ["j1", "node"], ["c", "p"]),
      wire("w4", ["d", "p"], ["e", "p"]),
    ];
    const resolve = (w: Wire) => {
      const from = tips.get(`${w.from.block}:${w.from.port}`);
      const to = tips.get(`${w.to.block}:${w.to.port}`);
      return from && to ? ([from, to] as [[number, number], [number, number]]) : null;
    };
    expect(computeJunctions(wires, resolve)).toContainEqual({ x: 200, y: 100 });
    expect([...computeHops(wires, resolve).values()].flat().length).toBe(1);
  });
});

describe("an edge is drawn from its model point (#536)", () => {
  it("takes the model's point when the handle is a pixel or two off", () => {
    expect(edgeEnd([201, 99], [200, 100])).toEqual([200, 100]);
  });

  it("follows the handle when it is far away, as while a block is being dragged", () => {
    expect(edgeEnd([260, 100], [200, 100])).toEqual([260, 100]);
    expect(edgeEnd([201, 99], undefined)).toEqual([201, 99]);
  });

  it("a drifted handle neither leans the wire nor moves its waypoint", () => {
    const w = { ...wire("w1", ["a", "p"], ["b", "p"], [] as never), waypoints: [[200, 300]] };
    const { container } = render(
      <svg aria-hidden="true">
        <WireEdge
          id="w1"
          sourceX={201}
          sourceY={99}
          targetX={400}
          targetY={300}
          data={{ wire: w, tips: { from: [200, 100], to: [400, 300] } } as never}
          selected={false}
          {...({} as never)}
        />
      </svg>,
    );
    const edge = container.querySelector(".wire-edge") as SVGGElement;
    expect(edge.getAttribute("data-orthogonal")).toBe("true");
    const d = (container.querySelector(".wire-edge__path") as SVGPathElement).getAttribute("d");
    expect(d?.replace(/\s+/g, " ")).toMatch(/^M ?200[ ,]100/);
    expect(d).toMatch(/200[ ,]300/);
  });
});

describe("a pinned wire shows its waypoint squares only when selected (#536)", () => {
  const pinned = {
    ...wire("w1", ["a", "p"], ["b", "p"]),
    waypoints: [[200, 300]] as Array<[number, number]>,
    pinned: true,
  };
  const draw = (selected: boolean) =>
    render(
      <svg aria-hidden="true">
        <WireEdge
          id="w1"
          sourceX={200}
          sourceY={100}
          targetX={400}
          targetY={300}
          data={{ wire: pinned }}
          selected={selected}
          {...({} as never)}
        />
      </svg>,
    ).container;

  it("none when the wire is not selected", () => {
    expect(draw(false).querySelectorAll(".wire-edge__pin")).toHaveLength(0);
  });

  it("one per waypoint when it is", () => {
    expect(draw(true).querySelectorAll(".wire-edge__pin")).toHaveLength(1);
  });
});

describe("opening a sheet keeps the paths its author drew (#536)", () => {
  beforeEach(() => {
    useLibraryStore.getState().setCatalog(loadCatalogFromManifest());
  });

  // Two resistors side by side: r1's n tip is (140, 40), r2's p tip is (380, 40).
  const sheet = (waypoints: Array<[number, number]>): ModelDocument =>
    ({
      schema_version: 2,
      model: {
        id: "m",
        name: "m",
        grid: 20,
        params: [],
        blocks: [
          block("r1", "passive.resistor", [0, 0]),
          block("r2", "passive.resistor", [400, 0]),
        ],
        wires: [{ ...wire("w1", ["r1", "n"], ["r2", "p"]), waypoints }],
        lines: [],
        nets: [],
        simulation: {},
        metadata: {},
      },
    }) as unknown as ModelDocument;

  it("a written path that still meets both pins is kept as written", () => {
    const drawn: Array<[number, number]> = [
      [200, 40],
      [200, -100],
      [300, -100],
      [300, 40],
    ];
    useGraphStore.getState().loadDocument(sheet(drawn));
    expect(useGraphStore.getState().document.model.wires[0]?.waypoints).toEqual(drawn);
  });

  it("a written path that no longer meets its pins is routed", () => {
    useGraphStore.getState().loadDocument(sheet([[250, 77]]));
    const routed = useGraphStore.getState().document.model.wires[0]?.waypoints ?? [];
    expect(routed).not.toEqual([[250, 77]]);
  });
});
