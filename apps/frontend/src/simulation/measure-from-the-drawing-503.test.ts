/**
 * #503: what was right-clicked on the sheet, as the signal a measurement reads, against the buck
 * compiled by the real engine; the row a Measure choice adds; a transformer's windings; and a
 * part with no current refused, with nothing added to the drawing.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import type { Engine } from "@gensim/gsim-wasm/compile";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";

import { initEngine, resetEngineForTests } from "../engine/engine";
import { loadCatalogFromManifest } from "../library/catalog";
import type { Model } from "../model/types";
import { useGraphStore, useLibraryStore, useUiStore } from "../store";
import {
  QUICK_MEASURES,
  addQuickMeasurement,
  compileForMeasure,
  quickMeasurement,
  signalOnSheet,
} from "./quick-measure";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const WASM = join(REPO_ROOT, "packages", "gsim-wasm", "pkg", "gsim_wasm_bg.wasm");
const CATALOG = loadCatalogFromManifest();

let engine: Engine;
let model: Model;

beforeAll(async () => {
  resetEngineForTests();
  engine = (await initEngine(new Uint8Array(readFileSync(WASM)))) as unknown as Engine;
});

beforeEach(() => {
  model = JSON.parse(
    readFileSync(join(REPO_ROOT, "examples", "buck_converter.gsim_sch"), "utf8"),
  ).model;
  useLibraryStore.setState({ catalog: CATALOG } as never);
});

const choice = (id: string) => QUICK_MEASURES.find((entry) => entry.id === id) as never;

function wireAt(block: string, port: string): string {
  const wire = model.wires.find(
    (w) =>
      (w.from.block === block && w.from.port === port) ||
      (w.to.block === block && w.to.port === port),
  );
  if (!wire) throw new Error(`no wire on ${block}.${port}`);
  return wire.id;
}

describe("signalOnSheet", () => {
  it("reads a wire as its node's voltage, by the name the sheet gave the node", () => {
    const compiled = compileForMeasure(engine, model);
    expect(signalOnSheet(model, { kind: "wire", wireId: wireAt("rload", "p") }, compiled)).toEqual({
      signal: "V(out)",
    });
  });

  it("reads a part as its current", () => {
    const compiled = compileForMeasure(engine, model);
    expect(signalOnSheet(model, { kind: "block", blockId: "l1" }, compiled)).toEqual({
      signal: "I(l1)",
    });
  });

  it("reads a signal wire as the output it carries", () => {
    const compiled = compileForMeasure(engine, model);
    const wire = model.wires.find((w) => w.kind === "signal");
    if (!wire) throw new Error("the buck has no signal wire");
    const got = signalOnSheet(model, { kind: "wire", wireId: wire.id }, compiled);
    expect("signal" in got && compiled?.signals.includes(got.signal)).toBe(true);
  });

  it("refuses the ground node in words", () => {
    const compiled = compileForMeasure(engine, model);
    const got = signalOnSheet(model, { kind: "wire", wireId: wireAt("gnd", "gnd") }, compiled);
    expect(got).toEqual({ refusal: expect.stringMatching(/ground/) });
  });

  it("says so when the sheet does not compile", () => {
    expect(signalOnSheet(model, { kind: "block", blockId: "l1" }, null)).toEqual({
      refusal: expect.stringMatching(/does not compile/),
    });
  });
});

describe("the row a choice adds", () => {
  it("names the row after the type and the signal, and keeps the window", () => {
    expect(quickMeasurement(choice("rms"), "I(l1)", [], { from: 0.004, to: 0.005 })).toEqual({
      name: "rms_i_l1",
      type: "rms",
      out: "I(l1)",
      from: 0.004,
      to: 0.005,
    });
  });

  it("does not reuse a name", () => {
    const first = quickMeasurement(choice("avg"), "V(out)", []);
    expect(quickMeasurement(choice("avg"), "V(out)", [first]).name).toBe("avg_v_out_2");
  });

  it("starts THD as a Fourier analysis with ten terms, and asks for the fundamental", () => {
    useGraphStore.setState({
      document: { ...useGraphStore.getState().document, model },
    } as never);
    const entry = addQuickMeasurement("thd", "V(out)");
    expect(entry).toMatchObject({ type: "four", out: "V(out)", harmonics: 10 });
    expect(useGraphStore.getState().document.model.simulation.measurements).toContainEqual(entry);
    expect(useUiStore.getState().simulationDialog).toEqual({
      tab: "measurements",
      flag: { measurement: entry?.name, added: true, field: "fundamental" },
    });
  });

  it("writes a row the engine reads back", () => {
    const entry = quickMeasurement(choice("pp"), "V(sw)", [], { from: 0.001 });
    expect(engine.measurementToText(JSON.stringify(entry))).toMatch(/^pp_v_sw /);
  });
});

describe("a part's currents", () => {
  const llc = (): Model =>
    JSON.parse(readFileSync(join(REPO_ROOT, "examples", "llc_converter.gsim_sch"), "utf8")).model;

  it("gives each winding of a transformer, as the engine records them", () => {
    const sheet = llc();
    expect(
      signalOnSheet(sheet, { kind: "block", blockId: "tx" }, compileForMeasure(engine, sheet)),
    ).toEqual({
      signal: "I(Etx_sec)",
      more: ["I(Ftx_pri)"],
    });
  });

  it("refuses a part with no current, naming why, and adds nothing to the drawing", () => {
    const before = JSON.stringify(model);
    const got = signalOnSheet(
      model,
      { kind: "block", blockId: "gnd" },
      compileForMeasure(engine, model),
    );
    expect(got).toEqual({ refusal: expect.stringMatching(/not a circuit element/) });
    expect(JSON.stringify(model)).toBe(before);
  });
});
