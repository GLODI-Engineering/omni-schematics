/** #528: the plot toolbar's actions, its keys, and Back/Forward through the views. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useWaveformStore } from "../store/waveform";
import {
  commandForKey,
  cursorsShown,
  dragModeOf,
  home,
  runCommand,
  targetAxes,
  zoomTime,
} from "./plot-actions";
import type { WaveformSignal } from "./types";
import {
  canGoBack,
  canGoForward,
  goBack,
  goForward,
  installViewHistory,
  resetViewHistory,
} from "./view-history";

function ramp(name: string): WaveformSignal {
  const time = new Float64Array(1001).map((_, i) => i * 1e-6);
  return {
    simId: "run-1",
    name,
    analysis: "tran",
    quantity: "current",
    unit: "A",
    domain: "time",
    time,
    values: time.map((t) => t * 1e3),
  };
}

let figureId = "";
let left = "";
let right = "";

beforeEach(() => {
  vi.useFakeTimers();
  resetViewHistory();
  useWaveformStore.setState({
    figures: new Map(),
    axes: new Map(),
    couplingGroups: new Map(),
    signalCache: new Map(),
    activeAxesId: null,
  });
  const store = useWaveformStore.getState();
  store.cacheSignal("run-1", "I(l1)", ramp("I(l1)"));
  figureId = store.createFigure("Simulation", 1, 2);
  left = useWaveformStore.getState().createAxes(figureId, 0, 0);
  right = useWaveformStore.getState().createAxes(figureId, 0, 1);
  useWaveformStore.getState().addSignalToAxes(left, "run-1", "I(l1)");
  useWaveformStore.getState().addSignalToAxes(right, "run-1", "I(l1)");
  // createAxes selects the axes it made; these start with none selected.
  useWaveformStore.getState().setActiveAxes(null);
  installViewHistory();
});

afterEach(() => {
  resetViewHistory();
  vi.useRealTimers();
});

const view = (id: string) => {
  const axes = useWaveformStore.getState().axes.get(id);
  return [axes?.xMin, axes?.xMax];
};

describe("the plot toolbar (#528)", () => {
  it("acts on the selected axes, or on every axes of the figure when none is", () => {
    expect(targetAxes(figureId)).toEqual([left, right]);
    useWaveformStore.getState().setActiveAxes(right);
    expect(targetAxes(figureId)).toEqual([right]);
  });

  it("Home shows the whole run, and zoom in works from there and out stops at the run", () => {
    home([left]);
    expect(view(left)).toEqual([0, 1e-3]);
    zoomTime([left], 0.5);
    expect(view(left)[0]).toBeCloseTo(0.25e-3, 12);
    expect(view(left)[1]).toBeCloseTo(0.75e-3, 12);
    zoomTime([left], 2);
    zoomTime([left], 2);
    zoomTime([left], 2);
    // Never past the run: out ends at the full extent, and in still works from it.
    expect(view(left)).toEqual([0, 1e-3]);
    zoomTime([left], 0.5);
    expect(view(left)[1]! - view(left)[0]!).toBeCloseTo(0.5e-3, 12);
  });

  it("Back and Forward walk the views, a burst of changes being one step", () => {
    home([left]);
    vi.advanceTimersByTime(500);
    // A wheel spin: many writes, one step.
    for (let k = 1; k <= 5; k++) useWaveformStore.getState().setAxesZoom(left, 0, 1e-3 / (k + 1));
    vi.advanceTimersByTime(500);
    zoomTime([left], 0.5);
    vi.advanceTimersByTime(500);
    const zoomed = view(left);

    expect(canGoBack(left)).toBe(true);
    goBack(left);
    expect(view(left)).toEqual([0, 1e-3 / 6]);
    vi.advanceTimersByTime(700);
    goBack(left);
    expect(view(left)).toEqual([0, 1e-3]);
    vi.advanceTimersByTime(700);
    expect(canGoForward(left)).toBe(true);
    goForward(left);
    goForward(left);
    expect(view(left)).toEqual(zoomed);
    expect(canGoForward(left)).toBe(false);
  });

  it("Pan and Zoom box are one mode for the whole figure", () => {
    expect(dragModeOf([left, right])).toBe("box");
    runCommand(figureId, "pan");
    expect(dragModeOf([left, right])).toBe("pan");
    runCommand(figureId, "box");
    expect(dragModeOf([left, right])).toBe("box");
  });

  it("Cursors puts A and B in the view and measures between them; again takes them off", () => {
    useWaveformStore.getState().setActiveAxes(left);
    home([left]);
    runCommand(figureId, "cursors");
    const axes = useWaveformStore.getState().axes.get(left);
    expect(axes?.cursorA).toBeCloseTo(1e-3 / 3, 12);
    expect(axes?.cursorB).toBeCloseTo(2e-3 / 3, 12);
    expect(axes?.measureMode).toBe("cursors");
    expect(cursorsShown([left])).toBe(true);
    runCommand(figureId, "cursors");
    expect(useWaveformStore.getState().axes.get(left)?.cursorA).toBeUndefined();
    expect(useWaveformStore.getState().axes.get(left)?.measureMode).toBe("view");
  });

  it("Grid, markers and linked time are the figure's toggles, and unlinking undoes the coupling", () => {
    useWaveformStore.getState().ensureFigureXCoupling(figureId);
    const linked = useWaveformStore.getState().axes.get(left)?.couplingGroupId;
    expect(linked).toBeDefined();
    runCommand(figureId, "grid");
    runCommand(figureId, "markers");
    runCommand(figureId, "link-time");
    const figure = useWaveformStore.getState().figures.get(figureId);
    expect([figure?.showGrid, figure?.showMarkers, figure?.timeLinked]).toEqual([
      false,
      true,
      false,
    ]);
    expect(useWaveformStore.getState().axes.get(left)?.couplingGroupId).toBeUndefined();
    // A new axes does not link the figure again behind the user's back.
    useWaveformStore.getState().ensureFigureXCoupling(figureId);
    expect(useWaveformStore.getState().axes.get(left)?.couplingGroupId).toBeUndefined();
    runCommand(figureId, "link-time");
    expect(useWaveformStore.getState().axes.get(left)?.couplingGroupId).toBeDefined();
  });

  it("maps the keys the issue names, and leaves Ctrl and Cmd chords alone", () => {
    const key = (k: string, mods: Partial<{ altKey: boolean; ctrlKey: boolean }> = {}) =>
      commandForKey({ key: k, altKey: false, ctrlKey: false, metaKey: false, ...mods });
    expect(
      ["h", "p", "z", "+", "-", "x", "y", "c", "m", "g", "l", "Backspace"].map((k) => key(k)),
    ).toEqual([
      "home",
      "pan",
      "box",
      "zoom-in",
      "zoom-out",
      "fit-time",
      "fit-value",
      "cursors",
      "markers",
      "grid",
      "link-time",
      "back",
    ]);
    expect(key("ArrowLeft", { altKey: true })).toBe("back");
    expect(key("ArrowRight", { altKey: true })).toBe("forward");
    expect(key("z", { ctrlKey: true })).toBeNull();
  });
});
