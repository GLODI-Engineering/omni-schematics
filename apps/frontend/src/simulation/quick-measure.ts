/**
 * Measure from the drawing (#503): right-click a wire, a part, a probe or a trace and pick
 * RMS, average, ..., and the sheet's measurement list gains a row reading that signal, without
 * anyone typing a netlist name.
 *
 * Two halves:
 * - `signalOnSheet` turns what was right-clicked into the name the compile gives its signal, from
 *   the compile's own map (provenance) and signal list, the same bridge the probes use (#502). It
 *   asks the sheet as it is now, not the last run: a measurement is compiled with the sheet, so a
 *   name the sheet produces now is one the next run measures.
 * - `addQuickMeasurement` writes the row and opens the Measurements panel on it. A type that
 *   needs a value nobody can guess (a Fourier analysis's fundamental) opens with that field
 *   flagged rather than with a made-up number.
 *
 * Nothing is ever added to the drawing. A part is measured through the currents the engine
 * itself records for it (every R, C, L, D, switch, V, I, E, F, G and H card since engine 0.19):
 * one for most parts, one per winding for a transformer or coupled inductors. A part with none of
 * its own, a subcircuit instance, offers the currents recorded inside it, and is refused, with
 * the reason, when there are none.
 */
import type { RunProvenance } from "@gensim/webview-protocol";

import type { Engine } from "@gensim/gsim-wasm/compile";
import { currentOf, voltageOf } from "../canvas/probe-resolve";
import { readProbes } from "../canvas/probes";

import { compileSchematic } from "../engine/engine";
import type { Measurement, Model } from "../model/types";
import { useGraphStore, useUiStore } from "../store";
import { producedSignalsOf } from "./measurements-text";
import { type MeasureWindow, QUICK_MEASURES, type QuickMeasure } from "./quick-measure-choices";

export { type MeasureWindow, QUICK_MEASURES, type QuickMeasure } from "./quick-measure-choices";

/** What was right-clicked on the sheet. */
export type SheetTarget =
  | { kind: "wire"; wireId: string }
  | { kind: "block"; blockId: string }
  | { kind: "probe"; probeId: string };

/**
 * The signal to measure, or why there is none. A part with more than one recorded current (a
 * transformer's windings) gives each, in `more`.
 */
export type SheetSignal = { signal: string; more?: string[] } | { refusal: string };

/** The compile of the sheet as it is: its signal list and its map. Null when it does not compile. */
export function compileForMeasure(
  engine: Engine,
  model: Model,
): { signals: string[]; provenance: RunProvenance | null } | null {
  const signals = producedSignalsOf(engine, model);
  if (signals === null) return null;
  let provenance: RunProvenance | null = null;
  try {
    const bare = { ...model, simulation: { ...model.simulation, measurements: [], rules: [] } };
    provenance = (compileSchematic(engine, bare).provenance as RunProvenance | null) ?? null;
  } catch {
    provenance = null;
  }
  return { signals, provenance };
}

const inList = (signals: readonly string[], name: string) =>
  signals.find((signal) => signal.toLowerCase() === name.toLowerCase()) ?? null;

/** A signal wire's value: the output it leaves, by the name the signal list gives it. */
function signalOfSignalWire(
  model: Model,
  wireId: string,
  signals: readonly string[],
  provenance: RunProvenance | null,
): string | null {
  const wire = model.wires.find((candidate) => candidate.id === wireId);
  if (!wire) return null;
  for (const end of [wire.from, wire.to]) {
    const parts = (provenance?.elements ?? []).filter(
      (entry) => entry.blocks.length === 1 && entry.blocks[0] === end.block,
    );
    const names = [
      `${end.block}.${end.port}`,
      `${end.block}_${end.port}`,
      ...parts.filter((entry) => entry.suffix === end.port).map((entry) => entry.element),
      end.block,
      ...parts.filter((entry) => entry.role === "block").map((entry) => entry.element),
    ];
    for (const name of names) {
      const found = inList(signals, name);
      if (found) return found;
    }
  }
  return null;
}

export function signalOnSheet(
  model: Model,
  target: SheetTarget,
  compiled: { signals: string[]; provenance: RunProvenance | null } | null,
): SheetSignal {
  if (!compiled) {
    return { refusal: "The sheet does not compile yet, so its signals have no names to measure." };
  }
  const run = { simId: "", signals: compiled.signals, provenance: compiled.provenance };
  if (target.kind === "probe") {
    const probe = readProbes(model).find((candidate) => candidate.id === target.probeId);
    if (!probe) return { refusal: "That probe is no longer on the sheet." };
    if (probe.kind === "I" && probe.blockId) {
      return signalOnSheet(model, { kind: "block", blockId: probe.blockId }, compiled);
    }
    if (probe.kind === "V" && probe.wires?.length === 1) {
      return signalOnSheet(model, { kind: "wire", wireId: probe.wires[0] as string }, compiled);
    }
    // A probe placed by name, or a differential one: its label is the signal when the sheet
    // produces it under that name.
    const named = inList(compiled.signals, probe.label);
    return named
      ? { signal: named }
      : { refusal: `The sheet produces no signal named ${probe.label}.` };
  }
  if (target.kind === "wire") {
    const resolved = voltageOf(model, target.wireId, run);
    if ("name" in resolved) return { signal: resolved.name };
    const signal = signalOfSignalWire(model, target.wireId, compiled.signals, compiled.provenance);
    if (signal) return { signal };
    return { refusal: plain(resolved.refusal) };
  }
  const block = model.blocks.find((candidate) => candidate.id === target.blockId);
  if (!block) return { refusal: "That part is no longer on the sheet." };
  const elements = compiled.provenance?.elements ?? [];
  const recorded = (inside: boolean) =>
    elements
      .filter((entry) =>
        inside
          ? entry.blocks.length > 1 && entry.blocks[0] === block.id
          : entry.blocks.length === 1 && entry.blocks[0] === block.id,
      )
      .map((entry) => inList(compiled.signals, `I(${entry.element})`))
      .filter((name): name is string => name !== null);
  // Its own cards' currents; for an instance, the currents of the parts inside it.
  const own = recorded(false);
  const currents = own.length > 0 ? own : recorded(true);
  if (currents.length > 0) {
    const [first, ...more] = currents as [string, ...string[]];
    return more.length > 0 ? { signal: first, more } : { signal: first };
  }
  const resolved = currentOf(model, target.blockId, run);
  if ("name" in resolved) return { signal: resolved.name };
  const designator = resolved.label?.replace(/^I\((.*)\)$/, "$1") ?? block.id;
  const cards = elements.filter((entry) => entry.blocks[0] === block.id);
  return {
    refusal:
      cards.length === 0
        ? `${designator} is not a circuit element: it has no current to measure.`
        : `The solver records no current for ${designator}: its cards (${cards
            .map((entry) => entry.element)
            .join(", ")}) have none. Measure the current of a part in series with it.`,
  };
}

/** The probes' sentences speak of "the last run"; here it is the sheet as drawn. */
function plain(text: string): string {
  return text
    .replace(
      /^The last run did not have the node (.+?): the sheet has changed since\..*$/,
      "The sheet has no node $1.",
    )
    .replace(/in the last run/g, "on this sheet")
    .replace(/^The last run did not record (.+)\.$/, "The sheet produces no $1.")
    .replace(
      /The last run did not record a current through (.+?):/,
      "The solver reports no current through $1:",
    )
    .replace(
      /^There is no run yet to take (.+) from\.$/,
      "The sheet does not compile yet, so $1 has no name.",
    );
}

/** A row name from the type and the signal: `rms_v_out`, `avg_i_l1`; unique among `taken`. */
export function measurementName(
  choice: QuickMeasure,
  signal: string,
  taken: readonly Measurement[],
): string {
  const word = choice.id === "more" ? "m" : choice.id;
  const stem = `${word}_${signal}`
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/_$/, "");
  const names = new Set(taken.map((entry) => entry.name));
  if (!names.has(stem)) return stem;
  for (let n = 2; ; n += 1) {
    if (!names.has(`${stem}_${n}`)) return `${stem}_${n}`;
  }
}

/** The row a choice adds: the signal, the window when there is one, and the choice's preset. */
export function quickMeasurement(
  choice: QuickMeasure,
  signal: string,
  taken: readonly Measurement[],
  window: MeasureWindow = {},
): Measurement {
  const entry: Measurement = {
    name: measurementName(choice, signal, taken),
    type: choice.type,
    out: signal,
  };
  for (const [key, value] of Object.entries(choice.preset ?? {})) entry[key] = value;
  if (window.from !== undefined && Number.isFinite(window.from)) entry.from = window.from;
  if (window.to !== undefined && Number.isFinite(window.to)) entry.to = window.to;
  return entry;
}

/** Add the row to the sheet's list, in one undo step, and open the panel on it. */
export function addQuickMeasurement(
  choiceId: QuickMeasure["id"],
  signal: string,
  window: MeasureWindow = {},
): Measurement | null {
  const choice = QUICK_MEASURES.find((candidate) => candidate.id === choiceId);
  if (!choice) return null;
  const graph = useGraphStore.getState();
  const simulation = graph.document.model.simulation;
  const measurements = simulation.measurements ?? [];
  const entry = quickMeasurement(choice, signal, measurements, window);
  graph.transact(`measure ${choice.label} of ${signal}`, () => {
    graph.setSimulation({ ...simulation, measurements: [...measurements, entry] });
  });
  useUiStore.getState().openSimulationDialog({
    tab: "measurements",
    flag: { measurement: entry.name, added: true, ...(choice.ask ? { field: choice.ask } : {}) },
  });
  return entry;
}
