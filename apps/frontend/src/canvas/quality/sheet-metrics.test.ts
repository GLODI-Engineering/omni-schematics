/**
 * #536: each defect the metrics count, on a sheet small enough to check by hand.
 *
 * A resistor at (x, y), rotation 0, has its body in x..x+120, y..y+80; its `p` lead tip
 * is at (x-20, y+40) and its `n` lead tip at (x+140, y+40).
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Block, BlockMetadata, ModelDocument, Wire } from "../../model/types";
import { countBends, sheetMetrics } from "./sheet-metrics";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..", "..");
const catalog: Record<string, BlockMetadata> = Object.fromEntries(
  (
    JSON.parse(
      readFileSync(join(ROOT, "apps/frontend/src/library/engine-catalog.json"), "utf8"),
    ) as { metadata: BlockMetadata }[]
  ).map((entry) => [entry.metadata.name, entry.metadata]),
);
const metadataFor = (block: Block) => catalog[block.type] ?? null;

function resistor(id: string, x: number, y: number): Block {
  return {
    id,
    type: "passive.resistor",
    paradigm: "physical-network",
    domain: "physical-electrical",
    fidelity: "ideal",
    position: [x, y],
    rotation: 0,
    mirror: "none",
    params: { R: 1 },
  } as unknown as Block;
}

function junction(id: string, x: number, y: number): Block {
  return {
    id,
    type: "routing.junction",
    paradigm: "physical-network",
    domain: "physical-electrical",
    position: [x, y],
    rotation: 0,
    mirror: "none",
    params: {},
  } as unknown as Block;
}

function wire(
  id: string,
  from: [string, string],
  to: [string, string],
  waypoints: [number, number][] = [],
): Wire {
  return {
    id,
    from: { block: from[0], port: from[1] },
    to: { block: to[0], port: to[1] },
    waypoints,
  } as unknown as Wire;
}

function sheet(blocks: Block[], wires: Wire[]): ModelDocument["model"] {
  return {
    id: "t",
    name: "t",
    grid: 10,
    params: [],
    blocks,
    wires,
  } as unknown as ModelDocument["model"];
}

describe("sheet metrics (#536)", () => {
  it("a straight wire between facing pins is clean", () => {
    const m = sheetMetrics(
      sheet([resistor("r1", 0, 0), resistor("r2", 200, 0)], [wire("w", ["r1", "n"], ["r2", "p"])]),
      metadataFor,
    );
    expect(m.bodyCrossings).toEqual([]);
    expect(m.wrongWayLeads).toEqual([]);
    expect(m.unmergedRuns).toEqual([]);
    expect(m.netCrossings).toEqual([]);
    expect(m.bends.total).toBe(0);
    expect(m.length).toBe(40);
  });

  it("a wire that leaves a pin back through its own symbol is counted twice over", () => {
    // r1's p faces left; the wire runs right from its tip, straight through r1, to r2's p.
    const m = sheetMetrics(
      sheet([resistor("r1", 0, 0), resistor("r2", 200, 0)], [wire("w", ["r1", "p"], ["r2", "p"])]),
      metadataFor,
    );
    expect(m.bodyCrossings).toEqual([{ wire: "w", block: "r1" }]);
    expect(m.wrongWayLeads).toEqual([{ wire: "w", end: "from", block: "r1", port: "p" }]);
  });

  it("two runs of one net side by side are unmerged; on one line they are a trunk", () => {
    // r1.n fans out to r2.p and r3.p; both wires run right, 10 apart, for 100 units.
    const blocks = [resistor("r1", 0, 0), resistor("r2", 400, 0), resistor("r3", 400, 200)];
    const apart = sheetMetrics(
      sheet(blocks, [
        wire(
          "a",
          ["r1", "n"],
          ["r2", "p"],
          [
            [160, 40],
            [160, 30],
            [300, 30],
            [300, 40],
          ],
        ),
        wire(
          "b",
          ["r1", "n"],
          ["r3", "p"],
          [
            [160, 40],
            [160, 20],
            [300, 20],
            [300, 240],
          ],
        ),
      ]),
      metadataFor,
    );
    expect(apart.unmergedRuns).toEqual([{ wires: ["a", "b"], gap: 10, overlap: 140 }]);

    const merged = sheetMetrics(
      sheet(blocks, [
        wire("a", ["r1", "n"], ["r2", "p"]),
        wire(
          "b",
          ["r1", "n"],
          ["r3", "p"],
          [
            [300, 40],
            [300, 240],
          ],
        ),
      ]),
      metadataFor,
    );
    expect(merged.unmergedRuns).toEqual([]);
    expect(merged.netCrossings).toEqual([]);
  });

  it("wires of different nets that cross, or share a line, are counted", () => {
    const blocks = [
      resistor("r1", 0, 0),
      resistor("r2", 400, 0),
      resistor("r3", 200, -200),
      resistor("r4", 200, 200),
    ];
    // a: r1.n -> r2.p along y = 40. b: r3.n down to r4.p, through x = 300.
    const crossing = sheetMetrics(
      sheet(blocks, [
        wire("a", ["r1", "n"], ["r2", "p"]),
        wire(
          "b",
          ["r3", "n"],
          ["r4", "p"],
          [
            [360, -160],
            [360, 240],
          ],
        ),
      ]),
      metadataFor,
    );
    expect(crossing.netCrossings).toEqual([{ wires: ["a", "b"], at: [360, 40], kind: "cross" }]);

    const overlapping = sheetMetrics(
      sheet(blocks, [
        wire("a", ["r1", "n"], ["r2", "p"]),
        wire(
          "b",
          ["r3", "n"],
          ["r4", "p"],
          [
            [360, -160],
            [360, 40],
            [170, 40],
            [170, 240],
          ],
        ),
      ]),
      metadataFor,
    );
    expect(overlapping.netCrossings.map((c) => c.kind)).toContain("overlap");
  });

  it("a wire ending on a junction is measured to the junction", () => {
    const m = sheetMetrics(
      sheet(
        [resistor("r1", 0, 0), junction("j", 200, 40)],
        [wire("w", ["r1", "n"], ["j", "node"])],
      ),
      metadataFor,
    );
    expect(m.length).toBe(60);
  });

  it("counts corners, not points", () => {
    expect(
      countBends([
        [0, 0],
        [10, 0],
        [20, 0],
        [20, 10],
        [20, 10],
        [30, 10],
      ]),
    ).toBe(2);
  });
});
