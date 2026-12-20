/**
 * Simulate (Ctrl+T): what Run asks for, and what it says about the answer.
 *
 * Rewritten by #159. These tests used to mock the kernel socket's `execute`
 * and assert on the manifest it answered with; the solver runs in the
 * extension host now, so what is mocked is the host request and what is
 * asserted is the request's shape and the reporting of its outcome. The axes
 * layout the old version checked through this path moved to
 * `waveform/populate.test.ts` with `populateWaveformViewer`.
 */

import { act } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useToastStore } from "../store/toast";
import { triggerCancel, triggerRun } from "./run";

// ---------------------------------------------------------------------------
// The host, and the compiler
// ---------------------------------------------------------------------------
const mockRequestRun = vi.hoisted(() => vi.fn());
const mockCancelRun = vi.hoisted(() => vi.fn());
vi.mock("./run-host", () => ({
  requestRun: mockRequestRun,
  cancelRun: mockCancelRun,
  runInFlight: () => null,
}));

const mockSetProblems = vi.fn();
const mockSetActiveEditorTab = vi.fn();
const mockAppendOutput = vi.fn();
const mockSetRunStartedAt = vi.fn();
const mockSetLastNetlist = vi.fn();
const mockOpenDiagnostics = vi.fn();

// The compiler is in the editor now (#158), so Run goes through it before it
// reaches the host. These tests are about the run flow, not about compiling:
// `src/engine/engine.test.ts` is where the real engine compiles real documents
// and is held to the netlist, byte for byte.
const mockInitEngine = vi.hoisted(() => vi.fn().mockResolvedValue({}));
const mockCompileSchematic = vi.hoisted(() =>
  vi.fn(() => ({ netlist: "* mocked\nr1 n1 0 1\n", notes: [], provenance: null })),
);
vi.mock("../engine/engine", () => ({
  initEngine: mockInitEngine,
  compileSchematic: mockCompileSchematic,
  resetEngineForTests: () => {},
  engineVersion: () => "0.0.0-test",
}));

let isModelValid = true;
vi.mock("../store", () => ({
  useGraphStore: {
    getState: () => ({
      document: {
        model: {
          name: "sheet",
          // One block, because Run refuses an empty sheet rather than sending
          // a netlist with nothing in it. The empty case has its own tests in
          // run-feedback.test.ts.
          blocks: [{ id: "a" }],
          wires: isModelValid
            ? []
            : [{ from: { block: "a", port: "out" }, to: { block: "a", port: "in" } }],
        },
      },
    }),
  },
  useIpcStore: {
    getState: () => ({
      status: "idle",
      // Read by `publishCompilerNotes` and `publishRunEvents`, which Run calls
      // on every run so neither outlives the edit that fixed it.
      problems: [],
      setProblems: mockSetProblems,
      setActiveEditorTab: mockSetActiveEditorTab,
      appendOutput: mockAppendOutput,
      setRunStartedAt: mockSetRunStartedAt,
      setRunMeasurements: vi.fn(),
      setRunEvents: vi.fn(),
      setLastNetlist: mockSetLastNetlist,
      importedNetlist: null,
    }),
  },
  useLibraryStore: { getState: () => ({ activeSimulator: "all" }) },
  useUiStore: {
    getState: () => ({ focusBottomTab: mockOpenDiagnostics, setShowNetNames: vi.fn() }),
  },
}));

const completed = {
  ok: true as const,
  resultPath: "/w/.gsim/runs/run-1/result.gsim_sim_result",
  samplesPath: "/w/.gsim/runs/run-1/run.gsim_samples",
  samplesBytes: 743648,
  rows: 20000,
  signals: ["V(out)", "I(l1)"],
  worstSeverity: null,
  events: [],
  eventsTotal: 0,
};

describe("Simulate flow", () => {
  beforeEach(() => {
    mockRequestRun.mockReset().mockResolvedValue(completed);
    mockCancelRun.mockReset();
    mockOpenDiagnostics.mockReset();
    mockSetProblems.mockReset();
    mockSetActiveEditorTab.mockReset();
    mockAppendOutput.mockReset();
    mockSetRunStartedAt.mockReset();
    isModelValid = true;
  });

  it("an invalid model opens diagnostics and never reaches the host", async () => {
    isModelValid = false;
    await act(async () => {
      await triggerRun();
    });
    expect(mockOpenDiagnostics).toHaveBeenCalled();
    expect(mockRequestRun).not.toHaveBeenCalled();
  });

  it("sends the compiled netlist to the host exactly once", async () => {
    await act(async () => {
      await triggerRun();
    });
    expect(mockRequestRun).toHaveBeenCalledTimes(1);
    const request = mockRequestRun.mock.calls[0][0];
    // The netlist travels one way, already compiled, as a string (#175). The
    // host is never handed a document to compile.
    expect(request).toMatchObject({ mode: "transient", netlist: "* mocked\nr1 n1 0 1\n" });
    expect(request).not.toHaveProperty("model");
    expect(typeof request.tEnd).toBe("number");
    expect(typeof request.tStep).toBe("number");
  });

  it("sends the compile's own map, so the result can be traced to the sheet (#70)", async () => {
    // The map describes the deck that is about to be run, so it must come from the compile that
    // produced that deck. A second call would describe whatever the sheet is by then.
    const provenance = { elements: [{ element: "R1", blocks: ["a"], role: "element" }], nets: [] };
    mockCompileSchematic.mockReturnValueOnce({
      netlist: "* mocked\nr1 n1 0 1\n",
      notes: [],
      provenance,
    });
    await act(async () => {
      await triggerRun();
    });
    expect(mockRequestRun.mock.calls[0][0].provenance).toEqual(provenance);
  });

  it("sends no map when the compiler returned none", async () => {
    // Not an empty one: "resolved to nothing" and "nobody asked" are different answers, and the
    // second is what an imported deck and an older engine both give.
    await act(async () => {
      await triggerRun();
    });
    expect(mockRequestRun.mock.calls[0][0]).not.toHaveProperty("provenance");
  });

  it("says where the result landed, in words the user can act on", async () => {
    await act(async () => {
      await triggerRun();
    });
    const written = mockAppendOutput.mock.calls.map(([text]) => String(text));
    expect(written.some((text) => text.includes(completed.resultPath))).toBe(true);
    expect(written.some((text) => text.includes("20000 samples"))).toBe(true);
  });

  it("marks when the run started, and clears it when the reply lands", async () => {
    // What drives the toolbar's elapsed time, and the only honest progress
    // number this process has: the solver reports no fraction, so a meter
    // stuck at 0% was removed in favour of this (#189).
    await act(async () => {
      await triggerRun();
    });

    const marks = mockSetRunStartedAt.mock.calls.map(([at]) => at);
    expect(marks).toHaveLength(2);
    expect(typeof marks[0]).toBe("number");
    expect(marks[0]).toBeGreaterThan(0);
    expect(marks[1]).toBeNull();
  });

  it("clears the busy state whatever the outcome, so the button comes back", async () => {
    // `runStartedAt` is the busy marker, and the only one: `simProgress` went
    // with the kernel that was the only thing ever to report a fraction (#162).
    await act(async () => {
      await triggerRun();
    });
    expect(mockSetRunStartedAt).toHaveBeenLastCalledWith(null);

    mockRequestRun.mockResolvedValue({
      ok: false,
      kind: "failed",
      summary: "The solver exited with status 1. See the Output panel.",
    });
    await act(async () => {
      await triggerRun();
    });
    expect(mockSetRunStartedAt).toHaveBeenLastCalledWith(null);
  });

  it("a run that found an error says so, even though it exited cleanly", async () => {
    // The exit status cannot be what decides this: a run can exit 0 having
    // found a rating exceeded. `worstSeverity` over the event log is what
    // does.
    mockRequestRun.mockResolvedValue({
      ...completed,
      worstSeverity: "error",
      eventsTotal: 3,
      events: [
        {
          rule: "i_max",
          target: "D1",
          severity: "error",
          time: 1.5e-6,
          value: 12.3,
          limit: 10,
          unit: "A",
          detail: "",
        },
      ],
    });
    await act(async () => {
      await triggerRun();
    });
    expect(mockSetProblems).toHaveBeenCalledWith(
      expect.arrayContaining([expect.objectContaining({ id: "run-event:0", severity: "error" })]),
    );
    expect(mockOpenDiagnostics).toHaveBeenCalledWith("core.problems");
  });

  it("a run whose only finding is an engine warning does not say it found nothing (#390)", async () => {
    // No rule event, so `eventsTotal` is 0; the severity is the engine's own L4 record's, a
    // `sample-period-below-step` warning, say. The toast used to read as a clean run.
    mockRequestRun.mockResolvedValue({ ...completed, worstSeverity: "warning", eventsTotal: 0 });
    await act(async () => {
      await triggerRun();
    });
    const said = useToastStore.getState().toasts.map((toast) => toast.message);
    expect(said.at(-1)).toMatch(
      /^Simulation finished: .* — the engine reported a warning, see Problems$/,
    );
  });

  it("lists the engine's warning in the webview's Problems tab, as VS Code's panel does (#404)", async () => {
    // The toast says "see Problems". Until #404 this tab did not have the record: only the host
    // read it, into VS Code's panel, so the two Problems views counted different things.
    mockRequestRun.mockResolvedValue({
      ...completed,
      worstSeverity: "warning",
      eventsTotal: 0,
      diagnostics: [
        {
          record: "diagnostic",
          stage: "solve",
          code: "table-input-out-of-range",
          severity: "warning",
          where: { element: "lut", blocks: ["lut"] },
          message: "block 'lut' was read at x = 4",
        },
      ],
    });
    await act(async () => {
      await triggerRun();
    });
    const listed = mockSetProblems.mock.calls.flatMap(([problems]) => problems);
    expect(listed).toContainEqual({
      id: "run-record:0",
      severity: "warning",
      message: expect.stringMatching(
        /^table-input-out-of-range: block 'lut' was read at x = 4\n\nAffects block lut, element lut\.$/,
      ),
      // #555: the record is about one drawn block, so a click on it selects that block.
      blockId: "lut",
    });
  });

  it("a run that found nothing clears the last run's findings", async () => {
    await act(async () => {
      await triggerRun();
    });
    // `publishRunEvents([])` with nothing before and nothing now is a no-op by
    // design, so what is asserted is that no stale `run-event:` entry is left.
    for (const [problems] of mockSetProblems.mock.calls) {
      expect(problems.some((p: { id: string }) => p.id.startsWith("run-event:"))).toBe(false);
    }
  });

  it("Ctrl+Shift+T asks the host to stop the solver, not the socket to close", async () => {
    await act(async () => {
      void triggerRun();
      triggerCancel();
    });
    expect(mockCancelRun).toHaveBeenCalled();
  });
});
