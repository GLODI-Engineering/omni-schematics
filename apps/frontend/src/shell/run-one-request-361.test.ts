/**
 * A run of a named analysis asks the host for exactly what a run of the default one does (#361).
 *
 * There used to be two ways to start a run. `triggerRun()` ran the sheet's default analysis and
 * sent the code blocks and the build plan from the compile. `triggerRunAnalysis(id)` ran a
 * named one, computed the same plan, and dropped it: the host built nothing, the solver loaded
 * whatever library was on disk, and the staleness refusal (#235) never ran because the code
 * blocks were not sent either. Nothing in the UI called the second one, so the bug was latent,
 * but it was the only path that honoured an analysis id.
 *
 * There is one path now. These tests hold it to both halves at once: the analysis named is the
 * one run, and the request carries the sheet's code blocks and build plan.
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

const CODE_BUILD = {
  steps: [
    {
      id: "ctl",
      kind: "cscript",
      lang: "c",
      sources: ["ctl.c"],
      includes: [],
      defines: ["F_SW=100000"],
      omitted_defines: [],
      flags: [],
      libs: [],
      needs: [],
      artifact: "ctl.so",
      blocks: ["ctl"],
    },
  ],
};

vi.mock("../engine/engine", () => ({
  initEngine: vi.fn().mockResolvedValue({}),
  compileSchematic: vi.fn(() => ({
    netlist: "* mocked\nr1 n1 0 1\n",
    notes: [],
    codeBuild: CODE_BUILD,
    provenance: null,
  })),
  resetEngineForTests: () => {},
  engineVersion: () => "0.0.0-test",
}));

vi.mock("../store", () => ({
  useGraphStore: {
    getState: () => ({
      document: {
        model: {
          name: "sheet",
          blocks: [
            {
              id: "ctl",
              type: "extensibility.cscript",
              params: { lib: "ctl.so" },
              source: "ctl.c",
            },
          ],
          wires: [],
          simulation: {
            default_analysis: "long",
            analyses: [
              { id: "long", type: "TRAN", t_start: 0, t_end: 0.02, t_step: 1e-7 },
              { id: "short", type: "TRAN", t_start: 0, t_end: 0.001, t_step: 1e-8 },
            ],
          },
        },
      },
    }),
  },
  useIpcStore: {
    getState: () => ({
      status: "idle",
      problems: [],
      setProblems: vi.fn(),
      setActiveEditorTab: vi.fn(),
      appendOutput: vi.fn(),
      setRunStartedAt: vi.fn(),
      setRunMeasurements: vi.fn(),
      setRunEvents: vi.fn(),
      setLastNetlist: vi.fn(),
      importedNetlist: null,
    }),
  },
  useLibraryStore: { getState: () => ({ activeSimulator: "all" }) },
  useUiStore: { getState: () => ({ focusBottomTab: vi.fn(), setShowNetNames: vi.fn() }) },
}));

async function requestFor(analysisId?: string): Promise<Record<string, unknown>> {
  mockRequestRun.mockClear();
  await act(async () => {
    await triggerRun(analysisId);
  });
  expect(mockRequestRun).toHaveBeenCalledTimes(1);
  return mockRequestRun.mock.calls[0][0];
}

describe("one run path (#361)", () => {
  beforeEach(() => {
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

  it("a named analysis runs that analysis and sends the sheet's build plan and code blocks", async () => {
    const request = await requestFor("short");
    expect(request).toMatchObject({ mode: "transient", tEnd: 0.001, tStep: 1e-8 });
    expect(request.codeBuild).toEqual(CODE_BUILD);
    expect(request.codeBlocks).toEqual([
      expect.objectContaining({ blockId: "ctl", language: "c", artifact: "ctl.so" }),
    ]);
  });

  it("differs from the default run in the window and in nothing else", async () => {
    const named = await requestFor("short");
    const byDefault = await requestFor();
    expect(byDefault).toMatchObject({ tEnd: 0.02, tStep: 1e-7 });
    const { tEnd: _a, tStep: _b, ...namedRest } = named;
    const { tEnd: _c, tStep: _d, ...defaultRest } = byDefault;
    expect(namedRest).toEqual(defaultRest);
  });
});
