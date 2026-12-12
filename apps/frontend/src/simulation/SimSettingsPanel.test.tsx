/**
 * SimSettingsPanel (Ctrl+E) opens the settings a run reads: the analyses and
 * the initial conditions. The Solver tab it used to hold is gone (#493).
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useGraphStore } from "../store";
import { SimSettingsPanel } from "./SimSettingsPanel";

afterEach(cleanup);

beforeEach(() => {
  useGraphStore.setState(useGraphStore.getInitialState());
});

describe("SimSettingsPanel", () => {
  it("offers no solver tolerances or method, since no run reads them (#493)", () => {
    render(<SimSettingsPanel />);
    expect(screen.queryByLabelText(/abstol/i)).toBeNull();
    expect(screen.queryByLabelText(/reltol/i)).toBeNull();
    expect(screen.queryByLabelText(/vntol/i)).toBeNull();
    expect(screen.queryByLabelText(/method/i)).toBeNull();
    expect(screen.queryByRole("tab", { name: /solver/i })).toBeNull();
  });

  it("opens the analyses and initial conditions instead", () => {
    render(<SimSettingsPanel />);
    expect(screen.getByRole("tab", { name: "Analyses" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Initial Conditions" })).toBeTruthy();
    expect(screen.getByText("t_step")).toBeTruthy();
  });

  it("test_apply_closes: clicking Apply calls onClose", () => {
    let closed = false;
    render(
      <SimSettingsPanel
        onClose={() => {
          closed = true;
        }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /apply/i }));
    expect(closed).toBe(true);
  });
});
