/**
 * #559: a chart rebuilt for a new set of signals starts from the zoom the store holds. The rebuild
 * read the zoom from the last render, so a zoom set after that render and before the rebuild
 * (a probe click and a zoom close together) was lost: the new chart autoscaled to the whole run
 * and wrote that back into the store over the zoom.
 */
import { act, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useWaveformStore } from "../store/waveform";
import { Axes } from "./Axes";
import type { WaveformSignal } from "./types";

function signal(name: string, quantity: string, unit: string): WaveformSignal {
  const n = 101;
  const time = new Float64Array(n);
  const values = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    time[i] = (1e-3 * i) / (n - 1);
    values[i] = Math.sin(i / 10);
  }
  return {
    simId: "run-1",
    name,
    analysis: "transient",
    quantity,
    unit,
    domain: "time",
    time,
    values,
  } as WaveformSignal;
}

describe("a rebuilt chart keeps the zoom (#559)", () => {
  afterEach(() => {
    useWaveformStore.setState({
      figures: new Map(),
      axes: new Map(),
      couplingGroups: new Map(),
      signalCache: new Map(),
    });
  });

  it("keeps a zoom set while the chart was being rebuilt for a new signal", async () => {
    useWaveformStore.setState({
      figures: new Map([
        ["fig-1", { id: "fig-1", name: "Sim", rows: 1, cols: 1, axesIds: ["ax-1"] }],
      ]),
      axes: new Map([
        [
          "ax-1",
          {
            id: "ax-1",
            figureId: "fig-1",
            row: 0,
            col: 0,
            mode: "time",
            signals: [
              { simId: "run-1", signalName: "I(l1)", color: "#ef4444" },
              { simId: "run-1", signalName: "V(out)", color: "#3b82f6" },
            ],
          },
        ],
      ]),
      couplingGroups: new Map(),
      signalCache: new Map([
        ["run-1::I(l1)", signal("I(l1)", "current", "A")],
        ["run-1::V(out)", signal("V(out)", "voltage", "V")],
        ["run-1::P(x)", signal("P(x)", "power", "W")],
      ]),
    });
    render(<Axes axesId="ax-1" width={600} height={300} />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    // A third quantity is a new spine, so the chart is rebuilt for it. uPlot reports its first
    // scales from a microtask; a zoom set before that runs is the one the user asked for.
    act(() => {
      useWaveformStore.getState().addSignalToAxes("ax-1", "run-1", "P(x)");
    });
    useWaveformStore.getState().setAxesZoom("ax-1", 6e-5, 8e-5);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    const entry = useWaveformStore.getState().axes.get("ax-1");
    expect([entry?.xMin, entry?.xMax], "the store still holds the zoom").toEqual([6e-5, 8e-5]);
    const chart = (
      globalThis as {
        __gensim_charts?: Map<string, { scales: Record<string, { min?: number; max?: number }> }>;
      }
    ).__gensim_charts?.get("ax-1");
    expect(chart?.scales.x?.min, "and the chart shows it").toBeCloseTo(6e-5, 12);
    expect(chart?.scales.x?.max).toBeCloseTo(8e-5, 12);
  });
});
