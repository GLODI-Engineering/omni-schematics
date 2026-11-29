/**
 * FE-03: graph store tests
 * Uses useGraphStore.getState() — no createGraph factory needed.
 */

import fc from "fast-check";
import { beforeEach, describe, expect, it } from "vitest";
import { getMetadataPortCenters } from "../canvas/nodes/port-hit-test";
import type { Block, BlockMetadata } from "../model/types";
import { useGraphStore } from "./graph";
import { useLibraryStore } from "./library";

function resetStore() {
  useGraphStore.setState(useGraphStore.getInitialState());
  useLibraryStore.setState({ catalog: {} });
}

beforeEach(() => {
  resetStore();
});

function isOrthogonal(points: Array<[number, number]>): boolean {
  for (let i = 0; i < points.length - 1; i += 1) {
    const current = points[i];
    const next = points[i + 1];
    if (!current || !next) {
      return false;
    }
    if (current[0] !== next[0] && current[1] !== next[1]) {
      return false;
    }
  }
  return true;
}

describe("FE-03: graph store", () => {
  it("addBlock: block appears in store", () => {
    const store = useGraphStore.getState();
    store.transact("add", () => {
      store.addBlock({
        id: "b1",
        type: "signal.step",
        position: [0, 0],
        rotation: 0,
        mirror: "none",
        params: {},
      });
    });
    const blocks = useGraphStore.getState().document.model.blocks;
    expect(blocks.some((b) => b.id === "b1")).toBe(true);
  });

  it("moveBlocks: only position changes", () => {
    const store = useGraphStore.getState();
    store.transact("add", () => {
      store.addBlock({
        id: "b1",
        type: "signal.step",
        position: [10, 10],
        rotation: 0,
        mirror: "none",
        params: {},
      });
    });
    store.transact("move", () => {
      store.moveBlocks(["b1"], [5, 5]);
    });
    const block = useGraphStore.getState().document.model.blocks.find((b) => b.id === "b1")!;
    expect(block.position).toEqual([15, 15]);
    expect(block.type).toBe("signal.step");
  });

  it("deleteBlocks: block and its connected wires are removed", () => {
    const store = useGraphStore.getState();
    store.transact("setup", () => {
      store.addBlock({
        id: "b1",
        type: "signal.step",
        position: [0, 0],
        rotation: 0,
        mirror: "none",
        params: {},
      });
      store.addBlock({
        id: "b2",
        type: "control.gain",
        position: [100, 0],
        rotation: 0,
        mirror: "none",
        params: {},
      });
      store.addWire({
        id: "w1",
        from: { block: "b1", port: "out" },
        to: { block: "b2", port: "in" },
        waypoints: [],
        pinned: false,
      });
    });
    store.transact("delete", () => {
      store.deleteBlocks(["b1"]);
    });
    const state = useGraphStore.getState();
    expect(state.document.model.blocks.find((b) => b.id === "b1")).toBeUndefined();
    expect(state.document.model.wires.find((w) => w.id === "w1")).toBeUndefined();
  });

  it("float coordinate write throws in dev mode", () => {
    const store = useGraphStore.getState();
    expect(() => {
      store.transact("bad", () => {
        store.addBlock({
          id: "b1",
          type: "signal.step",
          position: [1.5, 0],
          rotation: 0,
          mirror: "none",
          params: {},
        });
      });
    }).toThrow();
  });

  it("undo restores previous state", () => {
    const store = useGraphStore.getState();
    store.transact("add", () => {
      store.addBlock({
        id: "b1",
        type: "signal.step",
        position: [0, 0],
        rotation: 0,
        mirror: "none",
        params: {},
      });
    });
    expect(useGraphStore.getState().document.model.blocks).toHaveLength(1);
    useGraphStore.getState().undo();
    expect(useGraphStore.getState().document.model.blocks).toHaveLength(0);
  });

  it("redo re-applies the undone frame", () => {
    const store = useGraphStore.getState();
    store.transact("add", () => {
      store.addBlock({
        id: "b1",
        type: "signal.step",
        position: [0, 0],
        rotation: 0,
        mirror: "none",
        params: {},
      });
    });
    useGraphStore.getState().undo();
    useGraphStore.getState().redo();
    expect(useGraphStore.getState().document.model.blocks).toHaveLength(1);
  });

  it("new mutation after undo clears the redo stack", () => {
    const store = useGraphStore.getState();
    store.transact("add", () => {
      store.addBlock({
        id: "b1",
        type: "signal.step",
        position: [0, 0],
        rotation: 0,
        mirror: "none",
        params: {},
      });
    });
    useGraphStore.getState().undo();
    useGraphStore.getState().transact("add2", () => {
      useGraphStore.getState().addBlock({
        id: "b2",
        type: "control.gain",
        position: [0, 0],
        rotation: 0,
        mirror: "none",
        params: {},
      });
    });
    expect(useGraphStore.getState().redoStack).toHaveLength(0);
  });

  it("random mutations → undo × N restores initial state", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            id: fc.nat(50).map((n) => `b${n}`),
            x: fc.integer({ min: 0, max: 100 }),
            y: fc.integer({ min: 0, max: 100 }),
          }),
          { minLength: 1, maxLength: 5 },
        ),
        (specs) => {
          resetStore();
          const dedupedSpecs = specs.filter((s, i) => specs.findIndex((x) => x.id === s.id) === i);
          for (const s of dedupedSpecs) {
            useGraphStore.getState().transact("add", () => {
              useGraphStore.getState().addBlock({
                id: s.id,
                type: "signal.step",
                position: [s.x * 2, s.y * 2],
                rotation: 0,
                mirror: "none",
                params: {},
              });
            });
          }
          for (let i = 0; i < dedupedSpecs.length; i++) {
            useGraphStore.getState().undo();
          }
          expect(useGraphStore.getState().document.model.blocks).toHaveLength(0);
        },
      ),
      { numRuns: 50 },
    );
  });

  it("setParam: only the targeted param changes", () => {
    const store = useGraphStore.getState();
    store.transact("add", () => {
      store.addBlock({
        id: "b1",
        type: "control.gain",
        position: [0, 0],
        rotation: 0,
        mirror: "none",
        params: { k: 1 },
      });
    });
    store.transact("setParam", () => {
      store.setParam("b1", "k", 5);
    });
    const block = useGraphStore.getState().document.model.blocks.find((b) => b.id === "b1")!;
    expect(block.params.k).toBe(5);
    expect(block.type).toBe("control.gain");
  });

  it("mutateModelAtPath: mutates nested subsystem model only", () => {
    const store = useGraphStore.getState();
    store.loadDocument({
      schema_version: 2,
      model: {
        id: "root",
        name: "Root",
        grid: 10,
        params: [],
        blocks: [
          {
            id: "sub-1",
            type: "hierarchy.subsystem.virtual",
            paradigm: "hierarchy",
            domain: "signal",
            fidelity: "n_a",
            position: [0, 0],
            rotation: 0,
            mirror: "none",
            params: {},
            ic: {},
            subsystem: {
              id: "sub-1-inner",
              name: "Sub",
              grid: 10,
              params: [],
              blocks: [],
              wires: [],
              lines: [],
              nets: [],
              simulation: {},
              metadata: {},
              ports: [],
              parent_param_aliases: [],
            },
          },
        ],
        wires: [],
        lines: [],
        nets: [],
        simulation: {},
        metadata: {},
      },
    });

    store.transact("nested mutate", () => {
      store.mutateModelAtPath(["sub-1"], (model) => {
        model.blocks.push({
          id: "inner-a",
          type: "signal.step",
          paradigm: "signal-flow",
          domain: "signal",
          fidelity: "functional",
          position: [10, 10],
          rotation: 0,
          mirror: "none",
          params: {},
          ic: {},
        });
      });
    });

    const doc = useGraphStore.getState().document;
    const rootIds = doc.model.blocks.map((b) => b.id);
    expect(rootIds).toEqual(["sub-1"]);
    const nested = doc.model.blocks[0]?.subsystem?.blocks.map((b) => b.id);
    expect(nested).toEqual(["inner-a"]);
  });

  it("mutateModelAtPath: invalid path is a no-op", () => {
    const store = useGraphStore.getState();
    const before = structuredClone(store.document);
    store.transact("invalid nested mutate", () => {
      store.mutateModelAtPath(["does-not-exist"], (model) => {
        model.name = "Should not apply";
      });
    });
    expect(useGraphStore.getState().document).toEqual(before);
  });

  it("FE-109: moved-wire reroute keeps untouched endpoint fixed and orthogonal", () => {
    const store = useGraphStore.getState();
    store.loadDocument({
      schema_version: 2,
      model: {
        id: "m1",
        name: "reroute",
        grid: 10,
        params: [],
        blocks: [
          {
            id: "j-a",
            type: "routing.junction",
            paradigm: "routing",
            domain: "signal",
            fidelity: "n_a",
            position: [0, 0],
            rotation: 0,
            mirror: "none",
            params: {},
            ic: {},
          },
          {
            id: "j-b",
            type: "routing.junction",
            paradigm: "routing",
            domain: "signal",
            fidelity: "n_a",
            position: [100, 80],
            rotation: 0,
            mirror: "none",
            params: {},
            ic: {},
          },
          {
            id: "j-obstacle",
            type: "routing.junction",
            paradigm: "routing",
            domain: "signal",
            fidelity: "n_a",
            position: [40, 20],
            rotation: 0,
            mirror: "none",
            params: {},
            ic: {},
          },
        ],
        wires: [
          {
            id: "w1",
            from: { block: "j-a", port: "node" },
            to: { block: "j-b", port: "node" },
            waypoints: [
              [20, 0],
              [20, 80],
            ],
            pinned: false,
            net: null,
            kind: "signal",
          },
        ],
        lines: [],
        nets: [],
        simulation: {},
        metadata: {},
      },
    });

    store.transact("move source junction", () => {
      store.moveBlocks(["j-a"], [20, 20]);
    });

    const doc = useGraphStore.getState().document.model;
    const wire = doc.wires.find((candidate) => candidate.id === "w1");
    expect(wire).toBeTruthy();
    const points: Array<[number, number]> = [[20, 20], ...(wire?.waypoints ?? []), [100, 80]];

    expect(points[0]).toEqual([20, 20]);
    expect(points[points.length - 1]).toEqual([100, 80]);
    expect(isOrthogonal(points)).toBe(true);
  });
});

/**
 * FE-20 acceptance, end-to-end through `rerouteWiresForBlocks` — the criterion
 * the deleted `cleanup.ts` claimed but never implemented (it read block
 * positions only, never port data).
 */
describe("FE-20: post-move reroute respects each port's facing direction", () => {
  function metadataWithPort(side: "left" | "right" | "top" | "bottom"): BlockMetadata {
    return {
      name: "test.block",
      label: "Test",
      version: 1,
      category: "signal",
      description: "",
      paradigm: "signal",
      domain: "signal",
      fidelities: [],
      ports: {
        inputs: [{ id: "in", label: "in", kind: { domain: "signal" }, side, offset: 20 }],
        outputs: [{ id: "out", label: "out", kind: { domain: "signal" }, side, offset: 20 }],
      },
      params: [],
      symbol: { bbox: [60, 40], shape: "rect" },
      behavior: {
        causality: "causal",
        domain: "signal",
        state_count: 0,
        equation_template: "",
      },
    } as unknown as BlockMetadata;
  }

  function block(id: string, type: string, position: [number, number]): Block {
    return {
      id,
      type,
      paradigm: "signal",
      domain: "signal",
      fidelity: "n_a",
      position,
      rotation: 0,
      mirror: "none",
      params: {},
      ic: {},
    } as unknown as Block;
  }

  it.each([
    ["right" as const, "h" as const],
    ["left" as const, "h" as const],
    ["top" as const, "v" as const],
    ["bottom" as const, "v" as const],
  ])("a %s-facing source port emits a %s first segment after a move", (side, expectedAxis) => {
    useLibraryStore.setState({
      catalog: { "test.src": metadataWithPort(side), "test.dst": metadataWithPort("left") },
    });

    const store = useGraphStore.getState();
    store.loadDocument({
      schema_version: 2,
      model: {
        id: "m1",
        name: "facing",
        grid: 10,
        params: [],
        blocks: [block("src", "test.src", [0, 0]), block("dst", "test.dst", [400, 300])],
        wires: [
          {
            id: "w1",
            from: { block: "src", port: "out" },
            to: { block: "dst", port: "in" },
            // A stale continuation bias pointing along the *other* axis: this is
            // what `inferRouteDir` would have picked, and it must not win.
            waypoints: expectedAxis === "h" ? [[0, 200]] : [[200, 0]],
            pinned: false,
            net: null,
            kind: "signal",
          },
        ],
        lines: [],
        nets: [],
        simulation: {},
        metadata: {},
      },
    });

    store.transact("move source", () => {
      store.moveBlocks(["src"], [40, 40]);
    });

    const wire = useGraphStore.getState().document.model.wires.find((w) => w.id === "w1");
    const from = portStubTip("src");
    const to = portStubTip("dst");
    const points: Array<[number, number]> = [from, ...(wire?.waypoints ?? []), to];

    expect(isOrthogonal(points)).toBe(true);
    const a = points[0];
    const b = points[1];
    expect(a).toBeTruthy();
    expect(b).toBeTruthy();
    if (!a || !b) return;
    expect(a[0] === b[0] ? "v" : "h").toBe(expectedAxis);
  });

  it("a wire also arrives at the destination port along that port's axis", () => {
    // Both ports face horizontally, so a single L cannot satisfy both ends —
    // the router must emit the mid-rail Z.
    useLibraryStore.setState({
      catalog: { "test.src": metadataWithPort("right"), "test.dst": metadataWithPort("left") },
    });

    const store = useGraphStore.getState();
    store.loadDocument({
      schema_version: 2,
      model: {
        id: "m1",
        name: "arrival",
        grid: 10,
        params: [],
        blocks: [block("src", "test.src", [0, 0]), block("dst", "test.dst", [400, 300])],
        wires: [
          {
            id: "w1",
            from: { block: "src", port: "out" },
            to: { block: "dst", port: "in" },
            waypoints: [],
            pinned: false,
            net: null,
            kind: "signal",
          },
        ],
        lines: [],
        nets: [],
        simulation: {},
        metadata: {},
      },
    });

    store.transact("move destination", () => {
      store.moveBlocks(["dst"], [40, 40]);
    });

    const wire = useGraphStore.getState().document.model.wires.find((w) => w.id === "w1");
    const points: Array<[number, number]> = [
      portStubTip("src"),
      ...(wire?.waypoints ?? []),
      portStubTip("dst"),
    ];

    expect(isOrthogonal(points)).toBe(true);
    const penultimate = points[points.length - 2];
    const last = points[points.length - 1];
    expect(penultimate).toBeTruthy();
    expect(last).toBeTruthy();
    if (!penultimate || !last) return;
    expect(penultimate[0] === last[0] ? "v" : "h").toBe("h");
  });

  function portStubTip(blockId: string): [number, number] {
    const model = useGraphStore.getState().document.model;
    const target = model.blocks.find((candidate) => candidate.id === blockId);
    if (!target) throw new Error(`missing block ${blockId}`);
    const metadata = useLibraryStore.getState().catalog[target.type];
    if (!metadata) throw new Error(`missing metadata ${target.type}`);
    const portId = blockId === "src" ? "out" : "in";
    const entry = getMetadataPortCenters(target, metadata).find((p) => p.id === portId);
    if (!entry) throw new Error(`missing port ${portId}`);
    return [Math.round(entry.stubTip.x), Math.round(entry.stubTip.y)];
  }
});

/**
 * A rail lands on the grid; a port's stub tip does not. So a legal route could
 * be drawn one unit from another net's terminal -- the same pixel at every
 * zoom. When that terminal carries a junction dot, the dot lands on the
 * passing wire and reads as a connection to it. A snubber was reported as
 * short-circuited across a switch for exactly this reason, with the netlist
 * correct all along: the drain run passed at y=380 and the source node sat at
 * y=381.
 */
describe("a wire keeps clear of terminals belonging to other nets", () => {
  function twoPortMetadata(): BlockMetadata {
    return {
      name: "test.block",
      label: "Test",
      version: 1,
      category: "signal",
      description: "",
      paradigm: "signal",
      domain: "signal",
      fidelities: [],
      ports: {
        inputs: [{ id: "in", label: "in", kind: { domain: "signal" }, side: "left", offset: 20 }],
        outputs: [
          { id: "out", label: "out", kind: { domain: "signal" }, side: "right", offset: 20 },
        ],
      },
      params: [],
      symbol: { bbox: [60, 40], shape: "rect" },
      behavior: { causality: "causal", domain: "signal", state_count: 0, equation_template: "" },
    } as unknown as BlockMetadata;
  }

  function node(id: string, position: [number, number]): Block {
    return {
      id,
      type: "test.block",
      paradigm: "signal",
      domain: "signal",
      fidelity: "n_a",
      position,
      rotation: 0,
      mirror: "none",
      params: {},
      ic: {},
    } as unknown as Block;
  }

  it("never runs within the clearance of a foreign terminal", () => {
    useLibraryStore.setState({ catalog: { "test.block": twoPortMetadata() } });
    const store = useGraphStore.getState();
    store.loadDocument({
      schema_version: 2,
      model: {
        id: "m1",
        name: "clearance",
        grid: 10,
        params: [],
        blocks: [
          node("a", [0, 0]),
          node("b", [600, 0]),
          node("c", [0, 300]),
          node("d", [600, 300]),
        ],
        // Two independent nets whose natural routes run through the same band.
        wires: [
          {
            id: "w1",
            from: { block: "a", port: "out" },
            to: { block: "d", port: "in" },
            waypoints: [],
            pinned: false,
            net: null,
            kind: "signal",
          },
          {
            id: "w2",
            from: { block: "c", port: "out" },
            to: { block: "b", port: "in" },
            waypoints: [],
            pinned: false,
            net: null,
            kind: "signal",
          },
        ],
        lines: [],
        nets: [],
        simulation: {},
        metadata: {},
      },
    });

    const model = useGraphStore.getState().document.model;
    const tipOf = (blockId: string, portId: string): [number, number] => {
      const target = model.blocks.find((candidate) => candidate.id === blockId);
      if (!target) throw new Error(`missing block ${blockId}`);
      const metadata = useLibraryStore.getState().catalog[target.type];
      if (!metadata) throw new Error("missing metadata");
      const entry = getMetadataPortCenters(target, metadata).find((e) => e.id === portId);
      if (!entry) throw new Error(`missing port ${portId}`);
      return [Math.round(entry.stubTip.x), Math.round(entry.stubTip.y)];
    };

    // The clearance the store applies. A run closer than this to a terminal of
    // another net is the ambiguous case: near enough to read as touching, far
    // enough that nothing says it does.
    const CLEARANCE = 8;
    const distanceToSegment = (
      p: [number, number],
      a: [number, number],
      b: [number, number],
    ): number => {
      if (a[1] === b[1]) {
        const lo = Math.min(a[0], b[0]);
        const hi = Math.max(a[0], b[0]);
        if (p[0] < lo || p[0] > hi) return Number.POSITIVE_INFINITY;
        return Math.abs(p[1] - a[1]);
      }
      const lo = Math.min(a[1], b[1]);
      const hi = Math.max(a[1], b[1]);
      if (p[1] < lo || p[1] > hi) return Number.POSITIVE_INFINITY;
      return Math.abs(p[0] - a[0]);
    };

    for (const wire of model.wires) {
      const foreign =
        wire.id === "w1"
          ? [tipOf("c", "out"), tipOf("b", "in")]
          : [tipOf("a", "out"), tipOf("d", "in")];
      const points: Array<[number, number]> = [
        tipOf(wire.from.block, wire.from.port),
        ...wire.waypoints.map(([x, y]) => [x, y] as [number, number]),
        tipOf(wire.to.block, wire.to.port),
      ];
      for (let i = 0; i < points.length - 1; i++) {
        const a = points[i];
        const b = points[i + 1];
        if (!a || !b) continue;
        for (const terminal of foreign) {
          const gap = distanceToSegment(terminal, a, b);
          // Either comfortably clear, or exactly on it -- never a hair away.
          expect(gap === 0 || gap >= CLEARANCE, `${wire.id} gap ${gap}`).toBe(true);
        }
      }
    }
  });
});

describe("a block's typed fields (#222)", () => {
  const sheet = () => useGraphStore.getState().document.model;
  /** Every mutation goes through `transact`, which the store requires and the undo stack needs. */
  const setField = (field: "source" | "build", value: string) => {
    const graph = useGraphStore.getState();
    graph.transact(`set ${field}`, () => {
      graph.setBlockField("CTRL", field, value);
    });
  };

  beforeEach(() => {
    useGraphStore.getState().loadDocument({
      schema_version: 2,
      model: {
        id: "m",
        name: "m",
        grid: 10,
        params: [],
        blocks: [
          {
            id: "CTRL",
            type: "extensibility.cscript",
            paradigm: "signal-flow",
            domain: "signal",
            fidelity: "ideal",
            position: [0, 0],
            rotation: 0,
            mirror: "none",
            params: { lib: "build/ctrl.so" },
            ic: {},
          },
        ],
        wires: [],
        lines: [],
        nets: [],
        simulation: {},
        metadata: {},
      },
    } as never);
  });

  it("writes `source` beside `params`, not into it", () => {
    // The difference that matters: a fidelity swap rewrites the parameter table, and the file
    // a user edits must survive that.
    setField("source", "firmware/control_law.c");
    const block = sheet().blocks[0] as Record<string, unknown>;
    expect(block.source).toBe("firmware/control_law.c");
    expect((block.params as Record<string, unknown>).source).toBeUndefined();
    expect((block.params as Record<string, unknown>).lib).toBe("build/ctrl.so");
  });

  it("removes the field for an empty value rather than storing one", () => {
    // An absent `source` means "look by convention"; a present empty one would mean nothing,
    // and the schema refuses it (`minLength: 1`).
    setField("source", "firmware/control_law.c");
    setField("source", "   ");
    expect("source" in (sheet().blocks[0] as object)).toBe(false);
  });

  it("trims what it stores", () => {
    setField("source", "  firmware/ctrl.c  ");
    expect((sheet().blocks[0] as Record<string, unknown>).source).toBe("firmware/ctrl.c");
  });

  it("keeps `source` and `build` apart", () => {
    setField("source", "firmware/ctrl.c");
    setField("build", "ctrl");
    const block = sheet().blocks[0] as Record<string, unknown>;
    expect(block.source).toBe("firmware/ctrl.c");
    expect(block.build).toBe("ctrl");
  });
});
