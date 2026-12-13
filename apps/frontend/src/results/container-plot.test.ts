/**
 * A plotted run resolves to the schematic (#70).
 *
 * `signal-origins.test.ts` holds the lookup against the engine's own map. This holds the *wire*:
 * that the map a run carries back reaches `SignalDetail`, the waveform store's cached signals
 * and the lookup the probe-assign modal performs — all of which had the fields for an answer and
 * no answer in them.
 *
 * The container is the committed fixture, `general-simulator 0.7.0`'s own output, read through
 * the production reader. Only the transport is substituted: `requestSamples` is backed by
 * `fs.read` instead of the `gsim/readSamples` round trip, exactly as `samples-source.test.ts`
 * does it, so the prologue, the plan and the slice are the real ones.
 *
 * The map itself is hand-written here because the fixture is a hand-written deck
 * (`rc-divider.cir`) and so has no compile behind it. It is shaped as `gsim-core` writes one,
 * and one entry is deliberately a name that is *not* its block id — element `c1` for a block the
 * user called `cap` — so that an assertion naming `cap` can only have come from reading the map.
 * No substring search over `V(n_out)`, `V(n_in)` or `I(v1)` could ever produce it.
 */

import { closeSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import type { RunProvenance, SamplesRange, SamplesReadResult } from "@gensim/webview-protocol";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const FIXTURE = join(
  REPO_ROOT,
  "apps",
  "vscode-extension",
  "src",
  "__fixtures__",
  "rc-divider.gsim_samples",
);

/** The host's half of `gsim/readSamples`, done here with `fs`. */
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

// Only `requestSamples` is replaced: the planner, the reader and the decimator stay real, and
// `rangesFromSpans` in particular is what turns a plan into the ranges this fetcher is handed.
vi.mock("./samples-host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./samples-host")>()),
  requestSamples: (target: { path: string }, ranges: SamplesRange[]) =>
    Promise.resolve(readRanges(target.path, ranges)),
}));

/**
 * The map for the fixture's three signals, as a compile of the same circuit would have written
 * it. `v1` and `r1` happen to be spelled like their blocks; `c1` is the capacitor the user
 * called `cap`.
 */
const PROVENANCE: RunProvenance = {
  elements: [
    { element: "c1", blocks: ["cap"], role: "element" },
    { element: "r1", blocks: ["r1"], role: "element" },
    { element: "v1", blocks: ["v1"], role: "element" },
  ],
  nets: [
    {
      net: "n_in",
      ports: [
        { blocks: ["v1"], port: "p1" },
        { blocks: ["r1"], port: "p1" },
      ],
    },
    // One port only, so this node has an unambiguous owner — the case a wired probe relies on.
    { net: "n_out", ports: [{ blocks: ["cap"], port: "p1" }] },
  ],
};

const { closeContainers, plotContainer } = await import("./container-plot");
const { initDecimator } = await import("../waveform/decimator");
const { useIpcStore } = await import("../store/ipc");
const { useWaveformStore } = await import("../store/waveform");
const { deriveSignalName } = await import("../waveform/ProbeAssignModal");

beforeAll(async () => {
  await initDecimator();
  // The reader asserts the fixture is where the test says it is before anything else fails
  // obscurely inside the container parser.
  expect(readFileSync(FIXTURE).byteLength).toBeGreaterThan(0);
});

afterEach(() => {
  closeContainers();
  useIpcStore.getState().setLastManifest(null);
});

async function plot(provenance?: RunProvenance) {
  return plotContainer({
    simId: "run-1",
    target: { path: FIXTURE },
    maxPoints: 64,
    ...(provenance === undefined ? {} : { provenance }),
  });
}

describe("plotting a result opened from the Explorer (#360)", () => {
  // Nothing compiled, so there is no map; the document's own `block`/`port` is the answer.
  const recorded = new Map([
    ["V(n_out)", { block: "cap", port: "p1" }],
    ["I(v1)", { block: "v1" }],
  ]);

  it("tells each signal's detail the block its record names, and claims none for the rest", async () => {
    await plotContainer({ simId: "run-1", target: { path: FIXTURE }, maxPoints: 64, recorded });
    const details = useIpcStore.getState().lastManifest?.details ?? [];
    const byName = new Map(details.map((detail) => [detail.name, detail]));

    expect(byName.get("V(n_out)")).toMatchObject({ block: "cap", port: "p1" });
    expect(byName.get("I(v1)")?.block).toBe("v1");
    expect(byName.get("I(v1)")?.port).toBeUndefined();
    expect(byName.get("V(n_in)")).not.toHaveProperty("block");
    expect(byName.get("V(n_in)")).not.toHaveProperty("origins");
  });

  it("keeps the block on the cached signal after a second window", async () => {
    const { requestContainerWindow } = await import("./container-plot");
    await plotContainer({ simId: "run-1", target: { path: FIXTURE }, maxPoints: 64, recorded });
    await requestContainerWindow([{ simId: "run-1", signalName: "V(n_out)" }], null, 16);
    const signal = useWaveformStore.getState().signalCache.get("run-1::V(n_out)");
    expect(signal?.blockId).toBe("cap");
    expect(signal?.portId).toBe("p1");
  });

  it("prefers the compile's map when a caller has both", async () => {
    await plotContainer({
      simId: "run-1",
      target: { path: FIXTURE },
      maxPoints: 64,
      provenance: PROVENANCE,
      recorded: new Map([["I(v1)", { block: "stale" }]]),
    });
    const details = useIpcStore.getState().lastManifest?.details ?? [];
    expect(details.find((detail) => detail.name === "I(v1)")?.block).toBe("v1");
  });
});

describe("plotting a run that carries the compiler's map", () => {
  it("tells each signal's detail which block and port it came from", async () => {
    const report = await plot(PROVENANCE);
    expect(report.signals).toEqual(["V(n_in)", "V(n_out)", "I(v1)"]);

    const details = useIpcStore.getState().lastManifest?.details ?? [];
    const byName = new Map(details.map((detail) => [detail.name, detail]));

    // A branch current: one element, one block, no port.
    expect(byName.get("I(v1)")?.block).toBe("v1");
    expect(byName.get("I(v1)")?.port).toBeUndefined();

    // A node one port sits on: the block the user drew, named `cap`, which appears nowhere in
    // the signal's own name.
    expect(byName.get("V(n_out)")?.block).toBe("cap");
    expect(byName.get("V(n_out)")?.port).toBe("p1");

    // A node two ports sit on: no single block, and both ports kept.
    expect(byName.get("V(n_in)")?.block).toBeUndefined();
    expect(byName.get("V(n_in)")?.origins).toEqual([
      { blocks: ["v1"], port: "p1" },
      { blocks: ["r1"], port: "p1" },
    ]);
  });

  it("puts the block on the cached signal the chart draws", async () => {
    await plot(PROVENANCE);
    const signal = useWaveformStore.getState().signalCache.get("run-1::I(v1)");
    expect(signal?.blockId).toBe("v1");
    expect(useWaveformStore.getState().signalCache.get("run-1::V(n_out)")?.blockId).toBe("cap");
  });

  it("keeps the block after a second window is fetched", async () => {
    // `cacheSignal` replaces the entry, so a zoom used to be able to drop what the first draw
    // knew. The index is kept per run for exactly this.
    const { requestContainerWindow } = await import("./container-plot");
    await plot(PROVENANCE);
    const extent = useWaveformStore.getState().signalCache.get("run-1::I(v1)");
    expect(extent).toBeDefined();
    await requestContainerWindow([{ simId: "run-1", signalName: "I(v1)" }], null, 16);
    expect(useWaveformStore.getState().signalCache.get("run-1::I(v1)")?.blockId).toBe("v1");
  });

  it("lets a probe on the node find its own trace", async () => {
    await plot(PROVENANCE);
    const manifest = useIpcStore.getState().lastManifest;
    expect(manifest).not.toBeNull();
    // What `ProbeAssignModal` asks: this block, this port — which signal is that? Through the
    // map it is a lookup. Through the old substring search over the names, `cap` matched
    // nothing at all and the modal offered no trace.
    expect(deriveSignalName("cap", "p1", manifest?.signals ?? [], manifest?.details)).toBe(
      "V(n_out)",
    );
    expect(deriveSignalName("v1", "p1", manifest?.signals ?? [], manifest?.details)).toBe(
      "V(n_in)",
    );
  });
});

describe("plotting a run that carries no map", () => {
  it("leaves block and port empty rather than filling in a placeholder", async () => {
    // An imported `.cir` has no document behind it, so it has no L0 at all. The output
    // contract's rule: show names, do not pretend to know components.
    await plot();
    for (const detail of useIpcStore.getState().lastManifest?.details ?? []) {
      expect(detail.block).toBeUndefined();
      expect(detail.port).toBeUndefined();
      expect(detail.origins).toBeUndefined();
    }
    expect(useWaveformStore.getState().signalCache.get("run-1::I(v1)")?.blockId).toBeUndefined();
  });

  it("still says everything about a signal that it said before", async () => {
    await plot();
    const detail = (useIpcStore.getState().lastManifest?.details ?? []).find(
      (entry) => entry.name === "V(n_out)",
    );
    expect(detail).toMatchObject({ quantity: "voltage", unit: "V", domain: "time" });
  });
});

describe("a window is not read again for a few pixels (#530)", () => {
  it("rounds the budget up to a power of two", async () => {
    const { readBudget } = await import("./container-plot");
    expect([readBudget(1000), readBudget(1024), readBudget(1025), readBudget(1970)]).toEqual([
      1024, 1024, 2048, 2048,
    ]);
  });

  it("reads a window once for a chart that grows or shrinks a scrollbar's width", async () => {
    const { requestContainerWindow } = await import("./container-plot");
    await plot();
    const refs = [{ simId: "run-1", signalName: "V(n_out)" }];
    const window: [number, number] = [0, 1e-4];
    expect(await requestContainerWindow(refs, window, 1970)).toBeGreaterThan(0);
    // 15 px narrower, then wider again: the same power of two, and nothing read.
    expect(await requestContainerWindow(refs, window, 1940)).toBe(0);
    expect(await requestContainerWindow(refs, window, 1970)).toBe(0);
    // Half the width is already covered by the finer read.
    expect(await requestContainerWindow(refs, window, 900)).toBe(0);
    // Wider than the read was: that does need more points.
    expect(await requestContainerWindow(refs, window, 3000)).toBeGreaterThan(0);
  });

  it("writes a window's signals in one store update", async () => {
    const { requestContainerWindow } = await import("./container-plot");
    await plot();
    let writes = 0;
    const unsubscribe = useWaveformStore.subscribe((state, previous) => {
      if (state.signalCache !== previous.signalCache) writes += 1;
    });
    await requestContainerWindow([{ simId: "run-1", signalName: "V(n_out)" }], [0, 1e-4], 64);
    unsubscribe();
    expect(writes).toBe(1);
  });

  /**
   * #533: a measurement reads every sample of its window, whatever the chart drew: the whole
   * run's every row, or every row inside a window.
   */
  it("reads every sample of a window for measuring, not the drawn points", async () => {
    const { exactSamples, containerFor } = await import("./container-plot");
    await plot();
    const rows = containerFor("run-1")?.rows ?? 0;
    expect(rows).toBeGreaterThan(0);

    const whole = await exactSamples("run-1", ["V(n_out)"], null);
    expect(whole?.time.length).toBe(rows);
    expect(whole?.approximate).toBe(false);

    const [from, to] = containerFor("run-1")?.extent ?? [0, 0];
    const quarter: [number, number] = [from, from + (to - from) / 4];
    const part = await exactSamples("run-1", ["V(n_out)"], quarter);
    const inside = (part?.time ?? new Float64Array()).filter(
      (t) => t >= quarter[0] && t <= quarter[1],
    );
    const expected = (whole?.time ?? new Float64Array()).filter(
      (t) => t >= quarter[0] && t <= quarter[1],
    );
    expect(inside.length).toBe(expected.length);

    expect(await exactSamples("not-a-run", ["V(n_out)"], null)).toBeNull();
  });
});
