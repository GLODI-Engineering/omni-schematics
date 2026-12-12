/**
 * #530: a container-backed run's cache holds the window last read, so a fit read from the cache
 * fitted the view to itself. The run's own extent wins.
 */
import { afterEach, describe, expect, it } from "vitest";
import { clearRunExtents, dataExtents, setRunExtent } from "./axes-config";
import type { WaveformSignal } from "./types";

const windowed = (from: number, to: number) =>
  ({ time: [from, (from + to) / 2, to], values: [0, 1, 0] }) as unknown as WaveformSignal;

describe("fitting time (#530)", () => {
  afterEach(() => clearRunExtents());

  it("uses the run's whole extent, not the window in the cache", () => {
    const cache = new Map([["run-1::I(l1)", windowed(0, 5e-5)]]);
    const refs = [{ simId: "run-1", signalName: "I(l1)" }];
    expect(dataExtents(refs, cache)).toEqual([0, 5e-5]);
    setRunExtent("run-1", [0, 1e-3]);
    expect(dataExtents(refs, cache)).toEqual([0, 1e-3]);
  });

  it("still reads the cache for a run held whole, and ignores a signal not loaded", () => {
    setRunExtent("run-1", [0, 1e-3]);
    const cache = new Map([["run-2::V(a)", windowed(0, 2e-3)]]);
    expect(
      dataExtents(
        [
          { simId: "run-1", signalName: "I(l1)" },
          { simId: "run-2", signalName: "V(a)" },
        ],
        cache,
      ),
    ).toEqual([0, 2e-3]);
  });
});
