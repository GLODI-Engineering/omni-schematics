/**
 * Past its last sample, a capture is not drawn, read or measured as if the data continued
 * (#108).
 *
 * The engine reports where each file source's capture ends; these hold the viewer to that
 * boundary at each place a trace is turned into something a person reads: the chart, the
 * cursor readout and the measurements.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { buildAlignedData } from "./axes-config";
import { initDecimator } from "./decimator";
import { coveredSamples, isCovered, maskOutsideCoverage } from "./measured";
import { measure } from "./measurements-client";
import { readingFor } from "./point-reading";
import type { WaveformSignal } from "./types";

/** 0, 1, 2 ... 9 ms, a value equal to the index: easy to tell which samples survived. */
function signal(name: string, covered?: [number, number]): WaveformSignal {
  const time = Float64Array.from({ length: 10 }, (_, i) => i * 1e-3);
  const values = Float64Array.from({ length: 10 }, (_, i) => i);
  return {
    simId: "run",
    name,
    analysis: "transient",
    quantity: "signal",
    unit: "",
    domain: "time",
    time,
    values,
    ...(covered ? { measured: true, covered } : {}),
  };
}

beforeAll(async () => {
  await initDecimator();
});

describe("isCovered", () => {
  it("is true everywhere when no boundary is known", () => {
    expect(isCovered(undefined, 1e9)).toBe(true);
  });

  it("includes both ends of the span", () => {
    expect(isCovered([1, 2], 1)).toBe(true);
    expect(isCovered([1, 2], 2)).toBe(true);
    expect(isCovered([1, 2], 2.0001)).toBe(false);
    expect(isCovered([1, 2], 0.9999)).toBe(false);
  });
});

describe("maskOutsideCoverage", () => {
  const { time, values } = signal("scope");

  it("hands back the same array when every sample is covered", () => {
    expect(maskOutsideCoverage(time, values, undefined)).toBe(values);
    expect(maskOutsideCoverage(time, values, [0, 1])).toBe(values);
  });

  it("puts a gap -- null, not NaN -- before the capture starts and after it ends", () => {
    const masked = maskOutsideCoverage(time, values, [2e-3, 5e-3]);
    expect(Array.from(masked)).toEqual([null, null, 2, 3, 4, 5, null, null, null, null]);
  });
});

describe("the chart", () => {
  it("stops the measured trace where the capture ends and keeps the simulated one going", () => {
    const cache = new Map([
      ["run::scope", signal("scope", [0, 4e-3])],
      ["run::k", signal("k")],
    ]);
    const data = buildAlignedData(
      [
        { simId: "run", signalName: "scope" },
        { simId: "run", signalName: "k" },
      ],
      cache,
      undefined,
      2000,
    );
    expect(Array.from(data[1] as ArrayLike<number | null>)).toEqual([
      0,
      1,
      2,
      3,
      4,
      null,
      null,
      null,
      null,
      null,
    ]);
    expect(Array.from(data[2] as ArrayLike<number>)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });
});

describe("the cursor readout", () => {
  it("reads a capture inside its span", () => {
    expect(readingFor(signal("scope", [0, 4e-3]), 3e-3)?.y).toBe(3);
  });

  it("has no reading past the end of the capture", () => {
    expect(readingFor(signal("scope", [0, 4e-3]), 7e-3)).toBeNull();
  });

  it("still reads a simulated trace there", () => {
    expect(readingFor(signal("k"), 7e-3)?.y).toBe(7);
  });
});

describe("the measurements", () => {
  it("are taken over the span the capture covers", () => {
    const covered = coveredSamples(signal("scope", [2e-3, 4e-3]));
    expect(Array.from(covered.values)).toEqual([2, 3, 4]);
    expect(Array.from(covered.time)).toEqual([2e-3, 3e-3, 4e-3]);
  });

  it("see only what was recorded, not the value held after it", async () => {
    const table = await measure({
      signals: [signal("scope", [0, 4e-3]), signal("k")],
      measurements: ["mean", "max"],
    });
    expect(table["run::scope"]?.max?.value).toBe(4);
    expect(table["run::k"]?.max?.value).toBe(9);
  });
});
