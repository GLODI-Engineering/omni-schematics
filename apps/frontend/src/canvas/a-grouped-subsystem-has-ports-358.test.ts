/**
 * #358: Ctrl+G drew a red `unknown block "hierarchy.subsystem.virtual"`.
 *
 * gsim-core#191 gave the type a catalogue entry, but one with no ports, because a subsystem's
 * ports are per instance: the `hierarchy.inport` / `hierarchy.outport` blocks in its body,
 * declared in `block.subsystem.ports`. These tests hold the editor to drawing them from there,
 * through the one lookup every wiring and hit-testing path takes.
 */

import { describe, expect, it } from "vitest";

import engineCatalog from "../library/engine-catalog.json";
import type { Block, BlockMetadata, Model, Wire } from "../model/types";
import { groupBlocksIntoSubsystem } from "./group-blocks";
import { SYMBOL_SCALE, getMetadataPortCenters } from "./nodes/port-hit-test";
import { resolveBlockMetadata } from "./subckt-metadata";

const catalog: Record<string, BlockMetadata> = Object.fromEntries(
  (engineCatalog as unknown as Array<{ metadata: BlockMetadata }>).map((entry) => [
    entry.metadata.name,
    entry.metadata,
  ]),
);

function part(id: string, type: string, position: [number, number]): Block {
  const signal = type.startsWith("control.") || type.startsWith("signal.");
  return {
    id,
    type,
    paradigm: signal ? "signal-flow" : "physical-network",
    domain: signal ? "signal" : "physical-electrical",
    fidelity: "ideal",
    position,
    rotation: 0,
    mirror: "none",
    params: {},
    ic: {},
  };
}

function wire(id: string, from: [string, string], to: [string, string], kind: string): Wire {
  return {
    id,
    from: { block: from[0], port: from[1] },
    to: { block: to[0], port: to[1] },
    waypoints: [],
    pinned: false,
    net: null,
    kind: kind as Wire["kind"],
  };
}

function sheet(blocks: Block[], wires: Wire[]): Model {
  return {
    id: "m",
    name: "m",
    grid: 20,
    params: [],
    blocks,
    wires,
    lines: [],
    nets: [],
    simulation: {},
    metadata: {},
  };
}

/** step -> [gain -> integrator] -> scope, the middle two grouped the way Ctrl+G does it. */
function groupedSignalChain() {
  const model = sheet(
    [
      part("S1", "signal.step", [0, 0]),
      part("K1", "control.gain", [200, 0]),
      part("I1", "control.integrator", [400, 0]),
      part("SC1", "sinks.scope", [600, 0]),
    ],
    [
      wire("w1", ["S1", "out"], ["K1", "in"], "signal"),
      wire("w2", ["K1", "out"], ["I1", "in"], "signal"),
      wire("w3", ["I1", "out"], ["SC1", "in"], "signal"),
    ],
  );
  const grouped = groupBlocksIntoSubsystem(model, ["K1", "I1"], catalog);
  if (!grouped) throw new Error("grouping refused");
  const subsystem = grouped.blocks.find((b) => b.id === grouped.subsystemId) as Block;
  return { grouped, subsystem };
}

describe("a grouped subsystem (#358)", () => {
  it("has a catalogue entry, so it is not drawn as a broken node", () => {
    expect(catalog["hierarchy.subsystem.virtual"]).toBeDefined();
    const { subsystem } = groupedSignalChain();
    expect(resolveBlockMetadata(subsystem, catalog)).not.toBeNull();
  });

  it("draws the ports its body declares: inports left, outports right, in their own kind", () => {
    const { subsystem } = groupedSignalChain();
    const metadata = resolveBlockMetadata(subsystem, catalog) as BlockMetadata;
    expect(metadata.ports.inputs.map((p) => [p.id, p.side, p.kind.domain])).toEqual([
      ["in1", "left", "signal"],
    ]);
    expect(metadata.ports.outputs.map((p) => [p.id, p.side, p.kind.domain])).toEqual([
      ["out1", "right", "signal"],
    ]);
  });

  it("puts every terminal on the grid, so a wire from outside lands pin-exact", () => {
    const { subsystem, grouped } = groupedSignalChain();
    const metadata = resolveBlockMetadata(subsystem, catalog) as BlockMetadata;
    const tips = getMetadataPortCenters(subsystem, metadata);
    expect(tips.map((tip) => tip.id).sort()).toEqual(["in1", "out1"]);
    for (const tip of tips) {
      expect(tip.stubTip.x % 20).toBe(0);
      expect(tip.stubTip.y % 20).toBe(0);
    }
    // Every wire the grouping re-pointed at the subsystem names a port the symbol has.
    const drawn = new Set(tips.map((tip) => tip.id));
    for (const w of grouped.wires) {
      for (const end of [w.from, w.to]) {
        if (end.block === subsystem.id) expect(drawn.has(end.port)).toBe(true);
      }
    }
  });

  it("grows with the busier side and keeps the pitch", () => {
    const { subsystem } = groupedSignalChain();
    const body = subsystem.subsystem as NonNullable<Block["subsystem"]>;
    const three = {
      ...subsystem,
      subsystem: {
        ...body,
        ports: [
          { id: "a", direction: "in", kind: "signal", boundary_block: "x" },
          { id: "b", direction: "in", kind: "physical-electrical", boundary_block: "y" },
          { id: "c", direction: "in", kind: "signal", boundary_block: "z" },
          { id: "y", direction: "out", kind: "signal", boundary_block: "w" },
        ],
      },
    } as Block;
    const metadata = resolveBlockMetadata(three, catalog) as BlockMetadata;
    const [, height] = metadata.symbol.bbox;
    expect(height * SYMBOL_SCALE).toBe(160);
    expect(metadata.ports.inputs.map((p) => p.offset)).toEqual([20, 40, 60]);
    expect(metadata.ports.outputs.map((p) => p.offset)).toEqual([40]);
    expect(metadata.ports.inputs[1]?.kind.domain).toBe("physical-electrical");
  });

  it("keeps one metadata object per port list, so the canvas does not redraw every node", () => {
    const { subsystem } = groupedSignalChain();
    const copy = structuredClone(subsystem);
    expect(resolveBlockMetadata(copy, catalog)).toBe(resolveBlockMetadata(subsystem, catalog));
  });

  it("writes what the engine's flattening needs (gsim-core#191)", () => {
    const { subsystem } = groupedSignalChain();
    const body = subsystem.subsystem as NonNullable<Block["subsystem"]>;
    expect(subsystem.type).toBe("hierarchy.subsystem.virtual");
    expect(body.params).toEqual([]);
    expect(body.parent_param_aliases).toEqual([]);
    expect(body).not.toHaveProperty("subckt_defs");
    expect(body).not.toHaveProperty("code_build");
    for (const port of body.ports ?? []) {
      const boundary = body.blocks.find((b) => b.id === port.boundary_block);
      expect(boundary?.type).toBe(
        port.direction === "in" ? "hierarchy.inport" : "hierarchy.outport",
      );
    }
  });
});
