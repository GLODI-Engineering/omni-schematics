/**
 * #525: a run tells its life in the Omni Schematics channel, one line per stage: start, solver,
 * compile, progress, finish, each measurement, or the failure. These are the lines' words.
 */
import { describe, expect, it } from "vitest";

import {
  compileLines,
  failLine,
  finishLine,
  formatSeconds,
  formatWallTime,
  measurementLine,
  percentOf,
  progressLine,
  readRevealOutput,
  solverLine,
  startLine,
} from "./run-narration";

describe("a run's lines (#525)", () => {
  it("writes times the way the sheet does", () => {
    expect(formatSeconds(0.005)).toBe("5 ms");
    expect(formatSeconds(1e-7)).toBe("100 ns");
    expect(formatSeconds(2.5)).toBe("2.5 s");
    expect(formatSeconds(0.0049999999)).toBe("5 ms");
    expect(formatSeconds(0)).toBe("0 s");
    expect(formatWallTime(850)).toBe("850 ms");
    expect(formatWallTime(3210)).toBe("3.21 s");
    expect(formatWallTime(125_000)).toBe("2 min 05 s");
  });

  it("says 100 % only at the end, the engine's rounding included", () => {
    expect(percentOf(0.0021, 0.005)).toBe(42);
    expect(percentOf(0.004999, 0.005)).toBe(99);
    expect(percentOf(0.49999999999354044, 0.5)).toBe(100);
    expect(percentOf(1, 0)).toBe(0);
  });

  it("names the sheet, the analysis and the window at the start, and the solver after", () => {
    expect(startLine({ sheet: "buck.gsim_sch", analysis: "TRAN", tEnd: 0.005, tStep: 1e-7 })).toBe(
      "start: buck.gsim_sch, TRAN, t_end 5 ms, dt 100 ns",
    );
    expect(startLine({ analysis: "OP" })).toBe("start: an unsaved sheet, OP");
    expect(solverLine("/bin/gs", "general-simulator 0.18.0")).toBe(
      "solver: /bin/gs (general-simulator 0.18.0)",
    );
    expect(solverLine("/bin/gs", undefined)).toBe("solver: /bin/gs");
  });

  it("counts the compile's notes and makes a deprecated one a warning", () => {
    expect(compileLines([])).toEqual([{ severity: "info", text: "compile: done, no notes" }]);
    const lines = compileLines([
      "added a DC reference for node n1",
      "block 'sw': its gate is driven by converter.sig2phys 'g', which is deprecated",
    ]);
    expect(lines.map((line) => line.severity)).toEqual(["info", "info", "warning"]);
    expect(lines[0]?.text).toBe("compile: done, 2 notes");
  });

  it("tells progress, finish, measurements and failure", () => {
    expect(progressLine(0.0021, 0.005)).toBe("progress: 42 %, 2.1 ms of 5 ms");
    expect(finishLine({ wallMs: 1500, rows: 50000, signals: 9, resultPath: "/r/x" })).toBe(
      "finish: 1.5 s, 50000 samples of 9 signals, result in /r/x",
    );
    expect(
      measurementLine({ name: "vout_avg", value: 18.857379082, unit: "V", window: "4 ms to 5 ms" }),
    ).toBe("measurement: vout_avg = 18.8574 V, 4 ms to 5 ms");
    expect(measurementLine({ name: "m", value: null, unit: "", window: "whole run" })).toBe(
      "measurement: m = not taken (nan), whole run",
    );
    expect(failLine("Cannot find the general-simulator binary", 20)).toBe(
      "failed after 20 ms: Cannot find the general-simulator binary",
    );
  });

  it("reads the reveal setting, defaulting to always", () => {
    expect(readRevealOutput(undefined)).toBe("always");
    expect(readRevealOutput("onError")).toBe("onError");
    expect(readRevealOutput("never")).toBe("never");
    expect(readRevealOutput("sometimes")).toBe("always");
  });
});
