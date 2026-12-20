/**
 * An imported deck runs the window its own `.tran` card declares (#394).
 *
 * `general-simulator` reads no analysis card, so the window is whatever the editor passes. It
 * used to pass the sim-settings store's, which nothing in the UI writes: every imported deck ran
 * 10 ms at 10 µs, and a 100 kHz converter written `.tran 0.2u 2m` was sampled once per period.
 */

import { act } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { triggerRun } from "./run";

const mockRequestRun = vi.hoisted(() => vi.fn());
vi.mock("./run-host", () => ({
  requestRun: mockRequestRun,
  cancelRun: vi.fn(),
  runInFlight: () => null,
}));

vi.mock("../engine/engine", () => ({
  initEngine: vi.fn().mockResolvedValue({}),
  compileSchematic: vi.fn(() => {
    throw new Error("an imported deck is not compiled");
  }),
  resetEngineForTests: () => {},
  engineVersion: () => "0.0.0-test",
}));

const deck = vi.hoisted(() => ({ text: "" }));
const setProblems = vi.hoisted(() => vi.fn());
const setRunStartedAt = vi.hoisted(() => vi.fn());

vi.mock("../store", () => ({
  useGraphStore: {
    getState: () => ({ document: { model: { name: "sheet", blocks: [], wires: [] } } }),
  },
  useIpcStore: {
    getState: () => ({
      status: "idle",
      problems: [],
      setProblems,
      setActiveEditorTab: vi.fn(),
      appendOutput: vi.fn(),
      setRunStartedAt,
      setRunMeasurements: vi.fn(),
      setRunEvents: vi.fn(),
      setLastNetlist: vi.fn(),
      importedNetlist: deck.text,
    }),
  },
  useLibraryStore: { getState: () => ({ activeSimulator: "all" }) },
  useUiStore: { getState: () => ({ focusBottomTab: vi.fn(), setShowNetNames: vi.fn() }) },
}));

async function run(text: string): Promise<void> {
  deck.text = text;
  await act(async () => {
    await triggerRun();
  });
}

describe("an imported deck's window (#394)", () => {
  beforeEach(() => {
    setProblems.mockClear();
    setRunStartedAt.mockClear();
    mockRequestRun.mockReset().mockResolvedValue({
      ok: true as const,
      resultPath: "/w/r/result.gsim_sim_result",
      samplesPath: "/w/r/run.gsim_samples",
      samplesBytes: 1,
      rows: 1,
      signals: ["V(out)"],
      worstSeverity: null,
      events: [],
      eventsTotal: 0,
    });
  });

  it("is the deck's .tran tstop and tstep, not the settings store's 10 ms at 10 µs", async () => {
    await run("V1 in 0 5\nR1 in out 1k\nC1 out 0 1u\n.tran 0.2u 2m\n.end\n");
    expect(mockRequestRun).toHaveBeenCalledTimes(1);
    expect(mockRequestRun.mock.calls[0][0]).toMatchObject({
      mode: "transient",
      analysis: "TRAN",
      tEnd: 2e-3,
      tStep: 2e-7,
    });
  });

  it("is an operating point, with no window, for a deck whose card is .op", async () => {
    await run("V1 in 0 5\nR1 in 0 1k\n.op\n.end\n");
    const request = mockRequestRun.mock.calls[0][0];
    expect(request).toMatchObject({ mode: "dc", analysis: "OP" });
    expect(request).not.toHaveProperty("tEnd");
  });

  it("is the window the toolbar is told is running, not the settings store's (#397)", async () => {
    await run("V1 in 0 5\nR1 in out 1k\nC1 out 0 1u\n.tran 0.2u 2m\n.end\n");
    expect(setRunStartedAt).toHaveBeenCalledWith(expect.any(Number), {
      mode: "transient",
      tEnd: 2e-3,
    });
    expect(setRunStartedAt).toHaveBeenLastCalledWith(null);
  });

  it("is an operating point to the toolbar for a deck whose card is .op (#397)", async () => {
    await run("V1 in 0 5\nR1 in 0 1k\n.op\n.end\n");
    expect(setRunStartedAt).toHaveBeenCalledWith(expect.any(Number), { mode: "dc" });
  });

  it("is refused, and nothing is run, when the deck declares no analysis", async () => {
    await run("V1 in 0 5\nR1 in 0 1k\n.end\n");
    expect(mockRequestRun).not.toHaveBeenCalled();
    expect(setProblems).toHaveBeenCalledWith([
      expect.objectContaining({ message: expect.stringMatching(/no analysis card/) }),
    ]);
  });

  it("is refused when the deck declares more than one analysis", async () => {
    await run("V1 in 0 5\nR1 in 0 1k\n.tran 1u 1m\n.tran 1n 1u\n.end\n");
    expect(mockRequestRun).not.toHaveBeenCalled();
  });
});
