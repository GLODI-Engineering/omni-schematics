/**
 * In the viewer, a finding takes the plot to its instant (#630).
 *
 * The marks put the findings on the axis; this is the way back. Inside VS Code
 * it is the only one: the findings are VS Code's diagnostics, a diagnostic
 * carries no control an extension can add, and the webview renders no Problems
 * surface of its own. So these assertions are about the viewer's own list --
 * that it is the plot's list, and that clicking a row moves the cursor the
 * measurement bar reads.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import React from "react";
import { beforeEach, describe, expect, it } from "vitest";

import { useIpcStore } from "../store/ipc";
import { useWaveformStore } from "../store/waveform";
import { RunFindingsStrip, detailOf } from "./RunFindingsStrip";

/** One enter/leave pair and one instant: a band and a mark, as the plot draws them. */
const EVENTS = [
  {
    kind: "enter",
    rule: "i_max",
    target: "L1",
    severity: "error",
    time: 1e-3,
    value: 12,
    limit: 10,
    unit: "A",
  },
  {
    kind: "leave",
    rule: "i_max",
    target: "L1",
    severity: "error",
    time: 1.4e-3,
    value: 9,
    limit: 10,
    unit: "A",
  },
  {
    kind: "instant",
    rule: "v_max",
    target: "C1",
    severity: "warning",
    time: 2e-3,
    value: 460,
    limit: 450,
    unit: "V",
  },
] as never;

function timeAxes(xMin: number, xMax: number) {
  useWaveformStore.setState({
    axes: new Map([
      [
        "ax1",
        {
          id: "ax1",
          mode: "time",
          xMin,
          xMax,
          cursorA: undefined,
          traces: [],
        },
      ],
    ]),
  } as never);
}

beforeEach(() => {
  useIpcStore.setState({ runEvents: EVENTS, lastManifest: { t_end: 3e-3 } } as never);
  timeAxes(0, 3e-3);
});

describe("the viewer's findings strip", () => {
  it("lists one row per drawing on the axis, not one per edge", () => {
    // Three events, two findings: the enter/leave pair is one violation.
    render(React.createElement(RunFindingsStrip));

    expect(screen.getByText("2 findings")).toBeTruthy();
    expect(screen.getAllByRole("button")).toHaveLength(2);
  });

  it("names each finding the way the mark does", () => {
    render(React.createElement(RunFindingsStrip));

    const rows = screen.getAllByRole("button");
    expect(rows[0]?.getAttribute("aria-label")).toContain(
      "i_max on L1: 12 A against a limit of 10",
    );
    expect(rows[1]?.getAttribute("aria-label")).toContain("v_max on C1: 460 V");
  });

  it("puts the cursor on the finding's instant when a row is clicked", () => {
    render(React.createElement(RunFindingsStrip));

    fireEvent.click(screen.getAllByRole("button")[1] as HTMLElement);

    // The instant itself, on cursor A, which is what the measurement bar reads.
    expect(useWaveformStore.getState().axes.get("ax1")?.cursorA).toBeCloseTo(2e-3, 12);
  });

  it("seeks a band to where it starts, not where it ends", () => {
    render(React.createElement(RunFindingsStrip));

    fireEvent.click(screen.getAllByRole("button")[0] as HTMLElement);

    expect(useWaveformStore.getState().axes.get("ax1")?.cursorA).toBeCloseTo(1e-3, 12);
  });

  it("brings an instant outside the view into it", () => {
    // Zoomed into the first 100 µs: the second finding is off-screen.
    timeAxes(0, 1e-4);
    render(React.createElement(RunFindingsStrip));

    fireEvent.click(screen.getAllByRole("button")[1] as HTMLElement);

    const axes = useWaveformStore.getState().axes.get("ax1");
    expect((axes?.xMin as number) <= 2e-3 && (axes?.xMax as number) >= 2e-3).toBe(true);
  });

  it("does not print the rule and the target twice in one row", () => {
    render(React.createElement(RunFindingsStrip));

    const rows = screen.getAllByRole("button");
    // The columns say `i_max` and `L1`; the sentence beside them starts at the value.
    expect(rows[0]?.textContent).toBe("i_maxL112 A against a limit of 10 A, from 1ms");
  });

  it("keeps a sentence whose opening is not the row's own columns", () => {
    expect(
      detailOf({
        kind: "mark",
        id: "x",
        time: 0,
        rule: "i_max",
        target: "L1",
        severity: "error",
        label: "something else entirely",
      }),
    ).toBe("something else entirely");
  });

  it("renders nothing when the run found nothing", () => {
    useIpcStore.setState({ runEvents: [] } as never);
    const { container } = render(React.createElement(RunFindingsStrip));

    expect(container.querySelector(".run-findings")).toBeNull();
  });
});
