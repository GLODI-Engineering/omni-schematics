/**
 * #531: a signal of the run, located on the drawing, against the buck compiled by the real
 * engine.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import type { RunProvenance } from "@gensim/webview-protocol";
import { beforeAll, describe, expect, it } from "vitest";

import { wiresOfNode } from "../canvas/edges/net-name";
import { compileSchematic, initEngine, resetEngineForTests } from "../engine/engine";
import type { Model } from "../model/types";
import { locateSignal } from "./locate-signal";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const WASM = join(REPO_ROOT, "packages", "gsim-wasm", "pkg", "gsim_wasm_bg.wasm");

let model: Model;
let provenance: RunProvenance;

beforeAll(async () => {
  resetEngineForTests();
  const engine = await initEngine(new Uint8Array(readFileSync(WASM)));
  model = JSON.parse(
    readFileSync(join(REPO_ROOT, "examples", "buck_converter.gsim_sch"), "utf8"),
  ).model;
  provenance = compileSchematic(engine, model).provenance as RunProvenance;
});

/** The wire from `block`.`port`, wherever it starts. */
function wireAt(block: string, port: string): string {
  const wire = model.wires.find(
    (w) =>
      (w.from.block === block && w.from.port === port) ||
      (w.to.block === block && w.to.port === port),
  );
  if (!wire) throw new Error(`no wire on ${block}.${port}`);
  return wire.id;
}

describe("locateSignal (#531)", () => {
  it("finds a node by the net the compiler gave it: every wire of it, and the parts on it", () => {
    const net = provenance.nets.find((n) =>
      n.ports.some((p) => p.blocks[0] === "cout" && p.port === "p"),
    )?.net as string;
    const located = locateSignal(model, provenance, `V(${net})`);
    expect(located?.blocks).toEqual([]);
    expect(new Set(located?.wires)).toEqual(new Set(wiresOfNode(model.wires, wireAt("cout", "p"))));
    for (const part of ["l1", "cout", "rload"]) expect(located?.frame).toContain(part);
  });

  it("matches the net without case, as the netlist does", () => {
    const net = provenance.nets.find((n) =>
      n.ports.some((p) => p.blocks[0] === "cout" && p.port === "p"),
    )?.net as string;
    expect(
      locateSignal(model, provenance, `v(${net.toUpperCase()})`)?.wires.length,
    ).toBeGreaterThan(0);
  });

  it("finds a node the user named, through its wires, even with no map", () => {
    const named: Model = {
      ...model,
      wires: model.wires.map((w) =>
        wiresOfNode(model.wires, wireAt("cout", "p")).includes(w.id) ? { ...w, net: "out" } : w,
      ),
    };
    const located = locateSignal(named, null, "V(out)");
    expect(new Set(located?.wires)).toEqual(new Set(wiresOfNode(model.wires, wireAt("cout", "p"))));
  });

  it("finds a current's part by the card it became, in any case", () => {
    expect(locateSignal(model, provenance, "I(L1)")?.blocks).toEqual(["l1"]);
    expect(locateSignal(model, provenance, "P(rload)")?.blocks).toEqual(["rload"]);
    // The switch's card is Dsw: the map, not the spelling, says which block it is.
    const card = provenance.elements.find((e) => e.blocks[0] === "sw")?.element as string;
    expect(locateSignal(model, provenance, `I(${card})`)?.blocks).toEqual(["sw"]);
  });

  it("finds a signal block by its output's name", () => {
    expect(locateSignal(model, provenance, "gate")?.blocks).toEqual(["gate"]);
    expect(locateSignal(model, provenance, "gate_drive.u")?.blocks).toEqual(["gate_drive"]);
  });

  it("says nothing is there, rather than guessing", () => {
    expect(locateSignal(model, provenance, "V(no_such_node)")).toBeNull();
    expect(locateSignal(model, provenance, "I(nothing)")).toBeNull();
    expect(locateSignal(model, provenance, "m1_avg")).toBeNull();
  });
});
