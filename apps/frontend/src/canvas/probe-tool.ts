/**
 * The Voltage and Current probe tools (#502).
 *
 * Armed from the toolbar, a probe tool stays armed for click after click until Esc, as a SPICE
 * viewer's does. Each click places a probe label on the sheet, which the document keeps, and
 * plots its trace on the viewer's selected axes:
 *
 * - Voltage probe: click a wire, and its node's voltage is plotted. Alt+click one wire, then
 *   another, for the difference V(a)-V(b).
 * - Current probe: click a part, and the current through it is plotted.
 *
 * Before any run there is nothing to plot, so the probe is remembered, and every run replots the
 * sheet's probes that are not already on an axes. A probe that cannot plot says why.
 */
import type { PlotSignalSpec, PlotSignalsRequest } from "@gensim/webview-protocol";

import { getWebviewInit, postToHost } from "../ipc/vscode-host";
import type { Model } from "../model/types";
import { useGraphStore } from "../store/graph";
import { useToastStore } from "../store/toast";
import { useUiStore } from "../store/ui";
import { applyPlotRequest } from "../waveform/plot-request";
import { type ProbeRun, type Resolved, currentOf, voltageOf } from "./probe-resolve";
import { type Probe, addProbe, readProbes } from "./probes";

let lastRun: ProbeRun | null = null;
let pendingFirstWire: string | null = null;

/** The run probes resolve against: set by every run that finishes. */
export function setProbeRun(run: ProbeRun | null): void {
  lastRun = run;
}

export function probeRun(): ProbeRun | null {
  return lastRun;
}

/** Forget a half-made differential probe (the tool was put down). */
export function resetProbeGesture(): void {
  pendingFirstWire = null;
}

function toast(message: string): void {
  useToastStore.getState().pushToast(message, 6000);
}

/** Hand the request to the viewer: through the host in VS Code, straight to the store here. */
async function send(request: PlotSignalsRequest): Promise<void> {
  if (getWebviewInit()?.role === "schematic") {
    postToHost({ type: "gsim/plotSignals", request });
    return;
  }
  const outcome = await applyPlotRequest(request, 0);
  if (outcome.missing.length > 0) {
    toast(`The run does not have ${outcome.missing.join(", ")}.`);
  }
}

/** What one probe plots against `run`: its spec, or why it cannot. */
export function specOf(
  model: Model,
  probe: Probe,
  run: ProbeRun,
): { spec: PlotSignalSpec } | { refusal: string } | null {
  if (probe.kind === "I" && probe.blockId) {
    const got = currentOf(model, probe.blockId, run);
    return "refusal" in got ? got : { spec: { name: got.name } };
  }
  if (probe.kind === "V" && probe.wires && probe.wires.length > 0) {
    const ends = probe.wires.map((wire) => voltageOf(model, wire, run));
    const refusal = ends.find((end): end is { refusal: string } => "refusal" in end);
    if (refusal) return refusal;
    const [a, b] = ends as Array<{ name: string; label: string }>;
    if (!a) return null;
    if (!b) return { spec: { name: a.name } };
    return { spec: { name: `${a.name}-${b.name}`, difference: [a.name, b.name] } };
  }
  return null; // a label placed by name, from before the tools: nothing to resolve
}

function topLevel(): Model | null {
  const graph = useGraphStore.getState();
  // A probe is resolved against the compile's top-level map, so it is placed on the top sheet.
  if (useUiStore.getState().hierarchyPath.length > 0) {
    toast("Probes go on the top-level sheet: go back up to probe this.");
    return null;
  }
  return graph.document.model;
}

function place(probe: Probe, labelled: string): void {
  const graph = useGraphStore.getState();
  graph.transact(`add ${labelled} probe`, () => {
    graph.mutateModelAtPath([], (model) => addProbe(model, probe));
  });
}

function plotOrRemember(model: Model, probe: Probe): void {
  if (!lastRun) {
    toast(`${probe.label}: remembered. It is plotted when the next run finishes.`);
    return;
  }
  const got = specOf(model, probe, lastRun);
  if (!got) return;
  if ("refusal" in got) {
    toast(`${probe.label}: ${got.refusal}`);
    return;
  }
  void send({ simId: lastRun.simId, signals: [got.spec] });
}

function labelOf(got: Resolved, fallback: string): string {
  return got.label ?? fallback;
}

/** A click on a wire with the Voltage probe armed. */
export function probeWire(wireId: string, at: [number, number], alt: boolean): void {
  const model = topLevel();
  if (!model) return;
  const run = lastRun ?? { simId: "", signals: [], provenance: null };
  if (alt && pendingFirstWire === null) {
    pendingFirstWire = wireId;
    toast("Alt+click a second wire: the probe plots the first node's voltage minus the second's.");
    return;
  }
  const wires = alt && pendingFirstWire !== null ? [pendingFirstWire, wireId] : [wireId];
  pendingFirstWire = null;
  const labels = wires.map((wire) => labelOf(voltageOf(model, wire, run), "V(node)"));
  const label = labels.length === 2 ? `${labels[0]}-${labels[1]}` : (labels[0] as string);
  const probe: Probe = {
    id: `probe-${crypto.randomUUID()}`,
    kind: "V",
    label,
    position: at,
    wires,
  };
  place(probe, "voltage");
  plotOrRemember(useGraphStore.getState().document.model, probe);
}

/** A click on a part with the Current probe armed. */
export function probeBlock(blockId: string, at: [number, number]): void {
  const model = topLevel();
  if (!model) return;
  const run = lastRun ?? { simId: "", signals: [], provenance: null };
  const label = labelOf(currentOf(model, blockId, run), `I(${blockId})`);
  const probe: Probe = {
    id: `probe-${crypto.randomUUID()}`,
    kind: "I",
    label,
    position: at,
    blockId,
  };
  place(probe, "current");
  plotOrRemember(useGraphStore.getState().document.model, probe);
}

/**
 * After a run: remember it, and plot the sheet's probes that are not on an axes yet. Refusals are
 * said once per run, together.
 */
export function replotProbes(run: ProbeRun): void {
  lastRun = run;
  const model = useGraphStore.getState().document.model;
  const specs: PlotSignalSpec[] = [];
  const refusals: string[] = [];
  for (const probe of readProbes(model)) {
    const got = specOf(model, probe, run);
    if (!got) continue;
    if ("refusal" in got) refusals.push(`${probe.label}: ${got.refusal}`);
    else specs.push(got.spec);
  }
  if (specs.length > 0) void send({ simId: run.simId, signals: specs, onlyIfAbsent: true });
  if (refusals.length > 0) toast(refusals.join(" "));
}
