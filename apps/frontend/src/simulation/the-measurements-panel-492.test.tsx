/**
 * #492: the Measurements panel, over the real engine. A row added in the panel is a line in the
 * text; a line deleted in the text is a row gone; a bad line shows gsim-core's message and
 * column and the other rows stay; a run's result shows in its row.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { initEngine, resetEngineForTests } from "../engine/engine";
import type { ModelDocument } from "../model/types";
import { resetReadoutForTests } from "../params/readout";
import { useGraphStore, useIpcStore } from "../store";
import { SimulationEditor } from "./SimulationEditor";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const WASM = join(REPO_ROOT, "packages", "gsim-wasm", "pkg", "gsim_wasm_bg.wasm");

function buck(): ModelDocument {
  return JSON.parse(readFileSync(join(REPO_ROOT, "examples", "buck_converter.gsim_sch"), "utf8"));
}

const measurements = () => useGraphStore.getState().document.model.simulation.measurements ?? [];
const text = () => screen.getByLabelText("Measurements as text") as HTMLTextAreaElement;
const rows = () => document.querySelectorAll(".measurements-row");

describe("the Measurements panel (#492)", () => {
  beforeAll(async () => {
    resetEngineForTests();
    resetReadoutForTests();
    await initEngine(new Uint8Array(readFileSync(WASM)));
  }, 30_000);

  beforeEach(() => {
    useGraphStore.setState(useGraphStore.getInitialState());
    useGraphStore.getState().loadDocument(buck());
    useIpcStore.getState().setRunMeasurements(null);
    render(<SimulationEditor />);
    fireEvent.click(screen.getByRole("tab", { name: "Measurements" }));
  });

  afterEach(cleanup);

  it("adds a row in the panel, and the text shows it in the engine's syntax", () => {
    fireEvent.click(screen.getByRole("button", { name: "Add measurement" }));
    expect(measurements()).toHaveLength(1);
    expect(rows()).toHaveLength(1);
    expect(text().value).toMatch(/^m1 type=avg out=V\(/);

    // The signal field is a dropdown of what the sheet produces (gsim-core's producedSignals),
    // narrowing as you type, and a pick sets the row.
    const field = screen.getByLabelText("m1 out");
    fireEvent.focus(field);
    const offered = () =>
      [...screen.getByLabelText("m1 out signals").querySelectorAll("button")].map(
        (b) => b.textContent,
      );
    expect(offered()).toContain("V(out)");
    // Offered by the drawn label, with the engine's name after it (#594).
    expect(offered()).toContain("I(L1) I(l1)");
    fireEvent.change(field, { target: { value: "I(" } });
    expect(offered().every((name) => name?.startsWith("I("))).toBe(true);
    fireEvent.mouseDown(screen.getByRole("button", { name: "I(L1) I(l1)" }));
    expect(measurements()[0]?.out).toBe("I(l1)");
    expect(text().value).toBe("m1 type=avg out=I(l1)");
  });

  it("edits a row's window and type, and the text follows", () => {
    fireEvent.click(screen.getByRole("button", { name: "Add measurement" }));
    fireEvent.change(screen.getByLabelText("m1 out"), { target: { value: "V(out)" } });
    fireEvent.change(screen.getByLabelText("m1 from"), { target: { value: "4m" } });
    fireEvent.change(screen.getByLabelText("m1 to"), { target: { value: "0.005" } });
    fireEvent.change(screen.getByLabelText("m1 type"), { target: { value: "rms" } });
    expect(measurements()[0]).toEqual({
      name: "m1",
      type: "rms",
      out: "V(out)",
      from: 0.004,
      to: 0.005,
    });
    expect(text().value).toBe("m1 type=rms out=V(out) from=4m to=5m");
  });

  it("deletes a line in the text, and its row goes", () => {
    fireEvent.change(text(), {
      target: { value: "vo type=avg out=V(out)\nil type=max out=I(l1)" },
    });
    expect(measurements().map((m) => m.name)).toEqual(["vo", "il"]);
    expect(rows()).toHaveLength(2);

    fireEvent.change(text(), { target: { value: "il type=max out=I(l1)" } });
    expect(measurements().map((m) => m.name)).toEqual(["il"]);
    expect(rows()).toHaveLength(1);
  });

  it("shows gsim-core's message and column for a bad line, and keeps the valid rows", () => {
    fireEvent.change(text(), {
      target: { value: "vo type=avg out=V(out)\nil type=max out=I(l1)" },
    });
    fireEvent.change(text(), {
      target: { value: "vo type=avg out=V(out)\nil type=max out=I(nope)\nbad type=bogus" },
    });
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Line 2, column 17");
    expect(alert.textContent).toContain("which this netlist does not produce");
    expect(alert.textContent).toContain("Line 3, column 10");
    expect(alert.textContent).toContain("has type 'bogus'");
    // `vo` parsed; `il` was being edited and keeps its last good form; `bad` never was a row.
    expect(measurements().map((m) => m.name)).toEqual(["vo", "il"]);
    expect(measurements()[1]?.out).toBe("I(l1)");
    // The bad text stays in the view to be fixed.
    expect(text().value).toContain("I(nope)");
  });

  it("shows the last run's result in its row", () => {
    fireEvent.change(text(), { target: { value: "vo type=avg out=V(out)" } });
    act(() => {
      useIpcStore
        .getState()
        .setRunMeasurements([
          { name: "vo", value: 18.857379082416998, unit: "V", window: "whole run", type: "avg" },
        ]);
    });
    expect(screen.getByLabelText("vo result").textContent).toBe("18.8574 V");
  });
});
