/**
 * #530: a new window of samples is drawn into the chart that is there. The effect that builds
 * the chart had a cleanup destroying it, which React runs before every re-run, so each window
 * read built a new chart -- and a new chart reflowed the panel, which started the next read.
 */
import { act, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useWaveformStore } from "../store/waveform";
import { Axes } from "./Axes";
import type { WaveformSignal } from "./types";

type Chart = { data: unknown[] };
const charts = () =>
  (globalThis as { __gensim_charts?: Map<string, Chart> }).__gensim_charts ?? new Map();

function window(from: number, to: number, name: string, quantity: string, unit: string) {
  const n = 50;
  const time = new Float64Array(n);
  const values = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    time[i] = from + ((to - from) * i) / (n - 1);
    values[i] = Math.sin(i);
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

function cacheFor(from: number, to: number) {
  return new Map([
    ["run-1::I(l1)", window(from, to, "I(l1)", "current", "A")],
    ["run-1::V(n_cout_p)", window(from, to, "V(n_cout_p)", "voltage", "V")],
  ]);
}

describe("a new window keeps the chart (#530)", () => {
  afterEach(() => {
    useWaveformStore.setState({
      figures: new Map(),
      axes: new Map(),
      couplingGroups: new Map(),
      signalCache: new Map(),
    });
  });

  it("draws a new window into the same chart, and builds one only for a new spine", () => {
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
              { simId: "run-1", signalName: "V(n_cout_p)", color: "#3b82f6" },
            ],
          },
        ],
      ]),
      couplingGroups: new Map(),
      signalCache: cacheFor(0, 1e-3),
    });
    const { unmount } = render(<Axes axesId="ax-1" width={600} height={300} />);
    const first = charts().get("ax-1");
    expect(first).toBeDefined();

    act(() => useWaveformStore.setState({ signalCache: cacheFor(2.5e-4, 7.5e-4) }));
    expect(charts().get("ax-1"), "the same chart, with the new window in it").toBe(first);
    expect((first?.data[0] as Float64Array)[0]).toBeCloseTo(2.5e-4, 12);

    // A third quantity is a new spine: that one does need a new chart.
    act(() => {
      const cache = cacheFor(2.5e-4, 7.5e-4);
      cache.set("run-1::P(x)", window(2.5e-4, 7.5e-4, "P(x)", "power", "W"));
      useWaveformStore.getState().addSignalToAxes("ax-1", "run-1", "P(x)");
      useWaveformStore.setState({ signalCache: cache });
    });
    expect(charts().get("ax-1")).not.toBe(first);

    unmount();
    expect(charts().has("ax-1"), "unmounting destroys it").toBe(false);
  });
});
