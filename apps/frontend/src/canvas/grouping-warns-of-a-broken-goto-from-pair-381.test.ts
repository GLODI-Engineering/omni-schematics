/**
 * #381: Ctrl+G can break a Goto/From pair. A `local` Goto is seen only in its own subsystem and a
 * `scoped` one only in its subsystem and below (gsim-core#191), so grouping a From away from a
 * local Goto, or a scoped Goto away from its From, leaves the From unresolved and the compile
 * refuses the sheet. The group gesture now says so at once, naming the tag and what to do.
 */
import { describe, expect, it } from "vitest";

import engineCatalog from "../library/engine-catalog.json";
import type { Block, BlockMetadata, Model, Wire } from "../model/types";
import { brokenGotoFromPairs, brokenPairsMessage } from "./goto-from-pairs";
import { groupBlocksIntoSubsystem } from "./group-blocks";

const catalog: Record<string, BlockMetadata> = Object.fromEntries(
  (engineCatalog as unknown as { metadata: BlockMetadata }[]).map((entry) => [
    entry.metadata.name,
    entry.metadata,
  ]),
);

function block(id: string, type: string, x: number, params: Record<string, unknown> = {}): Block {
  return {
    id,
    type,
    paradigm: type.startsWith("routing.") ? "routing" : "signal-flow",
    domain: "signal",
    fidelity: "n_a",
    position: [x, 100],
    rotation: 0,
    mirror: "none",
    params,
    ic: {},
  } as unknown as Block;
}

function wire(id: string, from: [string, string], to: [string, string]): Wire {
  return {
    id,
    from: { block: from[0], port: from[1] },
    to: { block: to[0], port: to[1] },
    waypoints: [],
    pinned: false,
    net: null,
    kind: "signal",
  };
}

/** A constant into a Goto "CLK", and a From "CLK" into a gain into a second gain. */
function sheet(visibility: "local" | "scoped" | "global"): Model {
  return {
    blocks: [
      block("c", "source.const", 0, { value: 1 }),
      block("g", "routing.goto", 100, { tag: "CLK", visibility }),
      block("f", "routing.from", 200, { tag: "CLK" }),
      block("k1", "control.gain", 300, { k: 2 }),
      block("k2", "control.gain", 400, { k: 3 }),
    ],
    wires: [
      wire("w1", ["c", "out"], ["g", "in"]),
      wire("w2", ["f", "out"], ["k1", "in"]),
      wire("w3", ["k1", "out"], ["k2", "in"]),
    ],
    grid: 20,
  } as unknown as Model;
}

function grouped(model: Model, ids: string[]): Model {
  const result = groupBlocksIntoSubsystem(model, ids, catalog);
  if (!result) throw new Error("the group did not happen");
  return { ...model, blocks: result.blocks, wires: result.wires };
}

describe("grouping warns of a Goto/From pair it breaks (#381)", () => {
  it("names the pair when a From is grouped away from its local Goto", () => {
    const before = sheet("local");
    const broken = brokenGotoFromPairs(before, grouped(before, ["f", "k1"]));
    expect(broken).toEqual([{ tag: "CLK", from: "f", goto: "g", visibility: "local" }]);
    expect(brokenPairsMessage(broken)).toBe(
      'Grouping broke the Goto/From pair "CLK": a local Goto is seen only inside its own ' +
        "subsystem, so the run will refuse the sheet. Set the Goto's visibility to scoped or " +
        "global, or press Ctrl+Z to undo the group.",
    );
  });

  it("names it when a scoped Goto is grouped away from its From, and asks for global", () => {
    const before = sheet("scoped");
    const broken = brokenGotoFromPairs(before, grouped(before, ["c", "g"]));
    expect(broken).toEqual([{ tag: "CLK", from: "f", goto: "g", visibility: "scoped" }]);
    expect(brokenPairsMessage(broken)).toContain("Set the Goto's visibility to global,");
  });

  it("says nothing when the pair still resolves", () => {
    const local = sheet("local");
    // Both ends grouped together: still one subsystem.
    expect(brokenGotoFromPairs(local, grouped(local, ["c", "g", "f", "k1"]))).toEqual([]);
    // A scoped Goto at the top is seen by a From below it.
    const scoped = sheet("scoped");
    expect(brokenGotoFromPairs(scoped, grouped(scoped, ["f", "k1"]))).toEqual([]);
    // A global one is seen everywhere.
    const global = sheet("global");
    expect(brokenGotoFromPairs(global, grouped(global, ["c", "g"]))).toEqual([]);
    // Grouping blocks that are not part of a pair.
    expect(brokenGotoFromPairs(local, grouped(local, ["k1", "k2"]))).toEqual([]);
    expect(brokenPairsMessage([])).toBeNull();
  });
});
