/** #502: a probe's request lands on the selected axes of the viewer. */
import { beforeEach, describe, expect, it } from "vitest";

import { useWaveformStore } from "../store/waveform";
import { applyPlotRequest } from "./plot-request";
import type { WaveformSignal } from "./types";

function signal(name: string, f: (t: number) => number): WaveformSignal {
  const time = new Float64Array([0, 1, 2, 3]);
  return {
    simId: "run-1",
    name,
    analysis: "tran",
    quantity: name.startsWith("I") ? "current" : "voltage",
    unit: name.startsWith("I") ? "A" : "V",
    domain: "time",
    time,
    values: time.map(f),
  };
}

beforeEach(() => {
  useWaveformStore.setState({
    figures: new Map(),
    axes: new Map(),
    couplingGroups: new Map(),
    signalCache: new Map(),
    signalLabels: new Map(),
    activeAxesId: null,
  });
  const store = useWaveformStore.getState();
  store.cacheSignal(
    "run-1",
    "V(n_cout_p)",
    signal("V(n_cout_p)", (t) => 10 + t),
  );
  store.cacheSignal(
    "run-1",
    "V(n_dfw_k)",
    signal("V(n_dfw_k)", (t) => 2 * t),
  );
  store.cacheSignal(
    "run-1",
    "I(L1)",
    signal("I(L1)", () => 3),
  );
});

const names = (axesId: string) =>
  useWaveformStore
    .getState()
    .axes.get(axesId)
    ?.signals.map((ref) => ref.signalName);

describe("a probe's request in the viewer (#502)", () => {
  it("goes to the selected axes, matching names without case", async () => {
    const store = useWaveformStore.getState();
    const figure = store.createFigure("Simulation", 1, 2);
    useWaveformStore.getState().createAxes(figure, 0, 0);
    const second = useWaveformStore.getState().createAxes(figure, 0, 1);
    useWaveformStore.getState().setActiveAxes(second);

    const outcome = await applyPlotRequest(
      { simId: "run-1", signals: [{ name: "V(N_COUT_P)" }, { name: "I(l1)" }] },
      0,
    );
    expect(outcome).toEqual({ axesId: second, added: ["V(n_cout_p)", "I(L1)"], missing: [] });
    expect(names(second)).toEqual(["V(n_cout_p)", "I(L1)"]);
  });

  it("makes a figure when there is none, and never adds a trace twice to one axes", async () => {
    const first = await applyPlotRequest({ simId: "run-1", signals: [{ name: "I(L1)" }] }, 0);
    expect(first.axesId).not.toBeNull();
    const again = await applyPlotRequest({ simId: "run-1", signals: [{ name: "I(L1)" }] }, 0);
    expect(again.added).toEqual([]);
    expect(names(first.axesId as string)).toEqual(["I(L1)"]);
  });

  it("leaves out a trace already on any axes when a run replots the sheet's probes", async () => {
    const store = useWaveformStore.getState();
    const figure = store.createFigure("Simulation", 1, 2);
    const left = useWaveformStore.getState().createAxes(figure, 0, 0);
    const right = useWaveformStore.getState().createAxes(figure, 0, 1);
    useWaveformStore.getState().addSignalToAxes(left, "run-1", "I(L1)");
    useWaveformStore.getState().setActiveAxes(right);
    const outcome = await applyPlotRequest(
      { simId: "run-1", signals: [{ name: "I(L1)" }], onlyIfAbsent: true },
      0,
    );
    expect(outcome.added).toEqual([]);
    expect(names(right)).toEqual([]);
  });

  it("computes a differential probe's V(a)-V(b), and labels it from its halves", async () => {
    useWaveformStore.getState().setSignalLabels("run-1", {
      "v(n_cout_p)": "V(R1.p)",
      "v(n_dfw_k)": "V(L1.p)",
    });
    const name = "V(n_cout_p)-V(n_dfw_k)";
    const outcome = await applyPlotRequest(
      { simId: "run-1", signals: [{ name, difference: ["V(n_cout_p)", "V(n_dfw_k)"] }] },
      0,
    );
    expect(outcome.added).toEqual([name]);
    const diff = useWaveformStore.getState().signalCache.get(`run-1::${name}`);
    expect([...(diff?.values ?? [])]).toEqual([10, 9, 8, 7]);
    expect(useWaveformStore.getState().signalLabels.get("run-1")?.[name.toLowerCase()]).toBe(
      "V(R1.p)-V(L1.p)",
    );
  });

  it("says which names the run does not have, and plots nothing for a run that never came", async () => {
    const outcome = await applyPlotRequest(
      { simId: "run-1", signals: [{ name: "I(R1)" }, { name: "I(L1)" }] },
      0,
    );
    expect(outcome.missing).toEqual(["I(R1)"]);
    expect(outcome.added).toEqual(["I(L1)"]);
    const none = await applyPlotRequest({ simId: "run-9", signals: [{ name: "I(L1)" }] }, 0);
    expect(none).toEqual({ axesId: null, added: [], missing: ["I(L1)"] });
  });
});
