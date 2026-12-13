/** #532: the name each node shows on the sheet. */
import { describe, expect, it } from "vitest";

import type { Block, Wire } from "../../model/types";
import { netTags, nodeDisplayName } from "./net-display";

const block = (id: string, type: string): Block =>
  ({
    id,
    type,
    paradigm: "physical-network",
    domain: "physical-electrical",
    position: [0, 0],
    rotation: 0,
    mirror: "none",
    params: {},
    ic: {},
  }) as unknown as Block;

const wire = (
  id: string,
  from: [string, string],
  to: [string, string],
  net: string | null = null,
): Wire =>
  ({
    id,
    from: { block: from[0], port: from[1] },
    to: { block: to[0], port: to[1] },
    waypoints: [],
    pinned: false,
    net,
    kind: "physical-electrical",
  }) as Wire;

const blocks = [
  block("vin", "source.voltage.dc"),
  block("sw", "ideal.switch"),
  block("l1", "passive.inductor"),
  block("cout", "passive.capacitor"),
  block("rload", "passive.resistor"),
  block("gd", "source.voltage.signal"),
  block("gnd", "routing.ground"),
];
const designators = new Map([
  ["vin", "V1"],
  ["sw", "S1"],
  ["l1", "L1"],
  ["cout", "C1"],
  ["rload", "R1"],
  ["gd", "V2"],
]);

describe("a node's part-and-pin name (#532)", () => {
  it("prefers a load, then a capacitor, a source, an inductor, a switch", () => {
    const pins = [
      { block: "sw", port: "s" },
      { block: "l1", port: "n" },
      { block: "cout", port: "p" },
      { block: "rload", port: "p" },
    ];
    expect(nodeDisplayName(pins, blocks, designators)).toBe("R1.p");
    expect(nodeDisplayName(pins.slice(0, 2), blocks, designators)).toBe("L1.n");
  });

  it("does not name a node after a gate drive's pin", () => {
    const pins = [
      { block: "gd", port: "n" },
      { block: "sw", port: "s" },
    ];
    expect(nodeDisplayName(pins, blocks, designators)).toBe("S1.s");
  });

  it("names nothing when no pin on the node has a designator", () => {
    expect(nodeDisplayName([{ block: "j1", port: "node" }], blocks, designators)).toBeNull();
  });
});

describe("the tags drawn on the sheet (#532)", () => {
  const wires = [
    wire("w1", ["vin", "p"], ["sw", "d"]),
    wire("w2", ["sw", "s"], ["l1", "p"]),
    wire("w3", ["l1", "n"], ["cout", "p"], "Vout"),
    wire("w4", ["cout", "p"], ["rload", "p"], "Vout"),
    wire("w5", ["vin", "n"], ["gnd", "gnd"]),
  ];

  it("shows a named node always, once, and nodes nobody named only when asked", () => {
    const quiet = netTags(wires, blocks, designators, { auto: false });
    expect([...quiet.values()]).toEqual([{ text: "Vout", auto: false }]);

    const all = netTags(wires, blocks, designators, { auto: true });
    expect([...all.values()].map((tag) => tag.text).sort()).toEqual(["L1.p", "V1.p", "Vout"]);
    expect([...all.values()].filter((tag) => tag.auto)).toHaveLength(2);
  });

  it("never tags ground", () => {
    const all = netTags(wires, blocks, designators, { auto: true });
    expect(all.has("w5")).toBe(false);
  });

  it("puts the tag on the wire that carries the name, else on the longest wire", () => {
    const labelled = wires.map((w) => (w.id === "w4" ? { ...w, label: "Vout" } : w));
    expect([...netTags(labelled, blocks, designators, { auto: false }).keys()]).toEqual(["w4"]);
    const lengthOf = (w: Wire) => (w.id === "w4" ? 100 : 10);
    expect([...netTags(wires, blocks, designators, { auto: false, lengthOf }).keys()]).toEqual([
      "w4",
    ]);
  });
});
