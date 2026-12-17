/**
 * The measurement strip above a plot.
 *
 * ## What it replaces
 *
 * There was a `MeasurementsBar` before this one, and a full library of
 * measurement functions behind it — RMS, mean, min, max, peak-to-peak,
 * frequency, period, rise and fall time, duty cycle. None of it was
 * reachable: the component was never mounted anywhere in the app, so every
 * one of those measurements existed, was tested, and could not be used.
 *
 * The old shape was also one measurement at a time, for one signal at a
 * time, chosen from a dropdown. That is not how a plot is read. Reading a
 * converter waveform means wanting the mean *and* the ripple *and* the
 * switching frequency, for every trace on the axes, at a glance — and then
 * occasionally reaching for something unusual.
 *
 * So: a few measurements are shown as columns, every trace gets a row, and
 * the rest of the library is one menu away. Which few is per axes, because
 * what matters on a gate drive (duty cycle, rise time) is not what matters
 * on an output rail (mean, ripple).
 *
 * ## Two things it is careful about
 *
 * **It measures the signal, not the picture.** Display gain scales what is
 * drawn (see GainControl); it must not scale what is reported, or a plot
 * could make a 2 A current read as 20 A. These values come from the cached
 * samples, untouched.
 *
 * **What you see, the whole run, or between the cursors (#533).** A measurement over the whole
 * run is usually the wrong one — the RMS of a waveform that includes its own start-up transient
 * is not the RMS of the steady state. So the default window is the one on screen ("View"): zoom
 * into the steady state and the numbers follow, once the gesture stops. "Full" is the whole run,
 * and "A–B" is between the cursors. The strip always says which span it measured.
 *
 * **Every sample, not the drawn ones.** A chart holds the window it draws, reduced to its width;
 * after a zoom, only that window. Measuring that was neither the run nor exact. When a run's
 * container backs the traces, the window is read again at full resolution for measuring.
 *
 * Every trace on the axes is measured unless it is unticked, and the table shows without being
 * asked for: "0 of 1 signal" with no numbers was a strip that looked empty (#533).
 */
import type { RunMeasurementResult } from "@gensim/webview-protocol";
import { useEffect, useMemo, useRef, useState } from "react";

import { exactSamples } from "../results/container-plot";
import { labelOf } from "../results/signal-labels";
import { useIpcStore } from "../store/ipc";
import { useWaveformStore } from "../store/waveform";
import { MEASUREMENT_LABELS, type MeasurementKey } from "./measurements";
import { type MeasurementTable, measure } from "./measurements-client";
import { formatValue } from "./theme";
import type { WaveformSignal } from "./types";

/**
 * What a converter waveform is read for, before anyone asks for anything
 * unusual: the DC level, the AC content, and the ripple.
 */
export const DEFAULT_MEASUREMENTS: MeasurementKey[] = ["mean", "rms", "peakToPeak"];

const ALL_MEASUREMENTS = Object.keys(MEASUREMENT_LABELS) as MeasurementKey[];

/** Measurements that answer in seconds, hertz or a ratio, not the signal's unit. */
const OWN_UNIT: Partial<Record<MeasurementKey, string>> = {
  frequency: "Hz",
  period: "s",
  riseTime: "s",
  fallTime: "s",
  dutyCycle: "%",
};

export interface MeasurementsBarProps {
  axesId: string;
}

/** Which span the strip measures (#533). */
export type MeasurementWindowMode = "view" | "full" | "cursors";

/** How long the view must hold still before it is measured: a wheel zoom is many frames. */
export const VIEW_SETTLE_MS = 150;

/** `1.414–1.440 ms`: both ends in one prefix, the larger end's. */
export function formatSpan(from: number, to: number): string {
  const largest = Math.max(Math.abs(from), Math.abs(to));
  const prefixes: Array<[number, string]> = [
    [1, "s"],
    [1e-3, "ms"],
    [1e-6, "µs"],
    [1e-9, "ns"],
  ];
  const [scale, unit] = prefixes.find(([step]) => largest >= step) ?? [1e-9, "ns"];
  const digits = (value: number) => {
    const scaled = value / scale;
    return Math.abs(scaled) >= 100 ? scaled.toFixed(1) : scaled.toFixed(3);
  };
  return `${digits(from)}–${digits(to)} ${unit}`;
}

/** The measured signal's name part, so a choice survives the next run's new sim id. */
function nameOf(signalKey: string): string {
  const at = signalKey.indexOf("::");
  return at < 0 ? signalKey : signalKey.slice(at + 2);
}

interface MeasuredSamples {
  signals: WaveformSignal[];
  approximate: boolean;
}

/**
 * The samples to measure: each run's container read again at full resolution over `window`, or,
 * for a run with no container (an inline result, a live stream), the cached samples, which are
 * already the whole run.
 */
async function samplesFor(
  signals: WaveformSignal[],
  window: [number, number] | null,
): Promise<MeasuredSamples> {
  const bySim = new Map<string, WaveformSignal[]>();
  for (const signal of signals) {
    const list = bySim.get(signal.simId) ?? [];
    list.push(signal);
    bySim.set(signal.simId, list);
  }
  const out: WaveformSignal[] = [];
  let approximate = false;
  for (const [simId, list] of bySim) {
    let exact: Awaited<ReturnType<typeof exactSamples>> = null;
    try {
      exact = await exactSamples(
        simId,
        list.map((signal) => signal.name),
        window,
      );
    } catch {
      exact = null; // a failed read measures what is in hand rather than nothing
    }
    for (const signal of list) {
      const values = exact?.columns.get(signal.name);
      out.push(exact && values ? { ...signal, time: exact.time, values } : signal);
    }
    approximate ||= exact?.approximate ?? false;
  }
  return { signals: out, approximate };
}

/** The span the samples actually cover inside `window`: what the strip says it measured. */
function measuredSpan(
  signals: WaveformSignal[],
  window: [number, number] | null,
): [number, number] | null {
  let from = Number.POSITIVE_INFINITY;
  let to = Number.NEGATIVE_INFINITY;
  for (const signal of signals) {
    const n = signal.time.length;
    if (n === 0) continue;
    from = Math.min(from, signal.time[0] as number);
    to = Math.max(to, signal.time[n - 1] as number);
  }
  if (!Number.isFinite(from) || !Number.isFinite(to)) return null;
  if (window) {
    from = Math.max(from, window[0]);
    to = Math.min(to, window[1]);
  }
  return to >= from ? [from, to] : null;
}

/** The trace's value at time `t`, linearly between the samples either side (#528's ΔV). */
export function valueAt(signal: WaveformSignal, t: number): number {
  const { time, values } = signal;
  const n = Math.min(time.length, values.length);
  if (n === 0) return Number.NaN;
  if (t <= (time[0] as number)) return values[0] as number;
  if (t >= (time[n - 1] as number)) return values[n - 1] as number;
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if ((time[mid] as number) <= t) lo = mid;
    else hi = mid;
  }
  const t0 = time[lo] as number;
  const t1 = time[hi] as number;
  const v0 = values[lo] as number;
  const v1 = values[hi] as number;
  return t1 === t0 ? v0 : v0 + ((v1 - v0) * (t - t0)) / (t1 - t0);
}

/**
 * The run's comparisons (`kind=measure type=err1|err2|error`, #109) whose signal and reference
 * are both drawn on this axes, so the number is read beside the two traces it was computed from.
 * Matched by engine name, case-insensitively, as the netlist compares names.
 */
export function comparisonsOn(
  results: readonly RunMeasurementResult[] | null,
  drawn: readonly string[],
): RunMeasurementResult[] {
  if (!results) return [];
  const names = new Set(drawn.map((name) => name.toLowerCase()));
  return results.filter(
    (result) =>
      result.norm !== undefined &&
      result.signal !== undefined &&
      result.reference !== undefined &&
      names.has(result.signal.toLowerCase()) &&
      names.has(result.reference.toLowerCase()),
  );
}

/** "L2 norm of the difference, V(out) against V(ref), 0 s to 0.005 s". */
export function comparisonText(result: RunMeasurementResult): string {
  const signal = result.signalLabel ?? result.signal ?? "";
  const reference = result.referenceLabel ?? result.reference ?? "";
  return `${result.norm}, ${signal} against ${reference}, ${result.window || "whole run"}`;
}

export function MeasurementsBar({ axesId }: MeasurementsBarProps) {
  const axes = useWaveformStore((s) => s.axes.get(axesId));
  const signalCache = useWaveformStore((s) => s.signalCache);
  const setAxesMeasurements = useWaveformStore((s) => s.setAxesMeasurements);
  const setAxesMeasuredSignals = useWaveformStore((s) => s.setAxesMeasuredSignals);

  // In the store (#528), so the plot toolbar's Cursors button can switch it.
  const mode: MeasurementWindowMode = axes?.measureMode ?? "view";
  const setAxesMeasureMode = useWaveformStore((s) => s.setAxesMeasureMode);
  const setMode = (next: MeasurementWindowMode) => setAxesMeasureMode(axesId, next);
  const signalLabels = useWaveformStore((s) => s.signalLabels);
  // Folded on first open (#506). Unfolded, the two chip grids are eleven measurements and one
  // chip per trace; in a narrow axes they wrapped to one chip per row and took nearly the whole
  // cell, so a fresh run opened with every trace squeezed into a strip. Folded, the bar is one
  // line, and any results already asked for still show under it.
  const [collapsed, setCollapsed] = useState(true);
  const [table, setTable] = useState<MeasurementTable>({});
  const [span, setSpan] = useState<[number, number] | null>(null);
  const [approximate, setApproximate] = useState(false);
  const requestRef = useRef(0);

  const measurements = axes?.measurements ?? DEFAULT_MEASUREMENTS;
  const runMeasurements = useIpcStore((s) => s.runMeasurements);
  const comparisons = useMemo(
    () =>
      comparisonsOn(
        runMeasurements,
        (axes?.signals ?? []).map((ref) => ref.signalName),
      ),
    [runMeasurements, axes?.signals],
  );

  const signals = useMemo((): WaveformSignal[] => {
    const out: WaveformSignal[] = [];
    for (const ref of axes?.signals ?? []) {
      const signal = signalCache.get(`${ref.simId}::${ref.signalName}`);
      if (signal) out.push(signal);
    }
    return out;
  }, [axes?.signals, signalCache]);

  /** Trace colour per signal, so a row can be matched to its line at a glance. */
  const colorOf = useMemo(() => {
    const map = new Map<string, string>();
    for (const ref of axes?.signals ?? []) {
      map.set(`${ref.simId}::${ref.signalName}`, ref.color);
    }
    return map;
  }, [axes?.signals]);

  // #533: every trace is measured until the user unticks one. A choice is kept by signal name,
  // so the next run, under a new sim id, is measured the same way.
  const explicit = axes?.measuredSignals;
  // Joined, so the memo below compares the contents and not a fresh array each render.
  const chosen = explicit ? explicit.map(nameOf).join("\u0000") : null;
  const selectedSignals = useMemo(() => {
    if (chosen === null) return signals;
    const names = new Set(chosen.split("\u0000"));
    return signals.filter((signal) => names.has(signal.name));
  }, [signals, chosen]);
  const measuredKeys = selectedSignals.map((sig) => `${sig.simId}::${sig.name}`);

  const cursorA = axes?.cursorA;
  const cursorB = axes?.cursorB;
  const haveCursors = cursorA !== undefined && cursorB !== undefined;
  const xMin = axes?.xMin;
  const xMax = axes?.xMax;
  const zoomed = xMin !== undefined && xMax !== undefined && xMax > xMin;

  // The view is measured once it holds still: a wheel zoom is a stream of frames.
  const [settledView, setSettledView] = useState<[number, number] | null>(
    zoomed ? [xMin, xMax] : null,
  );
  useEffect(() => {
    const next: [number, number] | null = zoomed ? [xMin as number, xMax as number] : null;
    const timer = setTimeout(() => setSettledView(next), VIEW_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [zoomed, xMin, xMax]);

  const effectiveMode: MeasurementWindowMode = mode === "cursors" && !haveCursors ? "view" : mode;
  const cursorsOn = effectiveMode === "cursors" && haveCursors;
  const window: [number, number] | null =
    effectiveMode === "cursors" && haveCursors
      ? [Math.min(cursorA, cursorB), Math.max(cursorA, cursorB)]
      : effectiveMode === "view"
        ? settledView
        : null;

  useEffect(() => {
    // A reply that lands after the window has changed again would overwrite
    // a newer answer with an older one, so each request claims a sequence
    // number and only the latest is allowed to win.
    const ticket = ++requestRef.current;
    let cancelled = false;
    if (selectedSignals.length === 0 || measurements.length === 0) {
      setTable({});
      setSpan(null);
      return;
    }
    void (async () => {
      const samples = await samplesFor(selectedSignals, window);
      const result = await measure({
        signals: samples.signals,
        measurements,
        ...(window ? { window } : {}),
      });
      if (cancelled || ticket !== requestRef.current) return;
      setTable(result);
      setSpan(measuredSpan(samples.signals, window));
      setApproximate(samples.approximate);
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedSignals, measurements, window?.[0], window?.[1]]);

  const modeName = { view: "View", full: "Full run", cursors: "A–B" }[effectiveMode];
  const spanText = `${modeName}${span ? ` ${formatSpan(span[0], span[1])}` : ""}`;
  const displayName = (signal: WaveformSignal) =>
    labelOf(signalLabels.get(signal.simId), signal.name);

  if (signals.length === 0) return null;

  function toggleSignal(signalKey: string) {
    // The first untick turns "every trace" into an explicit list of the rest.
    const next = measuredKeys.includes(signalKey)
      ? measuredKeys.filter((k) => k !== signalKey)
      : [...measuredKeys, signalKey];
    setAxesMeasuredSignals(axesId, next);
  }

  function toggleMeasurement(key: MeasurementKey) {
    const next = measurements.includes(key)
      ? measurements.filter((m) => m !== key)
      : [...measurements, key];
    setAxesMeasurements(axesId, next);
  }

  function cellText(signal: WaveformSignal, key: MeasurementKey): string {
    const result = table[`${signal.simId}::${signal.name}`]?.[key];
    if (!result) return "…";
    const unit = OWN_UNIT[key] ?? signal.unit;
    if (key === "dutyCycle") {
      return Number.isNaN(result.value) ? "—" : `${(result.value * 100).toPrecision(3)} %`;
    }
    return formatValue(result.value, unit);
  }

  return (
    <div className="measurements-bar">
      <div className="measurements-bar__controls">
        {/* The plot is the subject; the numbers are an annotation on it. An
            axes carrying eight traces would otherwise hand three quarters of
            its height to a table. */}
        <button
          type="button"
          className="measurements-bar__collapse"
          aria-expanded={!collapsed}
          title={collapsed ? "Choose measurements" : "Hide the measurement choices"}
          aria-label={collapsed ? "Choose measurements" : "Hide the measurement choices"}
          onClick={() => setCollapsed((value) => !value)}
        >
          {collapsed ? "▸" : "▾"}
        </button>
        <div className="measurements-bar__window" role="group" aria-label="Measurement window">
          <button
            type="button"
            className={effectiveMode === "view" ? "is-active" : ""}
            aria-pressed={effectiveMode === "view"}
            onClick={() => setMode("view")}
            title="Measure what the plot shows: zoom or pan, and the numbers follow"
          >
            View
          </button>
          <button
            type="button"
            className={effectiveMode === "full" ? "is-active" : ""}
            aria-pressed={effectiveMode === "full"}
            onClick={() => setMode("full")}
            title="Measure over the whole run"
          >
            Full
          </button>
          <button
            type="button"
            className={effectiveMode === "cursors" ? "is-active" : ""}
            aria-pressed={effectiveMode === "cursors"}
            disabled={!haveCursors}
            onClick={() => setMode("cursors")}
            title={
              haveCursors
                ? "Measure between cursors A and B"
                : "Place cursors A and B to measure a window"
            }
          >
            A–B
          </button>
        </div>
        <span
          className="measurements-bar__span"
          data-testid="measurement-span"
          title={
            approximate
              ? "This span holds more samples than are read for a measurement, so these values come from a peak-preserving reduction of it. Zoom in for exact values."
              : "The span these values were measured over"
          }
        >
          {approximate ? "≈ " : ""}
          {spanText}
        </span>
        {effectiveMode === "cursors" && haveCursors ? (
          <span className="measurements-bar__cursors" data-testid="cursor-readout">
            Δt {formatValue(Math.abs(cursorB - cursorA), "s")} · 1/Δt{" "}
            {formatValue(1 / Math.abs(cursorB - cursorA || Number.NaN), "Hz")}
          </span>
        ) : null}
      </div>

      {/* #109: the engine's comparison of two traces drawn here, beside them. Shown folded or
          not: it is a result, not a choice. */}
      {comparisons.length > 0 ? (
        <ul className="measurements-bar__comparisons" aria-label="Comparisons">
          {comparisons.map((result) => (
            <li key={result.name} title={`${result.name} (kind=measure type=${result.type})`}>
              <span className="measurements-bar__comparison-what">{comparisonText(result)}</span>
              {" = "}
              <strong>
                {result.value === null
                  ? "not measurable"
                  : result.unit
                    ? formatValue(result.value, result.unit)
                    : String(Number(result.value.toPrecision(4)))}
              </strong>
            </li>
          ))}
        </ul>
      ) : null}

      {/* Two horizontal grids, in the order the question is asked: *which
          measurement*, then *on which trace*. A dropdown held roughly one
          and a half rows before it was clipped by the bar, which made
          choosing from it a scroll through a slot. These are the same list
          laid flat, matching the signal legend above the bar. */}
      {collapsed ? null : (
        <div className="measurements-bar__choices">
          <div className="measurements-bar__grid" role="group" aria-label="Measurements">
            {ALL_MEASUREMENTS.map((key) => (
              <label
                key={key}
                className={`measurements-bar__chip${measurements.includes(key) ? " is-on" : ""}`}
              >
                <input
                  type="checkbox"
                  checked={measurements.includes(key)}
                  onChange={() => toggleMeasurement(key)}
                />
                {MEASUREMENT_LABELS[key]}
              </label>
            ))}
          </div>

          <div className="measurements-bar__grid" role="group" aria-label="Signals to measure">
            {signals.map((sig) => {
              const key = `${sig.simId}::${sig.name}`;
              const on = measuredKeys.includes(key);
              return (
                <label key={key} className={`measurements-bar__chip${on ? " is-on" : ""}`}>
                  <input type="checkbox" checked={on} onChange={() => toggleSignal(key)} />
                  <span
                    className="measurements-bar__swatch"
                    style={{ background: colorOf.get(key) ?? "#94a3b8" }}
                    aria-hidden="true"
                  />
                  {displayName(sig)}
                </label>
              );
            })}
          </div>
        </div>
      )}

      {selectedSignals.length === 0 ? (
        <p className="measurements-bar__collapsed-note">
          {collapsed
            ? "No trace is measured: open the choices to tick one."
            : "Tick a signal above to measure it."}
        </p>
      ) : (
        <div className="measurements-bar__scroll">
          <table className="measurements-bar__table">
            <thead>
              <tr>
                <th scope="col">Signal</th>
                {measurements.map((key) => (
                  <th key={key} scope="col">
                    {MEASUREMENT_LABELS[key]}
                  </th>
                ))}
                {cursorsOn ? (
                  <th scope="col" title="The trace's value at cursor B minus its value at cursor A">
                    ΔV (B−A)
                  </th>
                ) : null}
              </tr>
            </thead>
            <tbody>
              {selectedSignals.map((signal) => (
                <tr key={`${signal.simId}::${signal.name}`}>
                  <th scope="row">
                    <span
                      className="measurements-bar__swatch"
                      style={{
                        background: colorOf.get(`${signal.simId}::${signal.name}`) ?? "#94a3b8",
                      }}
                      aria-hidden="true"
                    />
                    <span title={signal.name}>{displayName(signal)}</span>
                  </th>
                  {measurements.map((key) => (
                    <td key={key}>{cellText(signal, key)}</td>
                  ))}
                  {cursorsOn ? (
                    <td data-testid="cursor-delta">
                      {formatValue(
                        valueAt(signal, cursorB as number) - valueAt(signal, cursorA as number),
                        signal.unit,
                      )}
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export default MeasurementsBar;
