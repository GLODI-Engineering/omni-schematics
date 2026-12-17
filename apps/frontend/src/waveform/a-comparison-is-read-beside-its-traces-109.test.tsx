/**
 * #109: the engine's comparison of two signals (`kind=measure type=err1|err2|error`) is shown on
 * the axes carrying both of them, with which norm it is and over which window, so "0.0047" is
 * read beside the traces it came from instead of hunted for in a table.
 */
import type { RunMeasurementResult } from "@gensim/webview-protocol";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { useIpcStore } from "../store/ipc";
import { useWaveformStore } from "../store/waveform";
import { MeasurementsBar, comparisonText, comparisonsOn } from "./MeasurementsBar";
import type { WaveformSignal } from "./types";

const L2: RunMeasurementResult = {
  name: "c_err",
  value: 0.0047,
  unit: "V",
  window: "whole run",
  type: "error",
  signal: "V(out)",
  signalLabel: "V(C1.p)",
  reference: "cap",
  referenceLabel: "Cap1.y",
  norm: "L2 norm of the difference",
};
const REL: RunMeasurementResult = {
  name: "c_rel",
  value: 0.0123456,
  unit: "",
  window: "whole run",
  type: "err2",
  signal: "V(out)",
  reference: "cap",
  norm: "RMS relative error",
};
const RMS: RunMeasurementResult = {
  name: "v_rms",
  value: 1,
  unit: "V",
  window: "whole run",
  type: "rms",
  signal: "V(out)",
};

function trace(name: string): WaveformSignal {
  return {
    simId: "run-1",
    name,
    analysis: "tran",
    quantity: "voltage",
    unit: "V",
    domain: "time",
    time: Float64Array.from([0, 1e-3, 2e-3]),
    values: Float64Array.from([0, 1, 0]),
  };
}

function axesWith(names: string[]): string {
  useWaveformStore.setState({
    figures: new Map(),
    axes: new Map(),
    couplingGroups: new Map(),
    signalCache: new Map(),
    activeAxesId: null,
  });
  const store = useWaveformStore.getState();
  const figureId = store.createFigure("Results", 1, 1);
  const axesId = useWaveformStore.getState().createAxes(figureId, 0, 0);
  for (const name of names) {
    useWaveformStore.getState().cacheSignal("run-1", name, trace(name));
    useWaveformStore.getState().addSignalToAxes(axesId, "run-1", name);
  }
  return axesId;
}

beforeEach(() => useIpcStore.getState().setRunMeasurements([L2, REL, RMS]));
afterEach(() => {
  cleanup();
  useIpcStore.getState().setRunMeasurements(null);
});

describe("a comparison is read beside its traces (#109)", () => {
  it("belongs to an axes only when both of its signals are drawn there", () => {
    expect(comparisonsOn([L2, REL, RMS], ["v(out)", "CAP"]).map((r) => r.name)).toEqual([
      "c_err",
      "c_rel",
    ]);
    expect(comparisonsOn([L2, REL, RMS], ["V(out)"])).toEqual([]);
    expect(comparisonsOn(null, ["V(out)", "cap"])).toEqual([]);
  });

  it("says which norm, between what, and over which window", () => {
    expect(comparisonText(L2)).toBe("L2 norm of the difference, V(C1.p) against Cap1.y, whole run");
    expect(comparisonText(REL)).toBe("RMS relative error, V(out) against cap, whole run");
  });

  it("is shown on the axes, folded, with its value", () => {
    render(<MeasurementsBar axesId={axesWith(["V(out)", "cap"])} />);
    const list = screen.getByRole("list", { name: "Comparisons" });
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(items[0]?.textContent).toMatch(/^L2 norm of the difference, V\(C1\.p\) against Cap1\.y/);
    expect(items[0]?.textContent).toMatch(/= 4\.7\d* mV$/);
    expect(items[1]?.textContent).toMatch(/= 0\.01235$/);
  });

  it("is not shown on an axes that draws only one of the pair", () => {
    render(<MeasurementsBar axesId={axesWith(["V(out)"])} />);
    expect(screen.queryByRole("list", { name: "Comparisons" })).toBeNull();
  });
});
