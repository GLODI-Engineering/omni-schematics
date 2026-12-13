/**
 * A probe's request, applied to the viewer (#502).
 *
 * The probe tools on the schematic resolve what was clicked to the run's own signal names and
 * ask for those traces; this puts them on the viewer's selected axes. "Selected" is the axes the
 * user last clicked (`activeAxesId`); with none, the first axes of the first figure; with no
 * figure at all, a new one.
 *
 * A differential probe's trace, V(a)-V(b), is computed here from the two signals' samples: from
 * the run's container at full resolution when there is one, since what a chart holds is reduced
 * to its width, else from the cache, which then holds the whole run.
 */
import type { PlotSignalSpec, PlotSignalsRequest } from "@gensim/webview-protocol";

import { exactSamples } from "../results/container-plot";
import { useWaveformStore } from "../store/waveform";
import type { WaveformSignal } from "./types";

export interface PlotOutcome {
  /** The axes the traces went to, or null when the run never arrived. */
  axesId: string | null;
  /** Signals added to that axes, by the name they are cached under. */
  added: string[];
  /** Signals the run does not have, by the name asked for. */
  missing: string[];
}

/** How long to wait for the run's samples: a first probe can open the viewer before they land. */
export const RUN_WAIT_MS = 15_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The run's cached signal for `name`, matched as the netlist matches names: without case. */
function cachedFor(simId: string, name: string): WaveformSignal | undefined {
  const cache = useWaveformStore.getState().signalCache;
  const exact = cache.get(`${simId}::${name}`);
  if (exact) return exact;
  const lower = name.toLowerCase();
  for (const signal of cache.values()) {
    if (signal.simId === simId && signal.name.toLowerCase() === lower) return signal;
  }
  return undefined;
}

function runHasArrived(simId: string): boolean {
  for (const signal of useWaveformStore.getState().signalCache.values()) {
    if (signal.simId === simId) return true;
  }
  return false;
}

/** The selected axes, else the first one, else a new figure's. */
export function targetAxes(): string {
  const store = useWaveformStore.getState();
  if (store.activeAxesId && store.axes.has(store.activeAxesId)) return store.activeAxesId;
  for (const figure of store.figures.values()) {
    const first = figure.axesIds.find((id) => store.axes.has(id));
    if (first) return first;
  }
  const figureId = store.createFigure("Simulation", 1, 1);
  return useWaveformStore.getState().createAxes(figureId, 0, 0);
}

function onAnyAxes(simId: string, name: string): boolean {
  for (const axes of useWaveformStore.getState().axes.values()) {
    if (axes.signals.some((ref) => ref.simId === simId && ref.signalName === name)) return true;
  }
  return false;
}

/** Compute and cache `a - b` under `spec.name`. False when either signal is not in the run. */
async function cacheDifference(simId: string, spec: PlotSignalSpec): Promise<boolean> {
  const [nameA, nameB] = spec.difference ?? ["", ""];
  const a = cachedFor(simId, nameA);
  const b = cachedFor(simId, nameB);
  if (!a || !b) return false;
  let time = a.time;
  let valuesA = a.values;
  let valuesB = b.values;
  const exact = await exactSamples(simId, [a.name, b.name], null).catch(() => null);
  const columnA = exact?.columns.get(a.name);
  const columnB = exact?.columns.get(b.name);
  if (exact && columnA && columnB) {
    time = exact.time;
    valuesA = columnA;
    valuesB = columnB;
  }
  const n = Math.min(time.length, valuesA.length, valuesB.length);
  const values = new Float64Array(n);
  for (let i = 0; i < n; i++) values[i] = (valuesA[i] as number) - (valuesB[i] as number);
  const store = useWaveformStore.getState();
  store.cacheSignal(simId, spec.name, {
    ...a,
    name: spec.name,
    time: time.subarray(0, n),
    values,
    measured: false,
  });
  // Shown in the drawing's words, as its two halves are (#532).
  const labels = store.signalLabels.get(simId) ?? {};
  const label = (name: string) => labels[name.toLowerCase()] ?? name;
  store.setSignalLabels(simId, {
    ...labels,
    [spec.name.toLowerCase()]: `${label(a.name)}-${label(b.name)}`,
  });
  return true;
}

/**
 * Put the request's traces on the selected axes, once its run's samples are in the store.
 * `waitMs` bounds the wait; a run that never arrives plots nothing and says so in `missing`.
 */
export async function applyPlotRequest(
  request: PlotSignalsRequest,
  waitMs = RUN_WAIT_MS,
): Promise<PlotOutcome> {
  const deadline = Date.now() + waitMs;
  while (!runHasArrived(request.simId) && Date.now() < deadline) await sleep(100);
  if (!runHasArrived(request.simId)) {
    return { axesId: null, added: [], missing: request.signals.map((spec) => spec.name) };
  }

  const added: string[] = [];
  const missing: string[] = [];
  const axesId = targetAxes();
  for (const spec of request.signals) {
    if (spec.difference && !(await cacheDifference(request.simId, spec))) {
      missing.push(spec.name);
      continue;
    }
    const signal = cachedFor(request.simId, spec.name);
    if (!signal) {
      missing.push(spec.name);
      continue;
    }
    const store = useWaveformStore.getState();
    if (request.onlyIfAbsent && onAnyAxes(request.simId, signal.name)) continue;
    const target = store.axes.get(axesId);
    if (
      target?.signals.some((ref) => ref.simId === request.simId && ref.signalName === signal.name)
    )
      continue;
    store.addSignalToAxes(axesId, request.simId, signal.name);
    added.push(signal.name);
  }
  return { axesId, added, missing };
}
