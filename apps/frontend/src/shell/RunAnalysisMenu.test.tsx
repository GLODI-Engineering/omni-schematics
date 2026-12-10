/**
 * #393: Run is a split button. The main face runs the current analysis; the arrow lists the
 * sheet's declared analyses, and an entry runs that one directly through `triggerRun(id)`.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const triggerRun = vi.fn(async (_analysisId?: string) => {});
vi.mock("./run", () => ({
  triggerRun: (analysisId?: string) => triggerRun(analysisId),
  triggerCancel: vi.fn(),
}));

import { useGraphStore, useIpcStore } from "../store";
import { MainToolbar } from "./MainToolbar";
import { describeAnalysis } from "./RunAnalysisMenu";

const TRAN_SHORT = { id: "tran_short", type: "TRAN", t_end: 1e-3, t_step: 1e-6 } as const;
const TRAN_LONG = { id: "tran_long", type: "TRAN", t_end: 20e-3, t_step: 1e-6 } as const;
const OP = { id: "op1", type: "OP" } as const;

function declare(analyses: readonly object[], defaultAnalysis?: string) {
  const doc = useGraphStore.getState().document;
  useGraphStore.setState({
    document: {
      ...doc,
      model: {
        ...doc.model,
        simulation: {
          ...doc.model.simulation,
          analyses: [...analyses],
          default_analysis: defaultAnalysis ?? null,
        },
      },
    },
  } as never);
}

const arrow = () => screen.queryByRole("button", { name: "Choose an analysis to run" });

afterEach(cleanup);
beforeEach(() => {
  triggerRun.mockClear();
  useIpcStore.setState(useIpcStore.getInitialState());
});

describe("the split Run button (#393)", () => {
  it("lists every declared analysis, and marks the one Run's face runs", () => {
    declare([TRAN_SHORT, TRAN_LONG, OP], "tran_short");
    render(<MainToolbar onAction={() => {}} />);
    fireEvent.click(arrow() as HTMLElement);

    const items = screen.getAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "tran_short — transient, 1ms",
      "tran_long — transient, 20ms",
      "op1 — operating point",
    ]);
    expect(items[0]?.getAttribute("aria-pressed")).toBe("true");
    expect(items[1]?.hasAttribute("aria-pressed")).toBe(false);
  });

  it("runs the chosen analysis, not the current one, and closes", () => {
    declare([TRAN_SHORT, TRAN_LONG], "tran_short");
    render(<MainToolbar onAction={() => {}} />);
    fireEvent.click(arrow() as HTMLElement);
    fireEvent.click(screen.getByRole("menuitem", { name: /tran_long/ }));

    expect(triggerRun).toHaveBeenCalledTimes(1);
    expect(triggerRun).toHaveBeenCalledWith("tran_long");
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("leaves the main face running the current analysis", () => {
    declare([TRAN_SHORT, TRAN_LONG], "tran_long");
    render(<MainToolbar onAction={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    expect(triggerRun).toHaveBeenCalledWith(undefined);
  });

  it("marks the first analysis current when the sheet names no default", () => {
    declare([TRAN_SHORT, TRAN_LONG]);
    render(<MainToolbar onAction={() => {}} />);
    fireEvent.click(arrow() as HTMLElement);
    expect(screen.getAllByRole("menuitem")[0]?.getAttribute("aria-pressed")).toBe("true");
  });

  it("says so when the sheet declares no analysis, rather than showing an empty list", () => {
    declare([]);
    render(<MainToolbar onAction={() => {}} />);
    fireEvent.click(arrow() as HTMLElement);
    const only = screen.getByRole("menuitem");
    expect(only.textContent).toBe("This sheet declares no analysis");
    expect((only as HTMLButtonElement).disabled).toBe(true);
  });

  it("is gone while a run is in flight, when the face is Stop", () => {
    declare([TRAN_SHORT]);
    useIpcStore.setState({ runStartedAt: Date.now() });
    render(<MainToolbar onAction={() => {}} />);
    expect(arrow()).toBeNull();
  });

  it("is gone for an imported deck, which runs its own analysis card", () => {
    declare([TRAN_SHORT]);
    useIpcStore.setState({ importedNetlist: "* deck\n.tran 1u 1m\n.end\n" });
    render(<MainToolbar onAction={() => {}} />);
    expect(arrow()).toBeNull();
  });

  it("is pinned like Run, so the toolbar's overflow never hides it", () => {
    declare([TRAN_SHORT]);
    render(<MainToolbar onAction={() => {}} />);
    expect(arrow()?.hasAttribute("data-toolbar-pin")).toBe(true);
  });

  it("names a transient without a readable window by its id and kind alone", () => {
    expect(describeAnalysis({ id: "t", type: "TRAN", t_end: "{T}" } as never)).toBe(
      "t — transient",
    );
  });
});
