/**
 * #594: a sheet measurement offers and shows a sensor's signal by its drawn label, `Am1.i`, while
 * the document keeps the engine's name, which for a part placed from the library ends in a UUID.
 * The run's table names the measured signal the same way, with the unit the run gives it.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { initEngine, resetEngineForTests } from "../engine/engine";
import type { ModelDocument } from "../model/types";
import { resetReadoutForTests } from "../params/readout";
import { useGraphStore, useIpcStore } from "../store";
import { RunMeasurementsTable } from "../waveform/RunMeasurementsTable";
import { signalOfText } from "./MeasurementsEditor";
import { SimulationEditor } from "./SimulationEditor";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const WASM = join(REPO_ROOT, "packages", "gsim-wasm", "pkg", "gsim_wasm_bg.wasm");
const EXAMPLE = join(REPO_ROOT, "examples", "sensed_series_rl.gsim_sch");
const AM = "sensor-current-3f2a9c0e";
const VM = "sensor-voltage-81b4d7aa";

/** The example as a sheet whose sensors were placed from the library: ids nobody reads. */
function placedFromTheLibrary(): ModelDocument {
  const doc: ModelDocument = JSON.parse(readFileSync(EXAMPLE, "utf8"));
  const rename: Record<string, string> = { am: AM, vm: VM };
  for (const block of doc.model.blocks) block.id = rename[block.id] ?? block.id;
  for (const wire of doc.model.wires as unknown as Array<
    Record<"from" | "to", { block: string }>
  >) {
    for (const end of [wire.from, wire.to]) end.block = rename[end.block] ?? end.block;
  }
  for (const entry of doc.model.simulation.measurements ?? []) {
    if (entry.out === "am_i") entry.out = `${AM}_i`;
    if (entry.out === "vm_v") entry.out = `${VM}_v`;
  }
  return doc;
}

describe("a typed label stands for the signal it labels (#594)", () => {
  const signals = ["V(n1)", "am_i", "k"];
  const labels = { am_i: "Am1.i", "v(n1)": "V(R1.p)" };

  it("resolves a label to the engine's name, an engine name to itself, and keeps the rest", () => {
    expect(signalOfText("Am1.i", signals, labels)).toBe("am_i");
    expect(signalOfText(" v(r1.p) ", signals, labels)).toBe("V(n1)");
    expect(signalOfText("AM_I", signals, labels)).toBe("am_i");
    expect(signalOfText("nothing", signals, labels)).toBe("nothing");
  });
});

describe("the Measurements panel names a sensor's signal by its label (#594)", () => {
  beforeAll(async () => {
    resetEngineForTests();
    resetReadoutForTests();
    await initEngine(new Uint8Array(readFileSync(WASM)));
  }, 30_000);

  beforeEach(() => {
    useGraphStore.setState(useGraphStore.getInitialState());
    useGraphStore.getState().loadDocument(placedFromTheLibrary());
    useIpcStore.getState().setRunMeasurements(null);
    render(<SimulationEditor />);
    fireEvent.click(screen.getByRole("tab", { name: "Measurements" }));
  });

  afterEach(cleanup);

  const measurements = () => useGraphStore.getState().document.model.simulation.measurements ?? [];

  it("shows the stored signal by its label and the document keeps the engine's name", () => {
    expect(screen.getByLabelText<HTMLInputElement>("i_sensed_rms out").value).toBe("Am1.i");
    expect(screen.getByLabelText<HTMLInputElement>("v_l1_rms out").value).toBe("Vm1.v");
    expect(screen.getByLabelText<HTMLInputElement>("i_l1_rms out").value).toBe("I(L1)");
    expect(measurements()[0]?.out).toBe(`${AM}_i`);
    // A signal the drawing does not rename keeps the engine's name, with no warning on any row.
    expect(screen.getByLabelText<HTMLInputElement>("v_mirror_rms out").value).toBe("V(mirror)");
    expect(screen.queryByText("not a signal this sheet produces")).toBeNull();
  });

  it("offers each signal by its label, and a pick stores the engine's name", () => {
    fireEvent.focus(screen.getByLabelText("v_mirror_rms out"));
    const list = screen.getByLabelText("v_mirror_rms out signals");
    const options = within(list)
      .getAllByRole("button")
      .map((option) => option.textContent ?? "");
    expect(options).toContain(`Am1.i ${AM}_i`);
    expect(options.some((option) => option.startsWith(`${AM}_i`))).toBe(false);
    fireEvent.mouseDown(within(list).getByRole("button", { name: `Vm1.v ${VM}_v` }));
    expect(measurements()[3]?.out).toBe(`${VM}_v`);
  });

  it("stores the engine's name for a typed label, and shows the label once the field is left", () => {
    const field = screen.getByLabelText<HTMLInputElement>("v_mirror_rms out");
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: "am1.i" } });
    expect(measurements()[3]?.out).toBe(`${AM}_i`);
    expect(field.value).toBe("am1.i");
    fireEvent.blur(field);
    expect(field.value).toBe("Am1.i");
  });
});

describe("the run's table names the measured signal by its label (#594)", () => {
  afterEach(() => {
    cleanup();
    useIpcStore.getState().setRunMeasurements(null);
  });

  it("shows the label, keeps the engine's name in the title, and shows the unit", () => {
    useIpcStore.getState().setRunMeasurements([
      {
        name: "i_sensed_rms",
        value: 0.6745974025,
        unit: "A",
        window: "0.1 s to 0.2 s",
        type: "rms",
        signal: `${AM}_i`,
        signalLabel: "Am1.i",
      },
      { name: "x", value: 1, unit: "", window: "" },
    ]);
    render(<RunMeasurementsTable />);
    const row = screen.getByText("i_sensed_rms").closest("tr") as HTMLElement;
    const cell = within(row).getByText("Am1.i");
    expect(cell.getAttribute("title")).toBe(`${AM}_i`);
    expect(within(row).getByText("A")).toBeTruthy();
  });
});
