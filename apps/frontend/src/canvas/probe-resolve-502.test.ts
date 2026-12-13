/**
 * #502: a probe click, resolved to the run's own signal names, against the buck compiled by the
 * real engine.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import type { RunProvenance } from "@gensim/webview-protocol";
import { beforeAll, describe, expect, it } from "vitest";

import { compileSchematic, initEngine, resetEngineForTests } from "../engine/engine";
import type { Model } from "../model/types";
import { type ProbeRun, currentOf, voltageOf } from "./probe-resolve";
import { specOf } from "./probe-tool";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const WASM = join(REPO_ROOT, "packages", "gsim-wasm", "pkg", "gsim_wasm_bg.wasm");

let model: Model;
let run: ProbeRun;

beforeAll(async () => {
  resetEngineForTests();
  const engine = await initEngine(new Uint8Array(readFileSync(WASM)));
  model = JSON.parse(
    readFileSync(join(REPO_ROOT, "examples", "buck_converter.gsim_sch"), "utf8"),
  ).model;
  // The example names its nodes (#531). These tests are about a node nobody named, with its own
  // case for a named one below, so the names are taken off.
  for (const wire of model.wires) {
    wire.net = null;
    wire.label = null;
  }
  const provenance = compileSchematic(engine, model).provenance as RunProvenance;
  // The run's list as the solver writes it: a voltage per node, a current per element. Upper-cased
  // here, as general-mna writes element names, so the match without case is exercised.
  run = {
    simId: "run-1",
    provenance,
    signals: [
      ...provenance.nets.filter((n) => n.net !== "0").map((n) => `V(${n.net})`),
      ...provenance.elements
        // No current for the load, to see a refusal; none for the pulse block, as no run has one.
        .filter((e) => !["rload"].includes(e.element.toLowerCase()) && e.blocks[0] !== "gate")
        .map((e) => `I(${e.element.toUpperCase()})`),
    ],
  };
}, 30_000);

describe("a voltage probe (#502)", () => {
  it("plots the node the clicked wire is on, by the run's name, labelled from the drawing", () => {
    // wire9 is L1.n to a junction: the output node, which the load names.
    expect(voltageOf(model, "wire9", run)).toEqual({ name: "V(n_cout_p)", label: "V(R1.p)" });
    // Any wire of the node gives the same signal.
    expect(voltageOf(model, "wire11", run)).toEqual({ name: "V(n_cout_p)", label: "V(R1.p)" });
  });

  it("uses the node's own name once it has one", () => {
    const named = {
      ...model,
      wires: model.wires.map((w) =>
        ["wire9", "wire10", "wire11"].includes(w.id) ? { ...w, net: "Vout" } : w,
      ),
    };
    const vout = { ...run, signals: [...run.signals, "V(vout)"] };
    expect(voltageOf(named, "wire10", vout)).toEqual({ name: "V(vout)", label: "V(Vout)" });
  });

  it("says why for ground, a signal wire, and a node the run did not have", () => {
    expect(voltageOf(model, "wire13", run)).toEqual({
      refusal: expect.stringMatching(/ground node/),
    });
    expect(voltageOf(model, "wire2", run)).toEqual({
      refusal: expect.stringMatching(/signal wire/),
    });
    const before = { simId: "", signals: [], provenance: null };
    expect(voltageOf(model, "wire9", before)).toEqual({
      refusal: expect.stringMatching(/Run again/),
      label: "V(R1.p)",
    });
  });
});

describe("a current probe (#502)", () => {
  it("plots the current through the clicked part, by the run's name, labelled by designator", () => {
    expect(currentOf(model, "l1", run)).toEqual({ name: "I(L1)", label: "I(L1)" });
    expect(currentOf(model, "cout", run)).toEqual({ name: "I(COUT)", label: "I(C1)" });
  });

  it("says why for a part the run reports no current for, and for one that is no element", () => {
    expect(currentOf(model, "rload", run)).toEqual({
      refusal: expect.stringMatching(/did not record a current through R1/),
      label: "I(R1)",
    });
    expect(currentOf(model, "j1", run)).toEqual({
      refusal: expect.stringMatching(/not a circuit element/),
      label: "I(j1)",
    });
  });
});

describe("a remembered probe, replotted after a run (#502)", () => {
  it("asks for one node's voltage, a difference of two, or a part's current", () => {
    const one = { id: "p1", kind: "V" as const, label: "", position: [0, 0] as [number, number] };
    expect(specOf(model, { ...one, wires: ["wire9"] }, run)).toEqual({
      spec: { name: "V(n_cout_p)" },
    });
    expect(specOf(model, { ...one, wires: ["wire9", "wire5"] }, run)).toEqual({
      spec: {
        name: "V(n_cout_p)-V(n_dfw_k)",
        difference: ["V(n_cout_p)", "V(n_dfw_k)"],
      },
    });
    expect(specOf(model, { ...one, kind: "I", blockId: "l1" }, run)).toEqual({
      spec: { name: "I(L1)" },
    });
  });

  it("passes a refusal on, and leaves a label placed by name alone", () => {
    const probe = { id: "p1", kind: "V" as const, label: "", position: [0, 0] as [number, number] };
    expect(specOf(model, { ...probe, wires: ["wire9", "wire13"] }, run)).toEqual({
      refusal: expect.stringMatching(/ground/),
    });
    expect(specOf(model, { ...probe, nodes: ["net1"] }, run)).toBeNull();
  });
});
