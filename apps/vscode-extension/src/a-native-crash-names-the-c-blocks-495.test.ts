/**
 * #495: a solver killed by a crash signal no longer points at an Output panel that holds
 * nothing about it.
 *
 * A process that dies of `SIGSEGV` writes nothing, so "See the Output panel" sent the user to a
 * channel holding only the build lines. In a run that loaded C blocks the crash most likely came
 * from one of them, and the message now says so, names them and says how to find the line.
 */
import { spawn } from "node:child_process";

import { describe, expect, it } from "vitest";

import { describeOutcome, runTransient } from "./solver-run";

describe("a solver killed by a signal (#495)", () => {
  it("a crash signal in a run with one C block names it and says how to find the line", () => {
    const message = describeOutcome({ kind: "failed", code: null, signal: "SIGSEGV" }, ["ctrl"]);
    expect(message).toContain("SIGSEGV");
    expect(message).toContain("native code");
    expect(message).toContain("the C block 'ctrl'");
    expect(message).toContain("-g -fsanitize=address");
    expect(message).not.toContain("Output panel");
  });

  it("names every C block when there are several, for SIGBUS and SIGFPE too", () => {
    for (const signal of ["SIGBUS", "SIGFPE"] as const) {
      const message = describeOutcome({ kind: "failed", code: null, signal }, ["pwm", "pll"]);
      expect(message).toContain(signal);
      expect(message).toContain("one of the C blocks 'pwm', 'pll'");
    }
  });

  it("without C blocks, or for another signal, says what killed it and no more", () => {
    for (const [signal, blocks] of [
      ["SIGSEGV", []],
      ["SIGKILL", ["ctrl"]],
    ] as const) {
      const message = describeOutcome({ kind: "failed", code: null, signal }, blocks);
      expect(message).toContain(`killed by ${signal}`);
      expect(message).not.toContain("native code");
      expect(message).not.toContain("Output panel");
    }
  });

  it("a real process that dies of SIGSEGV is reported with that signal", async () => {
    const outcome = await runTransient({
      binary: process.execPath,
      request: {
        netlistPath: "x.cir",
        samplesPath: "x.gsim_samples",
        eventsPath: "x.jsonl",
      } as never,
      onLine: () => {},
      spawn: () =>
        spawn(process.execPath, ["-e", 'process.kill(process.pid, "SIGSEGV")'], {
          stdio: ["ignore", "pipe", "pipe"],
        }),
    });
    expect(outcome).toMatchObject({ kind: "failed", signal: "SIGSEGV" });
    expect(describeOutcome(outcome, ["ctrl"])).toContain("the C block 'ctrl'");
  });
});
