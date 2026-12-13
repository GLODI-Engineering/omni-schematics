/** #535: a figure described once and drawn as SVG with real traces, legends, labels and title. */
import { beforeEach, describe, expect, it } from "vitest";

import { useWaveformStore } from "../store/waveform";
import { DARK_THEME, buildFigureScene, niceTicks, reducePoints, sceneToSvg } from "./figure-scene";
import type { WaveformSignal } from "./types";

function wave(name: string, quantity: string, unit: string, f: (t: number) => number) {
  const time = new Float64Array(20001).map((_, i) => i * 50e-9);
  const signal: WaveformSignal = {
    simId: "run-1",
    name,
    analysis: "tran",
    quantity,
    unit,
    domain: "time",
    time,
    values: time.map(f),
  };
  return signal;
}

let figureId = "";

beforeEach(() => {
  useWaveformStore.setState({
    figures: new Map(),
    axes: new Map(),
    couplingGroups: new Map(),
    signalCache: new Map(),
    signalLabels: new Map(),
    activeAxesId: null,
  });
  const store = useWaveformStore.getState();
  store.cacheSignal(
    "run-1",
    "I(l1)",
    wave("I(l1)", "current", "A", (t) => 4 + Math.sin(t * 2e5)),
  );
  store.cacheSignal(
    "run-1",
    "V(n1)",
    wave("V(n1)", "voltage", "V", (t) => (t % 1e-5 < 4e-6 ? 48 : 0)),
  );
  store.setSignalLabels("run-1", { "v(n1)": "V(S1.s)" });
  figureId = store.createFigure("Buck start-up", 2, 1);
  const top = useWaveformStore.getState().createAxes(figureId, 0, 0);
  const bottom = useWaveformStore.getState().createAxes(figureId, 1, 0);
  useWaveformStore.getState().addSignalToAxes(top, "run-1", "I(l1)");
  useWaveformStore.getState().addSignalToAxes(bottom, "run-1", "V(n1)");
  useWaveformStore.getState().addSignalToAxes(bottom, "run-1", "I(l1)");
  useWaveformStore.getState().setAxesZoom(top, 2e-4, 4e-4);
});

describe("the exported figure (#535)", () => {
  it("lays out every axes, keeps each one's window, and names its traces for display", () => {
    const scene = buildFigureScene(useWaveformStore.getState(), figureId, 1000, 700);
    expect(scene.title).toBe("Buck start-up");
    expect(scene.axes).toHaveLength(2);
    const [top, bottom] = scene.axes;
    expect(top?.y).toBeLessThan(bottom?.y ?? 0);
    expect([top?.time.min, top?.time.max]).toEqual([2e-4, 4e-4]);
    expect(top?.series[0]?.points.every(([t]) => t >= 2e-4 - 1e-7 && t <= 4e-4 + 1e-7)).toBe(true);
    expect(bottom?.series.map((s) => s.label)).toEqual(["V(S1.s)", "I(l1)"]);
    // A voltage and a current: two value scales, as the chart's two spines.
    expect(bottom?.values.map((v) => v.label)).toEqual(["Voltage (V)", "Current (A)"]);
  });

  it("reduces a trace to what can be seen, keeping its peaks", () => {
    const signal = wave("x", "voltage", "V", (t) => (Math.abs(t - 5e-4) < 1e-7 ? 99 : 0));
    const points = reducePoints(signal, 0, 1e-3, 200);
    expect(points.length).toBeLessThanOrEqual(400);
    expect(Math.max(...points.map(([, v]) => v))).toBe(99);
  });

  it("draws an SVG whose traces are polylines, with legends, axis labels and the title", () => {
    const svg = sceneToSvg(buildFigureScene(useWaveformStore.getState(), figureId, 1000, 700));
    expect(svg.startsWith("<?xml")).toBe(true);
    expect(svg.match(/<polyline class="trace"/g)).toHaveLength(3);
    expect(svg).toContain(">Buck start-up</text>");
    expect(svg).toContain(">V(S1.s)</text>");
    expect(svg).toContain(">Time (s)</text>");
    expect(svg).toContain(">Current (A)</text>");
    expect(svg).not.toContain("<image");
    expect(svg).toContain('fill="#ffffff"');
    expect(
      sceneToSvg(buildFigureScene(useWaveformStore.getState(), figureId, 1000, 700), DARK_THEME),
    ).toContain('fill="#1e1e1e"');
  });

  it("leaves the grid out when the toolbar turned it off", () => {
    const withGrid = sceneToSvg(buildFigureScene(useWaveformStore.getState(), figureId, 800, 600));
    useWaveformStore.getState().setFigureOption(figureId, "showGrid", false);
    const without = sceneToSvg(buildFigureScene(useWaveformStore.getState(), figureId, 800, 600));
    expect((withGrid.match(/<line /g) ?? []).length).toBeGreaterThan(0);
    expect(without.match(/<line /g)).toBeNull();
  });

  it("picks tick steps of 1, 2 or 5 times a power of ten", () => {
    expect(niceTicks(0, 1e-3, 5)).toEqual([0, 0.0002, 0.0004, 0.0006, 0.0008, 0.001]);
    expect(niceTicks(-3, 47, 5)).toEqual([0, 10, 20, 30, 40]);
  });

  it("says so when there is nothing to export", () => {
    const empty = useWaveformStore.getState().createFigure("Empty", 1, 1);
    expect(() => buildFigureScene(useWaveformStore.getState(), empty, 800, 600)).toThrow(
      /no plots/,
    );
  });
});
