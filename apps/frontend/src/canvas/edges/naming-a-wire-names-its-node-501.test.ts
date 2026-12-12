/**
 * #501: the Label tool names the node, which is what the compiler reads (`wire.net`).
 */
import { describe, expect, it } from "vitest";
import type { Block, Wire } from "../../model/types";
import { migrateLabelsToNets, nameNode, netNameRefusal, wiresOfNode } from "./net-name";

function wire(
  id: string,
  from: [string, string],
  to: [string, string],
  kind = "physical-electrical",
): Wire {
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

function block(id: string, type: string): Block {
  return { id, type } as unknown as Block;
}

// R1.n -- C1.p -- L1.a form one node; L1.b -- R2.p another; gnd on R2.n; a signal wire apart.
const sheet = (): Wire[] => [
  wire("w1", ["R1", "n"], ["C1", "p"]),
  wire("w2", ["C1", "p"], ["L1", "a"]),
  wire("w3", ["L1", "b"], ["R2", "p"]),
  wire("w4", ["R2", "n"], ["G1", "gnd"]),
  wire("s1", ["K1", "out"], ["K2", "in"], "signal"),
];
const blocks = [block("G1", "routing.ground"), block("R1", "passive.resistor")];

describe("naming a wire names its node (#501)", () => {
  it("finds every wire of the node through shared ports", () => {
    expect(wiresOfNode(sheet(), "w1").sort()).toEqual(["w1", "w2"]);
    expect(wiresOfNode(sheet(), "w3")).toEqual(["w3"]);
  });

  it("sets net on every wire of the node and shows the name once", () => {
    const wires = sheet();
    nameNode(wires, "w2", "vout");
    expect(wires.map((w) => w.net)).toEqual(["vout", "vout", null, null, null]);
    expect(wires.find((w) => w.id === "w2")?.label).toBe("vout");
    expect(wires.find((w) => w.id === "w1")?.label).toBeNull();
  });

  it("refuses a name another node holds", () => {
    const wires = sheet();
    nameNode(wires, "w3", "vout");
    expect(netNameRefusal("vout", "w1", wires, blocks)).toMatch(/already named "vout"/);
    // Renaming the node that holds it is fine.
    expect(netNameRefusal("vout", "w3", wires, blocks)).toBeNull();
  });

  it("refuses names the netlist would change, and ground's names", () => {
    const wires = sheet();
    expect(netNameRefusal("v out", "w1", wires, blocks)).toMatch(/letters, digits and _/);
    expect(netNameRefusal("1v", "w1", wires, blocks)).toMatch(/letters, digits and _/);
    expect(netNameRefusal("0", "w1", wires, blocks)).toMatch(/ground's name/);
    expect(netNameRefusal("GND", "w1", wires, blocks)).toMatch(/ground's name/);
    expect(netNameRefusal("vx", "w4", wires, blocks)).toMatch(/This node is ground/);
    expect(netNameRefusal("", "w1", wires, blocks)).toBeNull();
  });

  it("leaves a signal wire's label a label", () => {
    const wires = sheet();
    nameNode(wires, "s1", "theta");
    const s1 = wires.find((w) => w.id === "s1");
    expect(s1?.label).toBe("theta");
    expect(s1?.net).toBeNull();
  });

  it("migrates a label-only wire on open", () => {
    const wires = sheet();
    (wires[0] as Wire).label = "vout";
    (wires[2] as Wire).label = "not a name";
    expect(migrateLabelsToNets(wires)).toBe(1);
    expect(wires[0]?.net).toBe("vout");
    expect(wires[2]?.net).toBeNull();
  });
});
