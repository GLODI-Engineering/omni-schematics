/**
 * Putting a `.gsim_samples` container on the screen, and keeping it there as
 * the view moves.
 *
 * The last step of #157. `results/samples-source.ts` can read a window of a
 * container; this is what decides *which* window, puts the points where the
 * chart looks for them, and asks for a new one when the user zooms.
 *
 * ## What "a plot appears immediately" means here, precisely
 *
 * Opening the container costs three small reads whose locations are
 * arithmetic, and the prologue they bring back answers the signal names, their
 * units, the row count and the sweep extent. So the figure, its axes, their
 * spine labels and their x range are on screen **before any sample is
 * fetched** — which is the thing a multi-gigabyte container makes worth doing,
 * because the alternative is a blank panel for as long as the first read
 * takes.
 *
 * What is deliberately *not* done is filling those axes with invented samples
 * to make a trace appear sooner. A chart drawn from values nothing computed is
 * FE-146's complaint wearing a different hat: an empty plot presented as a
 * result. The traces arrive with the first window, which is tens of kilobytes
 * whatever the run's length.
 *
 * ## Why the source is kept per run and not per chart
 *
 * An open container is a size, a prologue and a `SamplesFile` holding them —
 * tens of kilobytes, whatever the file's length. Every axes showing that run
 * reads through the same one, so the prologue is fetched once per run rather
 * than once per chart, and the registry below is what makes a zoom on the
 * fourth axes of a figure cost one plan and one fetch.
 */

import type { RunProvenance } from "@gensim/webview-protocol";

import type { SignalDetail } from "../ipc/types";
import { useGraphStore } from "../store/graph";
import { useIpcStore } from "../store/ipc";
import { useWaveformStore } from "../store/waveform";
import { clearRunExtents, setRunExtent } from "../waveform/axes-config";
import { fileSourceBlockIds } from "../waveform/measured";
import { populateWaveformViewer } from "../waveform/populate";
import type { SignalRef, WaveformSignal } from "../waveform/types";
import type { RecordedOrigin } from "./document";
import type { SamplesReadTarget } from "./samples-host";
import {
  type CaptureWindow,
  ContainerSource,
  type SamplesSignal,
  hostFetcher,
} from "./samples-source";
import { internalSignalsOf } from "./signal-labels";
import { indexProvenance, originFieldsOf } from "./signal-origins";

/** Open containers, by the sim id their signals are cached under. */
const sources = new Map<string, ContainerSource>();

/**
 * The compile's document-to-netlist map for each open run (#70).
 *
 * Kept beside the container rather than threaded through every call because the same answer is
 * needed twice and at different moments: once when the axes are laid out, from the prologue
 * alone, and again on every window the chart asks for afterwards — a zoom re-caches the signals
 * and must not drop the block they came from. Evicted with the source it belongs to.
 */
const originIndexes = new Map<string, OriginLookup>();

/** What a signal's details say about where it came from, by name. */
type OriginLookup = (name: string) => Pick<SignalDetail, "block" | "port" | "origins">;

/**
 * The lookup for one run: through the compile's map when the caller has it (a fresh run), else
 * through what the result document recorded (a result opened from the Explorer, #360). `null`
 * when there is neither, so a run with no answer adds no key at all.
 */
function originLookup(
  provenance: RunProvenance | undefined,
  recorded: ReadonlyMap<string, RecordedOrigin> | undefined,
): OriginLookup | null {
  const index = indexProvenance(provenance);
  if (index) return (name) => originFieldsOf(index, name);
  if (recorded && recorded.size > 0) {
    return (name) => {
      const entry = recorded.get(name);
      if (!entry) return {};
      const port = entry.port === undefined ? {} : { port: entry.port };
      return { block: entry.block, ...port, origins: [{ blocks: [entry.block], ...port }] };
    };
  }
  return null;
}

/**
 * For each open run, which of its signals replay a capture and the span each capture covers.
 *
 * Decided once, when the run is opened, and kept for every later window: a zoom re-caches the
 * signals and must not lose either answer.
 */
const captureIndexes = new Map<string, CaptureLookup>();

/** `covered` for a signal that a file source produced, `measured` for any capture output. */
type CaptureLookup = (
  name: string,
  block: string | undefined,
) => { measured: boolean; covered?: [number, number] };

/**
 * Which signals of a run are measurements, and where each measurement ends (#108).
 *
 * The footer names each file source as the **netlist** spells it, and a signal reaches the
 * viewer under its own netlist name and, when the compile's map resolved it, its drawn block. A
 * file source's output carries the source's own name, so the name alone answers for a result
 * opened with no map behind it; with a map, the element the footer names leads to the drawn
 * block, which also catches an output spelled differently from its block. Netlist names are
 * compared case-blind, as `signal-origins.ts` compares them.
 *
 * `captureBlocks` -- the file sources on the sheet when the run was opened -- is the answer an
 * engine without `sources` still allows: such a capture is marked as measured and drawn whole,
 * because nothing says where it ends.
 */
function captureLookup(
  captures: readonly CaptureWindow[],
  provenance: RunProvenance | undefined,
  captureBlocks: ReadonlySet<string>,
): CaptureLookup {
  const byName = new Map(captures.map((c) => [c.block.toLowerCase(), c.covered] as const));
  const byBlock = new Map<string, [number, number]>();
  for (const element of provenance?.elements ?? []) {
    const covered = byName.get(element.element.toLowerCase());
    // Only a block at the top of the path: `originFieldsOf` names a signal's block only then,
    // so a deeper match could never meet a signal to apply to.
    if (covered && element.blocks.length === 1) byBlock.set(element.blocks[0] as string, covered);
  }
  return (name, block) => {
    const covered =
      byName.get(name.toLowerCase()) ?? (block === undefined ? undefined : byBlock.get(block));
    if (covered) return { measured: true, covered };
    return { measured: block !== undefined && captureBlocks.has(block) };
  };
}

/** The last window asked of each run, so a redraw does not refetch it. */
const lastWindow = new Map<string, { windowKey: string; budget: number }>();

/** A read's point budget: the asked one rounded up to a power of two (#530). */
export function readBudget(maxPoints: number): number {
  if (!Number.isFinite(maxPoints) || maxPoints <= 1) return 1;
  return 2 ** Math.ceil(Math.log2(maxPoints));
}

/**
 * What the last window of each run cost to fetch.
 *
 * Kept separately from `bytesFetched`, which is cumulative over the session.
 * The two answer different questions and only one of them is the format's
 * claim: a *window* is a small read whatever the file's length, while the
 * total of every window a user ever scrubbed through will of course exceed
 * the file eventually. On a container short enough to be a single stripe the
 * difference is stark — two reads of it pass the file's own size — so which
 * number is being quoted has to be unambiguous.
 */
const lastWindowBytes = new Map<string, number>();

/** The container backing `simId`, if the viewer has one open. */
export function containerFor(simId: string): ContainerSource | undefined {
  return sources.get(simId);
}

/** Bytes fetched for `simId` since it was opened, every read added up. */
export function containerBytesFetched(simId: string): number {
  return sources.get(simId)?.bytesFetched ?? 0;
}

/**
 * The most samples a measurement reads in one go (#533): 8 MB a signal. A wider window is read
 * at that budget, peak-preserving, and the answer says it is approximate.
 */
export const EXACT_READ_LIMIT = 1_000_000;

/** Every sample of some signals over a window, for measuring, not drawing (#533). */
export interface ExactSamples {
  time: Float64Array;
  columns: Map<string, Float64Array>;
  /** True when the window held more samples than {@link EXACT_READ_LIMIT}. */
  approximate: boolean;
}

/**
 * Read `names` over `window` (the whole run when null) at full resolution, from the run's
 * container. `null` when no container backs `simId`: its samples are the cache's, already whole.
 *
 * What a chart holds is the window it draws, reduced to its width, and after a zoom only that
 * window; a measurement over it was neither the run's nor exact. This is a separate read of the
 * same file, at a budget of every sample, so the numbers do not depend on what is drawn.
 */
export async function exactSamples(
  simId: string,
  names: string[],
  window: [number, number] | null,
): Promise<ExactSamples | null> {
  const source = sources.get(simId);
  if (!source || names.length === 0) return null;
  const known = new Set(source.names());
  const asked = names.filter((name) => known.has(name));
  if (asked.length === 0) return null;
  let expected = source.rows;
  if (window && source.extent) {
    const [from, to] = source.extent;
    const span = to - from;
    if (span > 0) {
      const covered = Math.max(0, Math.min(window[1], to) - Math.max(window[0], from));
      // With room to spare: a step need not be uniform, and the slice keeps the samples either
      // side of the window. A budget a few short is a reduced read, and the values drift.
      expected = Math.ceil(((source.rows * covered) / span) * 1.25) + 64;
    }
  }
  const budget = Math.min(Math.max(expected, 2), EXACT_READ_LIMIT);
  const slice = await source.window(asked, window, budget);
  const columns = new Map<string, Float64Array>();
  asked.forEach((name, index) => {
    const column = slice.columns[index];
    if (column) columns.set(name, column.slice());
  });
  // Exact when the read returned fewer points than it was allowed: nothing was reduced.
  return {
    time: slice.sweep.slice(),
    columns,
    approximate: slice.sweep.length >= budget && expected > EXACT_READ_LIMIT,
  };
}

/** What the most recent window of `simId` cost — the format's own claim. */
export function containerLastWindowBytes(simId: string): number {
  return lastWindowBytes.get(simId) ?? 0;
}

/**
 * How many runs' containers stay open.
 *
 * One open container is a size, a prologue and a `SamplesFile` — tens of
 * kilobytes whatever the file's length — but a session is an unbounded number
 * of runs, and an unbounded number of those is a leak however small each one
 * is. The store keeps `DEFAULT_HISTORY_LIMIT` past runs for overlays, so one
 * more than that is every run anything can still draw.
 */
const MAX_OPEN_SOURCES = 5;

/** Close the containers of runs older than anything an axes can still draw. */
function evictOldSources(): void {
  while (sources.size > MAX_OPEN_SOURCES) {
    // Insertion order: `Map` iterates oldest first, and `plotContainer`
    // deletes before it sets, so a re-opened run counts as new.
    const oldest = sources.keys().next().value;
    if (oldest === undefined) return;
    sources.get(oldest)?.close();
    sources.delete(oldest);
    setRunExtent(oldest, null);
    lastWindow.delete(oldest);
    lastWindowBytes.delete(oldest);
    originIndexes.delete(oldest);
    captureIndexes.delete(oldest);
  }
}

/** Forget every open container. For tests, and for a viewer being torn down. */
export function closeContainers(): void {
  for (const source of sources.values()) {
    source.close();
  }
  sources.clear();
  clearRunExtents();
  lastWindow.clear();
  lastWindowBytes.clear();
  originIndexes.clear();
  captureIndexes.clear();
}

/**
 * What opening one left on screen, for the Output panel and for a test to
 * assert on. Every number in it is measured rather than assumed.
 */
export interface ContainerPlotReport {
  simId: string;
  /** Bytes the container occupies. */
  size: number;
  rows: number;
  signals: string[];
  extent: [number, number] | null;
  /** Points per trace after reduction — what the chart was given. */
  points: number;
  /** Bytes fetched to get there, the prologue included. */
  bytesFetched: number;
}

/**
 * The quantity a signal is, from its name.
 *
 * ## Why the container's own field is usually no help
 *
 * `general-simulator 0.7.0` writes `quantity: "dimensionless"` and `unit: ""`
 * for every vector, which is honest — a netlist has no units, which is what
 * `samples-index.ts` says about the same footer and what #185 is open about.
 * But `"dimensionless"` is not a neutral value downstream:
 * `axes-config.ts`'s `buildSpines` *skips* a signal whose quantity is
 * `"dimensionless"`, so taking the field at face value gives a chart with no
 * y axis at all. Found by the integration suite, against a real run, which is
 * the only place it shows.
 *
 * So `"dimensionless"` and `""` are both read as "the writer did not know",
 * and the name decides — the same `v(`/`i(`/`p(` reading `populate.ts` uses to
 * group signals onto axes, so a trace lands on the axes whose spine it is
 * labelled with. A container that one day carries a real quantity wins over
 * the guess.
 */
function quantityOf(signal: SamplesSignal): string {
  if (signal.quantity && signal.quantity !== "dimensionless") return signal.quantity;
  const lower = signal.name.toLowerCase();
  if (lower.startsWith("v(")) return "voltage";
  if (lower.startsWith("i(")) return "current";
  if (lower.startsWith("p(")) return "power";
  // Not "dimensionless": a gate drive or a control signal has no unit but
  // still needs an axis to be drawn against.
  return "signal";
}

/** The SI unit for a guessed quantity, so a spine is labelled rather than bare. */
function unitOf(signal: SamplesSignal): string {
  if (signal.unit) return signal.unit;
  switch (quantityOf(signal)) {
    case "voltage":
      return "V";
    case "current":
      return "A";
    case "power":
      return "W";
    default:
      return "";
  }
}

/**
 * What the run says about each of its signals — including, since #70, which drawn block.
 *
 * The container holds names and the compiler holds the map between a name and a symbol, and
 * this is the one place the two meet. `originFieldsOf` adds nothing at all for a name it cannot
 * resolve, so a run with no map (an imported `.cir`) produces exactly the details it did before.
 */
function detailsOf(signals: SamplesSignal[], origins: OriginLookup | null): SignalDetail[] {
  return signals.map((signal) => ({
    name: signal.name,
    analysis: signal.analysis || "transient",
    quantity: quantityOf(signal),
    unit: unitOf(signal),
    domain: "time",
    ...(origins ? origins(signal.name) : {}),
  }));
}

/**
 * Points per trace for the first read of a container.
 *
 * `Axes` re-asks at its own width-derived budget once it is mounted — two
 * points per pixel, which is the most a min/max envelope can show. This is
 * only the first read, and it is generous on purpose: a figure wider than
 * 1500 pixels is common on a second monitor, and reading 3,000 points of a
 * container is tens of kilobytes whatever the run's length.
 */
export const FIRST_WINDOW_POINTS = 3000;

/**
 * Draw the container a finished run wrote.
 *
 * The run's reply carries everything needed to find it: `samplesPath` is
 * absolute, because the host wrote it. So no `.gsim_sim_result` is parsed —
 * the document would only repeat what the reply already said — and the run's
 * own directory name is the sim id its signals are cached under, so a re-run
 * leaves the previous run's samples under their own id for an overlay to draw.
 */
export function plotRunContainer(result: {
  resultPath: string;
  samplesPath: string;
  /**
   * The compile's map, which the host carried back on the reply (#70). It is how a trace in the
   * viewer knows the symbol it came from, and the viewer is a webview that never saw the
   * compile, so the reply is the only place it can arrive from.
   */
  provenance?: RunProvenance;
  /** What each signal is shown as (#531, #532), built by the webview that compiled. */
  signalLabels?: Record<string, string>;
}): Promise<ContainerPlotReport> {
  return plotContainer({
    simId: runIdOf(result.resultPath),
    target: { path: result.samplesPath },
    maxPoints: FIRST_WINDOW_POINTS,
    provenance: result.provenance,
    ...(result.signalLabels ? { labels: result.signalLabels } : {}),
  });
}

/** The run directory's name, which is the run's id. */
export function runIdOf(resultPath: string): string {
  const parts = resultPath.split(/[\\/]/).filter((part) => part.length > 0);
  return parts[parts.length - 2] ?? resultPath;
}

/**
 * Open the container and draw it.
 *
 * `simId` is what the signals are cached under and what an axes refers to. The
 * run's own id is the natural choice: a result is one run, and keeping the
 * previous run's samples under their own id is what lets an axes draw it
 * behind the new one.
 */
export async function plotContainer(options: {
  simId: string;
  target: SamplesReadTarget;
  /** Points per trace. The chart's own budget when it has one. */
  maxPoints: number;
  /**
   * The compiler's document-to-netlist map for this run, when the caller has one.
   *
   * A finished run does: it rode back on the reply. A `.gsim_sim_result` opened from the
   * Explorer does not, because nothing compiled. It passes `recorded` instead: the block and
   * port the host resolved when it wrote the document (#360). A signal the document names no
   * block for keeps its name and claims no component.
   */
  provenance?: RunProvenance;
  /**
   * What the result document recorded about each signal's block, for a result opened with no
   * compile behind it (#360). Ignored when `provenance` is given: the map is the fuller answer.
   */
  recorded?: ReadonlyMap<string, RecordedOrigin>;
  /** What each signal is shown as, by engine name in lower case (#531, #532). */
  labels?: Record<string, string>;
}): Promise<ContainerPlotReport> {
  const { simId, target, maxPoints, provenance, recorded } = options;
  useWaveformStore.getState().setSignalLabels(simId, options.labels);
  const internal = internalSignalsOf(provenance);
  useWaveformStore.getState().setInternalSignals(simId, internal);

  const source = await ContainerSource.open(hostFetcher(target));
  sources.get(simId)?.close();
  // Deleted before it is set, so re-opening a run moves it to the newest end
  // of the insertion order `evictOldSources` reads.
  sources.delete(simId);
  sources.set(simId, source);
  setRunExtent(simId, source.extent ?? null);
  lastWindow.delete(simId);
  const origins = originLookup(provenance, recorded);
  originIndexes.delete(simId);
  if (origins) originIndexes.set(simId, origins);
  captureIndexes.set(
    simId,
    captureLookup(
      source.captures,
      provenance,
      fileSourceBlockIds(useGraphStore.getState().document.model.blocks),
    ),
  );
  evictOldSources();

  const names = source.names();

  // Labels and layout first, from the prologue alone: the axes exist, carry
  // their units and sit at the run's own extent before a sample is asked for.
  const details = detailsOf(source.signals, origins);
  // A part's internal cards (#595) are not laid out: they are not on the drawing.
  populateWaveformViewer({
    sim_id: simId,
    signals: names.filter((name) => !internal.has(name.toLowerCase())),
    details,
  });

  // And the same answer where the *schematic* side reads it (#70).
  //
  // `ProbeAssignModal` resolves a probe block's port to a signal through `details`, and
  // `SignalBrowser` lists what the run holds. Both read `lastManifest`, which nothing on this
  // route had ever set: the modal's lookup has been falling through to a substring search over
  // the names since the container became the source of a plot, and a substring search is not a
  // lookup -- a block called `C1` matches `C1`, `VC1` and `IC1` alike.
  useIpcStore.getState().setLastManifest({
    sim_id: simId,
    signals: names,
    t_start: source.extent?.[0] ?? 0,
    t_end: source.extent?.[1] ?? 0,
    details,
  });
  if (source.extent) {
    const [from, to] = source.extent;
    const state = useWaveformStore.getState();
    for (const [axesId, axes] of state.axes) {
      // Only the axes this run was just laid out across: another figure may be
      // showing a different run, and moving its view would be a surprise.
      if (axes.signals.some((ref) => ref.simId === simId)) {
        useWaveformStore.getState().setAxesZoom(axesId, from, to);
      }
    }
  }

  const points = await loadWindow(simId, names, source.extent, maxPoints);
  return {
    simId,
    size: source.size,
    rows: source.rows,
    signals: names,
    extent: source.extent,
    points,
    bytesFetched: source.bytesFetched,
  };
}

/**
 * Fetch one window of `names` and put it in the cache.
 *
 * Returns how many points per trace landed. The window is the whole extent
 * when `window` is null, which is what an opened result shows first.
 */
async function loadWindow(
  simId: string,
  names: string[],
  window: [number, number] | null,
  maxPoints: number,
): Promise<number> {
  const source = sources.get(simId);
  if (!source || names.length === 0) return 0;

  const slice = await source.window(names, window, maxPoints);
  lastWindowBytes.set(simId, slice.bytesFetched);
  const store = useWaveformStore.getState();
  const byName = new Map(source.signals.map((signal) => [signal.name, signal]));
  // Re-resolved on every window, not carried over from the last one: `cacheSignal` *replaces*
  // the entry, so a signal that did not say which block it came from after a zoom would have
  // lost the answer the first draw had.
  const origins = originIndexes.get(simId) ?? null;
  const captures = captureIndexes.get(simId);

  const batch: WaveformSignal[] = [];
  names.forEach((name, index) => {
    const meta = byName.get(name);
    const where = origins ? origins(name) : {};
    const capture = captures?.(name, where.block);
    const signal: WaveformSignal = {
      simId,
      name,
      analysis: meta?.analysis || "transient",
      quantity: meta ? quantityOf(meta) : "signal",
      unit: meta ? unitOf(meta) : "",
      domain: "time",
      time: slice.sweep,
      values: slice.columns[index] ?? new Float64Array(slice.sweep.length),
      ...(where.block === undefined ? {} : { blockId: where.block }),
      ...(where.port === undefined ? {} : { portId: where.port }),
      // Set here as well as by `applySignalMetadata`, because that runs once, before the first
      // window is cached, and `cacheSignal` replaces the entry on every window after it.
      ...(capture?.measured ? { measured: true } : {}),
      ...(capture?.covered ? { covered: capture.covered } : {}),
    };
    batch.push(signal);
  });
  // Replaced, not merged: this *is* the samples for the window on screen, so
  // a previous window's points must not be left beside it. One store write for the whole window
  // (#530): one per signal redrew every chart once per signal, nine times for the buck.
  store.cacheSignals(simId, batch);
  return slice.sweep.length;
}

/**
 * Ask for the window these refs are now showing, if a container backs them.
 *
 * Called from the chart's own refine, which is already debounced — see
 * `Axes.tsx`'s `REFINE_DELAY_MS`, and the bargain it describes: rescaling the
 * points in hand is free and looks right immediately, and the sharper version
 * lands once the gesture stops. Re-planning on every frame of a wheel zoom
 * would ask the host for a fetch per frame.
 *
 * Returns the bytes fetched, or 0 when nothing needed fetching — the same
 * window at the same budget is not asked for twice, which is a *request*
 * dedupe and not a sample cache. Caching samples would break the property the
 * two-pass read rests on: both passes must ask for identical ranges, which
 * holds only because the decision reads no sample value.
 */
export async function requestContainerWindow(
  refs: SignalRef[],
  window: [number, number] | null,
  maxPoints: number,
): Promise<number> {
  const simId = refs.find((ref) => sources.has(ref.simId))?.simId;
  if (simId === undefined) return 0;
  const source = sources.get(simId);
  if (!source) return 0;

  // Every signal the container holds, not only the ones on this axes: a figure
  // splits one run across several axes, and one plan covering the run costs
  // one round trip where one plan per axes costs four.
  const names = source.names();
  // #530: the budget a chart asks for is twice its width, and its width moves by a scrollbar's
  // few pixels whenever what is drawn around it reflows -- which a new window can cause, as the
  // measurements under a chart are computed from the window. With the budget in the key as asked,
  // every such reflow was a new read, whose result reflowed again: a plot that never stopped
  // redrawing. Rounded up to a power of two, and a window already read at least as finely is not
  // read again, so a few pixels can no longer start a read.
  const budget = readBudget(maxPoints);
  const windowKey = JSON.stringify([window, names]);
  const last = lastWindow.get(simId);
  if (last && last.windowKey === windowKey && last.budget >= budget) return 0;
  lastWindow.set(simId, { windowKey, budget });

  try {
    await loadWindow(simId, names, window, budget);
  } catch (error) {
    // A refused or failed read leaves the previous window on screen, which is
    // the right answer: the trace the user was looking at is still the trace
    // the run produced. The key is cleared so the next gesture tries again.
    lastWindow.delete(simId);
    throw error;
  }
  // This read's own bytes, not the source's running total's change: a measurement can read the
  // same file while this one is in flight (#533), and its bytes are not this window's cost.
  return lastWindowBytes.get(simId) ?? 0;
}
