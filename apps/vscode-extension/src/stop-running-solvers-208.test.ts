/** #208: closing the window stops every solver still running, with SIGTERM. */
import { spawn } from "node:child_process";
import { once } from "node:events";

import { describe, expect, it } from "vitest";

import { type StoppableChild, stopRunningSolvers } from "./stop-running-solvers";

function fakeChild(state: { exitCode?: number | null; throws?: boolean } = {}) {
  const signals: (NodeJS.Signals | undefined)[] = [];
  const child: StoppableChild = {
    exitCode: state.exitCode ?? null,
    signalCode: null,
    kill: (signal) => {
      if (state.throws) throw new Error("ESRCH");
      signals.push(signal);
      return true;
    },
  };
  return { child, signals };
}

describe("stopRunningSolvers (#208)", () => {
  it("sends SIGTERM to every child still running and empties the map", () => {
    const a = fakeChild();
    const b = fakeChild();
    const children = new Map([
      ["run-a", a.child],
      ["run-b", b.child],
    ]);
    expect(stopRunningSolvers(children)).toBe(2);
    expect(a.signals).toEqual(["SIGTERM"]);
    expect(b.signals).toEqual(["SIGTERM"]);
    expect(children.size).toBe(0);
  });

  it("skips a child that has already exited, and one that cannot be signalled", () => {
    const done = fakeChild({ exitCode: 0 });
    const gone = fakeChild({ throws: true });
    const live = fakeChild();
    const children = new Map([
      ["done", done.child],
      ["gone", gone.child],
      ["live", live.child],
    ]);
    expect(stopRunningSolvers(children)).toBe(1);
    expect(done.signals).toEqual([]);
    expect(live.signals).toEqual(["SIGTERM"]);
  });

  it("a real long-running child is ended by SIGTERM", async () => {
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      stdio: "ignore",
    });
    await once(child, "spawn");
    const exited = once(child, "exit");
    expect(stopRunningSolvers(new Map([["run", child]]))).toBe(1);
    const [code, signal] = await exited;
    expect(code).toBeNull();
    expect(signal).toBe("SIGTERM");
  });
});
