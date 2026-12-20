import { beforeEach, describe, expect, it, vi } from "vitest";

import type { RunEventSummary } from "@gensim/webview-protocol";

import { useIpcStore } from "../store/ipc";
import { useWaveformStore } from "../store/waveform";
import { eventDrawings, eventOverlays, sameOverlays } from "./event-marks";
import { requestSeekToEvent, seekWaveformTo } from "./seek-to-event";

const { isVsCodeHost, getWebviewInit, postToHost } = vi.hoisted(() => ({
  isVsCodeHost: vi.fn(() => false),
  getWebviewInit: vi.fn(() => null as unknown),
  postToHost: vi.fn(),
}));
vi.mock("../ipc/vscode-host", () => ({ isVsCodeHost, getWebviewInit, postToHost }));

const event = (over: Partial<RunEventSummary>): RunEventSummary => ({
  rule: "overvoltage",
  target: "DSW",
  severity: "warning",
  time: 0,
  value: 0,
  limit: 0,
  unit: "V",
  detail: "",
  ...over,
});

/** An axes in the store, as the viewer builds them. */
function axes(id: string, over: Record<string, unknown> = {}) {
  useWaveformStore.setState((state) => {
    const map = new Map(state.axes);
    map.set(id, {
      id,
      figureId: "fig",
      row: 0,
      col: 0,
      signals: [],
      mode: "time",
      ...over,
    } as never);
    return { axes: map } as never;
  });
}

beforeEach(() => {
  isVsCodeHost.mockReturnValue(false);
  getWebviewInit.mockReturnValue(null);
  postToHost.mockClear();
  useWaveformStore.setState({ axes: new Map() } as never);
  useIpcStore.setState({ runEvents: [] } as never);
});

describe("a finding is marked where it happened (#357)", () => {
  it("places a mark at the instant's pixel and a band across the pair's", () => {
    // The projection is given rather than taken from a chart: the failure this
    // guards is arithmetic -- a band with a negative width draws as nothing --
    // and a test that needed a canvas to catch it would not exist.
    const drawings = eventDrawings([
      event({ kind: "instant", time: 2 }),
      event({ rule: "overcurrent", kind: "enter", time: 4 }),
      event({ rule: "overcurrent", kind: "leave", time: 6 }),
    ]);
    const placed = eventOverlays(drawings, (value) => value * 10);
    expect(placed).toHaveLength(2);
    expect(placed[0]).toMatchObject({ kind: "mark", left: 20 });
    expect(placed[1]).toMatchObject({ kind: "band", left: 40, width: 20 });
  });

  it("gives a zero-length band a visible width rather than none", () => {
    // An enter and a leave at one instant is a real record: a violation that
    // lasted less than a step. Drawn at its true width it is zero pixels, which
    // is a finding that silently is not on the plot.
    const drawings = eventDrawings([
      event({ kind: "enter", time: 1 }),
      event({ kind: "leave", time: 1 }),
    ]);
    const [band] = eventOverlays(drawings, (value) => value * 10);
    expect(band.width).toBeGreaterThanOrEqual(1);
  });

  it("draws a band the same way whichever edge is left on screen", () => {
    // A reversed x axis is a view setting, not a mistake.
    const drawings = eventDrawings([
      event({ kind: "enter", time: 4 }),
      event({ kind: "leave", time: 6 }),
    ]);
    const [band] = eventOverlays(drawings, (value) => -value * 10);
    expect(band).toMatchObject({ left: -60, width: 20 });
  });

  it("leaves out a finding that cannot be placed at all", () => {
    // An empty chart projects to NaN. A div at `left: NaN` is laid out at 0,
    // which would put every unplaceable finding on the y axis.
    const drawings = eventDrawings([event({ kind: "instant", time: 1 })]);
    expect(eventOverlays(drawings, () => Number.NaN)).toEqual([]);
  });

  it("knows when two placements would draw the same thing", () => {
    // The guard that keeps the effect from looping: see `sameOverlays`.
    const drawings = eventDrawings([event({ kind: "instant", time: 1 })]);
    const once = eventOverlays(drawings, (v) => v);
    const again = eventOverlays(drawings, (v) => v);
    expect(once).not.toBe(again);
    expect(sameOverlays(once, again)).toBe(true);
    expect(
      sameOverlays(
        once,
        eventOverlays(drawings, (v) => v + 1),
      ),
    ).toBe(false);
  });
});

describe("taking the plot to a finding (#357)", () => {
  it("puts the cursor on the instant, on every time axes", () => {
    axes("a");
    axes("b");
    expect(seekWaveformTo(3e-3)).toBe(2);
    expect(useWaveformStore.getState().axes.get("a")?.cursorA).toBe(3e-3);
    expect(useWaveformStore.getState().axes.get("b")?.cursorA).toBe(3e-3);
  });

  it("leaves an xy or Bode axes alone, where x is not a time", () => {
    // A cursor placed at 3e-3 on a frequency axis is at 3 mHz, which is a
    // coincidence of numbers drawn as a finding.
    axes("bode", { mode: "bode" });
    axes("xy", { mode: "xy" });
    expect(seekWaveformTo(3e-3)).toBe(0);
    expect(useWaveformStore.getState().axes.get("bode")?.cursorA).toBeUndefined();
  });

  it("brings an off-screen instant into view, keeping the user's zoom", () => {
    // Somebody looking at 2 µs of a 20 ms run chose that scale; answering their
    // click by fitting the whole run throws it away.
    axes("a", { xMin: 0, xMax: 1e-6 });
    seekWaveformTo(5e-3);
    const entry = useWaveformStore.getState().axes.get("a");
    expect(entry?.xMin).toBeLessThan(5e-3);
    expect(entry?.xMax).toBeGreaterThan(5e-3);
    expect((entry?.xMax as number) - (entry?.xMin as number)).toBeLessThan(1e-5);
  });

  it("leaves the view alone when the instant is already in it", () => {
    axes("a", { xMin: 0, xMax: 1e-2 });
    seekWaveformTo(5e-3);
    expect(useWaveformStore.getState().axes.get("a")).toMatchObject({ xMin: 0, xMax: 1e-2 });
  });

  it("does nothing with a time that is not a number", () => {
    axes("a");
    expect(seekWaveformTo(Number.NaN)).toBe(0);
    expect(useWaveformStore.getState().axes.get("a")?.cursorA).toBeUndefined();
  });

  it("does not reach for a host: the list and the plot are one page", () => {
    // Inside VS Code the findings are in VS Code's own Problems panel, which
    // cannot carry this control, and the webview renders no Problems surface
    // of its own -- so there is no click here to carry anywhere, and a message
    // for one would be machinery with nothing to call it (#630).
    isVsCodeHost.mockReturnValue(true);
    getWebviewInit.mockReturnValue({ documentUri: "file:///s.gsim_sch" });
    axes("a");
    requestSeekToEvent(4e-3);
    expect(postToHost).not.toHaveBeenCalled();
    expect(useWaveformStore.getState().axes.get("a")?.cursorA).toBe(4e-3);
  });

  it("brings the plot's tab forward, so the cursor is where the user is looking", () => {
    axes("a");
    requestSeekToEvent(4e-3);
    expect(useWaveformStore.getState().axes.get("a")?.cursorA).toBe(4e-3);
    expect(useIpcStore.getState().activeEditorTabId).toBe("core.waveform");
  });
});
