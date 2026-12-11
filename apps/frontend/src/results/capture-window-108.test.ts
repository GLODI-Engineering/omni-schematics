/**
 * The engine says where each capture ends, and the viewer reads it (#108).
 *
 * `__fixtures__/file-source-window.gsim_samples` is the output of `general-simulator 0.18.0
 * file-source-window.cir --mode transient --tfinal 3e-3 --dt 1e-4 --format samples`, run in that
 * directory. Its capture holds 0 to 1 ms and is shifted by 0.5 ms, so the footer reports
 * `sources: [{ block: "scope", covered: [0.0005, 0.0015] }]` for a 3 ms run: the file source
 * held its last value for the second half of the run, and that half was not measured.
 *
 * `rc-divider.gsim_samples` is `general-simulator 0.7.0`'s, written before the key existed, and
 * is what an older engine's result looks like.
 */

import { closeSync, openSync, readSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import type { RunProvenance, SamplesRange, SamplesReadResult } from "@gensim/webview-protocol";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const FIXTURES = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "vscode-extension",
  "src",
  "__fixtures__",
);
const CAPTURE = join(FIXTURES, "file-source-window.gsim_samples");
const OLDER = join(FIXTURES, "rc-divider.gsim_samples");

function readRanges(path: string, ranges: SamplesRange[]): SamplesReadResult {
  const handle = openSync(path, "r");
  try {
    return {
      ok: true,
      size: statSync(path).size,
      chunks: ranges.map(({ offset, length }) => {
        const buffer = Buffer.alloc(length);
        readSync(handle, buffer, 0, length, offset);
        return { offset, base64: buffer.toString("base64") };
      }),
    };
  } finally {
    closeSync(handle);
  }
}

vi.mock("./samples-host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./samples-host")>()),
  requestSamples: (target: { path: string }, ranges: SamplesRange[]) =>
    Promise.resolve(readRanges(target.path, ranges)),
}));

const { closeContainers, plotContainer, requestContainerWindow } = await import("./container-plot");
const { captureWindowsOf } = await import("./samples-source");
const { initDecimator } = await import("../waveform/decimator");
const { useWaveformStore } = await import("../store/waveform");

beforeAll(async () => {
  await initDecimator();
});

afterEach(() => {
  closeContainers();
});

const cached = (name: string) => useWaveformStore.getState().signalCache.get(`run-108::${name}`);

describe("the footer's sources", () => {
  it("are read as the engine writes them", () => {
    expect(captureWindowsOf('{"sources":[{"block":"scope","covered":[0.0005,0.0015]}]}')).toEqual([
      { block: "scope", covered: [0.0005, 0.0015] },
    ]);
  });

  it("are empty for a footer written before the key existed, or with no file source", () => {
    expect(captureWindowsOf('{"rows":3}')).toEqual([]);
    expect(captureWindowsOf('{"sources":[]}')).toEqual([]);
  });

  it("skip an entry that does not say a name and a span", () => {
    const footer = JSON.stringify({
      sources: [
        { block: "a", covered: [0] },
        { block: "", covered: [0, 1] },
        { covered: [0, 1] },
        { block: "b", covered: [2, 1] },
        { block: "c", covered: ["0", 1] },
        { block: "d", covered: [0, 1] },
      ],
    });
    expect(captureWindowsOf(footer)).toEqual([{ block: "d", covered: [0, 1] }]);
  });
});

describe("a run whose capture ends before the run does", () => {
  it("marks the capture's own trace measured and gives it the span it covers", async () => {
    await plotContainer({ simId: "run-108", target: { path: CAPTURE }, maxPoints: 64 });
    expect(cached("scope")).toMatchObject({ measured: true, covered: [0.0005, 0.0015] });
  });

  it("leaves the trace computed from it alone: the simulation ran to the end", async () => {
    await plotContainer({ simId: "run-108", target: { path: CAPTURE }, maxPoints: 64 });
    expect(cached("k")?.measured).toBeUndefined();
    expect(cached("k")?.covered).toBeUndefined();
  });

  it("keeps the span after a second window", async () => {
    await plotContainer({ simId: "run-108", target: { path: CAPTURE }, maxPoints: 64 });
    await requestContainerWindow([{ simId: "run-108", signalName: "scope" }], [0, 1e-3], 16);
    expect(cached("scope")).toMatchObject({ measured: true, covered: [0.0005, 0.0015] });
  });

  it("finds the capture through the compile's map when the block is named differently", async () => {
    // The footer names the netlist element; the map leads from it to the drawn block, and the
    // signal carries that block. A name match alone could not make this connection.
    const provenance: RunProvenance = {
      elements: [
        { element: "scope", blocks: ["bench capture"], role: "block" },
        { element: "k", blocks: ["k"], role: "block" },
      ],
    };
    await plotContainer({ simId: "run-108", target: { path: CAPTURE }, maxPoints: 64, provenance });
    expect(cached("scope")).toMatchObject({
      blockId: "bench capture",
      measured: true,
      covered: [0.0005, 0.0015],
    });
  });

  it("holds samples past the span that the chart must not draw as data", async () => {
    // The premise, checked on the real output: past 1.5 ms the source held its last value, 2.
    await plotContainer({ simId: "run-108", target: { path: CAPTURE }, maxPoints: 64 });
    const scope = cached("scope");
    const last = (scope?.values.length ?? 0) - 1;
    expect(scope?.time[last]).toBeCloseTo(3e-3);
    expect(scope?.values[last]).toBe(2);
  });
});

describe("a result from an engine that did not report spans", () => {
  it("draws every trace as before", async () => {
    await plotContainer({ simId: "run-108", target: { path: OLDER }, maxPoints: 64 });
    for (const name of ["V(n_in)", "V(n_out)", "I(v1)"]) {
      expect(cached(name)?.covered).toBeUndefined();
    }
  });
});
