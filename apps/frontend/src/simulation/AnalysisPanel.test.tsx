/**
 * FE-148: AnalysisPanel tests — Analyses + Initial Conditions, moved out of
 * SimSettingsPanel into the toolbar's "Simulation" button. Carries forward
 * FE-50's acceptance criteria for the analysis type and TRAN fields; AC is no
 * longer offered (#494).
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useGraphStore } from "../store";
import { AnalysisPanel } from "./AnalysisPanel";

afterEach(cleanup);

beforeEach(() => {
  useGraphStore.setState(useGraphStore.getInitialState());
});

describe("FE-148: AnalysisPanel", () => {
  it("test_seeds_default_tran: opening with no analyses seeds a default TRAN analysis with t_end visible", () => {
    render(<AnalysisPanel />);

    const tEndInput =
      screen.queryByLabelText(/t.?end/i) ?? screen.queryByPlaceholderText(/t.?end/i);
    expect(tEndInput).toBeTruthy();

    const fStart = screen.queryByLabelText(/f.?start/i);
    expect(fStart).toBeNull();
  });

  it("offers no AC analysis, which the engine does not run (#494)", () => {
    render(<AnalysisPanel />);
    expect(screen.queryByRole("radio", { name: "AC" })).toBeNull();
    expect(screen.queryByRole("radio", { name: "DC" })).toBeNull();
    expect(screen.getByRole("radio", { name: "TRAN" })).toBeTruthy();
  });

  it("test_no_default_analysis_dropdown: there is no separate 'Default analysis' selector", () => {
    render(<AnalysisPanel />);

    expect(screen.queryByText(/default analysis/i)).toBeNull();
  });

  it("test_apply_closes: clicking Apply calls onClose", () => {
    let closed = false;
    render(
      <AnalysisPanel
        onClose={() => {
          closed = true;
        }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /apply/i }));

    expect(closed).toBe(true);
  });
});
