/**
 * #538: naming a node rewrites the sheet's references to it in the same edit. The owner named
 * the DAB's output `Vout` and the next Run refused the sheet: `vout_avg` still read
 * `V(n_cout_p)`. Driven through the real compiler, which is what knows the generated name.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";

import { compileSchematic, initEngine, resetEngineForTests } from "../../engine/engine";
import type { Model, ModelDocument } from "../../model/types";
import { useGraphStore, useUiStore } from "../../store";
import { commitNodeName } from "./commit-node-name";
import { nameNode } from "./net-name";
import {
  type NetOfPorts,
  netAt,
  renameInExpression,
  renameNodeReferences,
  staleReferenceFix,
} from "./rename-references";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..", "..");
const WASM = join(REPO_ROOT, "packages", "gsim-wasm", "pkg", "gsim_wasm_bg.wasm");
const BUCK = join(REPO_ROOT, "examples", "buck_converter.gsim_sch");

describe("renaming inside a field (#538)", () => {
  it("renames the node wherever it is a node of V(...), and nothing else", () => {
    expect(renameInExpression("V(n_cout_p)", "n_cout_p", "Vout")).toBe("V(Vout)");
    expect(renameInExpression("v( n_cout_p , 0 )", "n_cout_p", "Vout")).toBe("v(Vout,0)");
    expect(renameInExpression("V(n_cout_p2)", "n_cout_p", "Vout")).toBe("V(n_cout_p2)");
    expect(renameInExpression("I(n_cout_p)", "n_cout_p", "Vout")).toBe("I(n_cout_p)");
    expect(renameInExpression("V(a)-V(n_cout_p)", "n_cout_p", "Vout")).toBe("V(a)-V(Vout)");
  });

  it("covers measurements and rules, a bare node field, and leaves name and type alone", () => {
    const simulation = {
      measurements: [
        { name: "n_cout_p", type: "avg" as const, out: "V(n_cout_p)", from: 1e-3 },
        { name: "il", type: "max" as const, out: "I(l1)" },
      ],
      rules: [{ name: "ov", type: "above" as const, node: "n_cout_p", targets: ["V(n_cout_p)"] }],
    };
    expect(renameNodeReferences(simulation, "n_cout_p", "Vout")).toBe(3);
    expect(simulation.measurements[0]).toEqual({
      name: "n_cout_p",
      type: "avg",
      out: "V(Vout)",
      from: 1e-3,
    });
    expect(simulation.measurements[1]?.out).toBe("I(l1)");
    expect(simulation.rules[0]).toMatchObject({ node: "Vout", targets: ["V(Vout)"] });
  });
});

describe("the Label tool carries references along (#538)", () => {
  let wireId = "";
  let engine: Awaited<ReturnType<typeof initEngine>>;
  let generated = "";

  beforeAll(async () => {
    resetEngineForTests();
    engine = await initEngine(new Uint8Array(readFileSync(WASM)));
    const document = JSON.parse(readFileSync(BUCK, "utf8")) as ModelDocument;
    const { provenance } = compileSchematic(engine, document.model);
    const nets = (provenance as { nets: NetOfPorts[] }).nets;
    // Any unnamed wire whose node is not ground.
    for (const wire of document.model.wires) {
      const net = netAt(nets, wire.from);
      if (wire.net === null && net && net !== "0") {
        wireId = wire.id;
        generated = net;
        break;
      }
    }
    expect(wireId).not.toBe("");
  }, 30_000);

  beforeEach(() => {
    const document = JSON.parse(readFileSync(BUCK, "utf8")) as ModelDocument;
    const model = document.model as Model;
    model.simulation = {
      ...(model.simulation ?? {}),
      measurements: [{ name: "vout_avg", type: "avg", out: `V(${generated})` }],
    };
    useGraphStore.getState().loadDocument(document);
    useUiStore.setState({ hierarchyPath: [] });
  });

  const out = () => useGraphStore.getState().document.model.simulation?.measurements?.[0]?.out;

  it("names the node, rewrites the measurement, and one undo restores both", () => {
    expect(commitNodeName(wireId, "Vout")).toBeNull();
    const wire = () => useGraphStore.getState().document.model.wires.find((w) => w.id === wireId);
    expect(wire()?.net).toBe("Vout");
    expect(out()).toBe("V(Vout)");
    // The owner's failure: the sheet compiles again, measurement and all.
    const compiled = compileSchematic(engine, useGraphStore.getState().document.model);
    expect(compiled.netlist).toMatch(/V\(Vout\)/);

    useGraphStore.getState().undo();
    expect(wire()?.net).toBeNull();
    expect(out()).toBe(`V(${generated})`);
  });

  it("maps a reference back to the generated name when the name is cleared, and follows a rename", () => {
    commitNodeName(wireId, "Vout");
    commitNodeName(wireId, "Vo");
    expect(out()).toBe("V(Vo)");
    commitNodeName(wireId, "");
    expect(out()).toBe(`V(${generated})`);
  });

  it("offers the node's new name for a reference edited outside the editor", () => {
    // The file says V(<generated>) while the node is named Vout: what a sheet edited by hand, or
    // written before this fix, looks like.
    const document = JSON.parse(readFileSync(BUCK, "utf8")) as ModelDocument;
    nameNode(document.model.wires, wireId, "Vout");
    const { provenance } = compileSchematic(engine, document.model);
    const nets = (provenance as { nets: NetOfPorts[] }).nets;
    const produced = JSON.parse(
      engine.producedSignals(JSON.stringify(document.model), "general-simulator"),
    ) as string[];
    expect(produced).toContain("V(Vout)");
    expect(staleReferenceFix(`V(${generated})`, produced, nets)).toBe("V(Vout)");
    // A name with no pin in it: the nearest produced signal of the same kind.
    expect(staleReferenceFix("V(vou)", produced, nets)).toBe("V(Vout)");
    expect(staleReferenceFix("whatever", produced, nets)).toBeNull();
  });
});
