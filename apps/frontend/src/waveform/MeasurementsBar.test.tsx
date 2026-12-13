import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { useWaveformStore } from "../store/waveform";
import { MeasurementsBar, formatSpan } from "./MeasurementsBar";
import { measureIntegral } from "./measurements";
import type { WaveformSignal } from "./types";

/** A 1 V amplitude sine at 1 kHz, exactly two periods. */
function sine(name: string): WaveformSignal {
  const n = 2000;
  const time = new Float64Array(n);
  const values = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    time[i] = (i / n) * 2e-3;
    values[i] = Math.sin(2 * Math.PI * 1000 * time[i]);
  }
  return {
    simId: "run-1",
    name,
    analysis: "tran",
    quantity: "voltage",
    unit: "V",
    domain: "time",
    time,
    values,
  };
}

function seed(): string {
  useWaveformStore.setState({
    figures: new Map(),
    axes: new Map(),
    couplingGroups: new Map(),
    signalCache: new Map(),
    activeAxesId: null,
  });
  const store = useWaveformStore.getState();
  store.cacheSignal("run-1", "V(a)", sine("V(a)"));
  const figureId = useWaveformStore.getState().createFigure("Results", 1, 1);
  const axesId = useWaveformStore.getState().createAxes(figureId, 0, 0);
  useWaveformStore.getState().addSignalToAxes(axesId, "run-1", "V(a)");
  return axesId;
}

beforeEach(seed);

/** Opens the chooser, which is folded on first open (#506). */
function unfold() {
  fireEvent.click(screen.getByRole("button", { name: "Choose measurements" }));
}

describe("MeasurementsBar", () => {
  /**
   * The previous bar — and the whole measurement library behind it — was
   * never mounted anywhere in the app. Everything below is a check that it
   * is now reachable and correct, not merely present.
   */
  /**
   * #533: every trace is measured until it is unticked, and the numbers show without opening
   * anything. The bar used to measure nothing until a trace was ticked, and read
   * "0 of 1 signal · Peak-to-peak" with no values: a strip that looked empty.
   */
  it("measures every trace on the axes by default, folded or not", async () => {
    render(<MeasurementsBar axesId={seed()} />);
    expect(screen.getByRole("rowheader", { name: "V(a)" })).toBeTruthy();
    await waitFor(() => expect(screen.getByText(/707(\.\d+)? mV/)).toBeTruthy());
  });

  it("measures nothing once the last trace is unticked, and says how to get one back", () => {
    const axesId = seed();
    useWaveformStore.getState().setAxesMeasuredSignals(axesId, []);
    render(<MeasurementsBar axesId={axesId} />);
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getByText(/No trace is measured/)).toBeTruthy();
  });

  it("keeps a choice by signal name, so the next run is measured the same way", () => {
    const axesId = seed();
    useWaveformStore.getState().cacheSignal("run-1", "V(b)", sine("V(b)"));
    useWaveformStore.getState().addSignalToAxes(axesId, "run-1", "V(b)");
    // Chosen on an earlier run, whose sim id is not this one.
    useWaveformStore.getState().setAxesMeasuredSignals(axesId, ["run-0::V(b)"]);
    render(<MeasurementsBar axesId={axesId} />);
    expect(screen.getByRole("rowheader", { name: "V(b)" })).toBeTruthy();
    expect(screen.queryByRole("rowheader", { name: "V(a)" })).toBeNull();
  });

  /**
   * #533: the default window is the one on screen. The mean of a sine over its first half
   * period is 2/pi of its amplitude; over the two whole periods it is zero.
   */
  it("measures what the plot shows by default, and the whole run under Full", async () => {
    const axesId = seed();
    useWaveformStore.getState().setAxesMeasurements(axesId, ["mean"]);
    useWaveformStore.getState().setAxesZoom(axesId, 0, 0.5e-3);
    render(<MeasurementsBar axesId={axesId} />);
    const view = screen.getByRole("button", { name: "View" });
    expect(view.getAttribute("aria-pressed")).toBe("true");
    await waitFor(() => expect(screen.getByText(/^63\d(\.\d+)? mV$/)).toBeTruthy());
    expect(screen.getByTestId("measurement-span").textContent).toBe("View 0.000–500.0 µs");

    // Zoom again: the numbers follow once the view holds still.
    useWaveformStore.getState().setAxesZoom(axesId, 0.5e-3, 1e-3);
    await waitFor(() => expect(screen.getByText(/^-63\d(\.\d+)? mV$/)).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "Full" }));
    await waitFor(() =>
      expect(screen.getByTestId("measurement-span").textContent).toMatch(/^Full run 0\.000–/),
    );
    const cell = screen.getAllByRole("cell")[0]?.textContent ?? "";
    expect(Math.abs(Number.parseFloat(cell))).toBeLessThan(5);
  });

  it("offers every signal on the axes as a chip", () => {
    const axesId = seed();
    useWaveformStore.getState().cacheSignal("run-1", "V(b)", sine("V(b)"));
    useWaveformStore.getState().addSignalToAxes(axesId, "run-1", "V(b)");
    render(<MeasurementsBar axesId={axesId} />);
    unfold();
    const group = screen.getByRole("group", { name: "Signals to measure" });
    expect(within(group).getByLabelText("V(a)")).toBeTruthy();
    expect(within(group).getByLabelText("V(b)")).toBeTruthy();
  });

  it("shows a column per measurement and a row for each chosen trace", async () => {
    const axesId = seed();
    useWaveformStore.getState().setAxesMeasuredSignals(axesId, ["run-1::V(a)"]);
    render(<MeasurementsBar axesId={axesId} />);
    expect(screen.getByRole("columnheader", { name: "RMS" })).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "Mean" })).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "Peak-to-peak" })).toBeTruthy();
    expect(screen.getByRole("rowheader", { name: "V(a)" })).toBeTruthy();
  });

  it("leaves an unticked trace out of the table", () => {
    const axesId = seed();
    useWaveformStore.getState().cacheSignal("run-1", "V(b)", sine("V(b)"));
    useWaveformStore.getState().addSignalToAxes(axesId, "run-1", "V(b)");
    useWaveformStore.getState().setAxesMeasuredSignals(axesId, ["run-1::V(a)"]);
    render(<MeasurementsBar axesId={axesId} />);
    expect(screen.getByRole("rowheader", { name: "V(a)" })).toBeTruthy();
    expect(screen.queryByRole("rowheader", { name: "V(b)" })).toBeNull();
  });

  it("reports the RMS of a sine as its amplitude over root two", async () => {
    const axesId = seed();
    useWaveformStore.getState().setAxesMeasuredSignals(axesId, ["run-1::V(a)"]);
    render(<MeasurementsBar axesId={axesId} />);
    await waitFor(() => {
      expect(screen.getByText(/707(\.\d+)? mV/)).toBeTruthy();
    });
  });

  /**
   * The whole library is on the bar now, not behind a menu. The dropdown
   * held about one and a half entries before the bar clipped it, so
   * choosing from it meant scrolling a list through a slot.
   */
  it("puts every measurement on the bar, with the defaults already on", () => {
    render(<MeasurementsBar axesId={seed()} />);
    unfold();
    const group = screen.getByRole("group", { name: "Measurements" });
    const duty = within(group).getByLabelText("Duty cycle") as HTMLInputElement;
    const rms = within(group).getByLabelText("RMS") as HTMLInputElement;
    expect(duty.checked).toBe(false);
    expect(rms.checked).toBe(true);
  });

  /**
   * #506: unfolded, the eleven measurement chips and the signal chips took nearly the whole axes
   * in a 2x2 figure, and the old fold hid only the table, so every trace of a fresh run was a
   * strip. The bar now opens folded to one line, and folding hides the chooser.
   */
  it("opens folded: no chips, and the table already there", () => {
    render(<MeasurementsBar axesId={seed()} />);
    expect(screen.queryByRole("group", { name: "Measurements" })).toBeNull();
    expect(screen.queryByRole("group", { name: "Signals to measure" })).toBeNull();
    expect(screen.getByRole("columnheader", { name: "RMS" })).toBeTruthy();
    const fold = screen.getByRole("button", { name: "Choose measurements" });
    expect(fold.getAttribute("aria-expanded")).toBe("false");
  });

  it("folding again hides the chooser, not only the table", () => {
    render(<MeasurementsBar axesId={seed()} />);
    unfold();
    expect(screen.getByRole("group", { name: "Measurements" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Hide the measurement choices" }));
    expect(screen.queryByRole("group", { name: "Measurements" })).toBeNull();
    expect(screen.queryByRole("group", { name: "Signals to measure" })).toBeNull();
  });

  it("still shows the results already asked for while folded", () => {
    const axesId = seed();
    useWaveformStore.getState().setAxesMeasuredSignals(axesId, ["run-1::V(a)"]);
    render(<MeasurementsBar axesId={axesId} />);
    expect(screen.queryByRole("group", { name: "Measurements" })).toBeNull();
    expect(screen.getByRole("rowheader", { name: "V(a)" })).toBeTruthy();
  });

  it("will not measure between cursors until both are placed", () => {
    render(<MeasurementsBar axesId={seed()} />);
    const button = screen.getByRole("button", { name: "A–B" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
  });

  it("enables the cursor window once A and B exist", () => {
    const axesId = seed();
    useWaveformStore.getState().setAxesCursor(axesId, "A", 0.5e-3);
    useWaveformStore.getState().setAxesCursor(axesId, "B", 1.5e-3);
    render(<MeasurementsBar axesId={axesId} />);
    expect((screen.getByRole("button", { name: "A–B" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("renders nothing for an axes with no traces", () => {
    const figureId = useWaveformStore.getState().createFigure("Empty", 1, 1);
    const axesId = useWaveformStore.getState().createAxes(figureId, 0, 0);
    const { container } = render(<MeasurementsBar axesId={axesId} />);
    expect(container.querySelector(".measurements-bar")).toBeNull();
  });
});

describe("measureIntegral", () => {
  it("gives the area under a trace, matching the engine's own `integ`", () => {
    // A ramp from 0 to 1 over 1 s has area 1/2.
    const n = 1001;
    const time = new Float64Array(n);
    const values = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      time[i] = i / (n - 1);
      values[i] = time[i] as number;
    }
    expect(measureIntegral(time, values).value).toBeCloseTo(0.5, 9);
  });

  it("integrates only the window it is given", () => {
    const n = 1001;
    const time = new Float64Array(n);
    const values = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      time[i] = i / (n - 1);
      values[i] = 1;
    }
    expect(measureIntegral(time, values, 0.25, 0.75).value).toBeCloseTo(0.5, 6);
  });

  it("has nothing to say about a single sample", () => {
    expect(
      Number.isNaN(measureIntegral(Float64Array.from([0]), Float64Array.from([1])).value),
    ).toBe(true);
  });
});

describe("formatSpan (#533)", () => {
  it("writes both ends in the larger end's prefix", () => {
    expect(formatSpan(1.414e-3, 1.44e-3)).toBe("1.414–1.440 ms");
    expect(formatSpan(0, 100e-6)).toBe("0.000–100.0 µs");
    expect(formatSpan(0.5, 2)).toBe("0.500–2.000 s");
  });
});
