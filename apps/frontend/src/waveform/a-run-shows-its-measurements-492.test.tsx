/**
 * #492: a run's measurement results are shown and recorded, not left in a `.log`.
 */
import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { readGsimSimResult } from "../results/document";
import { applyResult } from "../results/load";
import { useIpcStore } from "../store/ipc";
import { RunMeasurementsTable } from "./RunMeasurementsTable";

const MEASUREMENTS = [
  {
    name: "vout_avg",
    value: 2.5384495919702554,
    unit: "V",
    window: "5e-5 s to 0.0001 s",
    type: "avg",
  },
  { name: "il_max", value: 17.121709128254974, unit: "A", window: "whole run", type: "max" },
  { name: "bad", value: null, unit: "", window: "at 1 s" },
];

const DOC = {
  schema_version: 2,
  run: { id: "run-1", analysis: "TRAN" },
  data: { kind: "samples", path: "run.gsim_samples", pyramid: true },
  sweep: { name: "t", unit: "s", domain: "time" },
  signals: [{ name: "V(out)", unit: "" }],
  measurements: MEASUREMENTS,
};

afterEach(() => useIpcStore.getState().setRunMeasurements(null));

describe("a run's measurements (#492)", () => {
  it("a result document records them, and the schema accepts them", () => {
    const parsed = readGsimSimResult(JSON.stringify(DOC));
    if (parsed.kind !== "samples") throw new Error("expected a samples document");
    expect(parsed.external.measurements).toEqual(MEASUREMENTS);
  });

  it("opening a past run shows them again", () => {
    applyResult({
      run: DOC.run,
      measurements: MEASUREMENTS,
      sweep: new Float64Array(0),
      sweepDomain: "time",
      signals: [],
      layout: [],
    });
    expect(useIpcStore.getState().runMeasurements).toEqual(MEASUREMENTS);
  });

  it("the table shows name, signal, value, unit and window", () => {
    useIpcStore.getState().setRunMeasurements(MEASUREMENTS);
    render(<RunMeasurementsTable />);
    const table = screen.getByRole("table");
    const rows = [...table.querySelectorAll("tbody tr")].map((row) =>
      [...row.querySelectorAll("td")].map((cell) => cell.textContent),
    );
    expect(rows).toEqual([
      // A result recorded before #594 names no signal; its cell is empty.
      ["vout_avg", "", "2.53845", "V", "5e-5 s to 0.0001 s"],
      ["il_max", "", "17.1217", "A", "whole run"],
      ["bad", "", "not measurable", "", "at 1 s"],
    ]);
  });

  it("draws nothing when the run measured nothing", () => {
    const { container } = render(<RunMeasurementsTable />);
    expect(container.innerHTML).toBe("");
  });
});
