/**
 * A run's life, one line per stage, in the Omni Schematics channel (#525).
 *
 * The owner pressed Run and saw nothing: the channel the run wrote to was closed, and a run that
 * is slow, or ends without results, said nothing anywhere he looked. These are the lines that
 * say a run started, compiled, is going, and ended, each led by the stage's name so the channel
 * reads as a sequence. The channel stamps each with the time itself (it is a LogOutputChannel).
 *
 * Pure text: the host decides when each is written and where.
 */
import type { RunMeasurementResult } from "@gensim/webview-protocol";

const PREFIXES: Array<[number, string]> = [
  [1, ""],
  [1e-3, "m"],
  [1e-6, "µ"],
  [1e-9, "n"],
  [1e-12, "p"],
];

/** Seconds in engineering form: 0.005 -> "5 ms", 1e-7 -> "100 ns", 2.5 -> "2.5 s". */
export function formatSeconds(seconds: number): string {
  if (!Number.isFinite(seconds)) return `${seconds} s`;
  if (seconds === 0) return "0 s";
  const magnitude = Math.abs(seconds);
  for (const [scale, prefix] of PREFIXES) {
    if (magnitude >= scale * 0.9995) {
      return `${Number((seconds / scale).toPrecision(4))} ${prefix}s`;
    }
  }
  return `${Number(seconds.toPrecision(4))} s`;
}

/** Wall time, which is read by a person waiting: "850 ms", "3.2 s", "2 min 05 s". */
export function formatWallTime(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${Number(seconds.toPrecision(3))} s`;
  const minutes = Math.floor(seconds / 60);
  const rest = Math.round(seconds - minutes * 60);
  return `${minutes} min ${String(rest).padStart(2, "0")} s`;
}

/** Whole percent, never 100 before the end nor more than 100. */
export function percentOf(time: number, tFinal: number): number {
  if (!(tFinal > 0)) return 0;
  const exact = (time / tFinal) * 100;
  // The engine's last time is the end to within rounding (0.49999999999354 of 0.5).
  if (exact >= 99.9999) return 100;
  return Math.max(0, Math.min(99, Math.floor(exact)));
}

export interface StartFacts {
  /** The sheet's file name, or undefined for a deck with no sheet behind it. */
  sheet?: string;
  analysis: string;
  tEnd?: number;
  tStep?: number;
}

export function startLine(facts: StartFacts): string {
  const parts = [facts.sheet ?? "an unsaved sheet", facts.analysis];
  if (facts.tEnd !== undefined) parts.push(`t_end ${formatSeconds(facts.tEnd)}`);
  if (facts.tStep !== undefined) parts.push(`dt ${formatSeconds(facts.tStep)}`);
  return `start: ${parts.join(", ")}`;
}

export function solverLine(binary: string, version: string | undefined): string {
  return `solver: ${binary}${version ? ` (${version})` : ""}`;
}

/**
 * The compile's verdict and each of its notes. The notes the compiler marks as deprecated come
 * out as warnings, the way the Problems panel shows them (#518).
 */
export function compileLines(
  notes: readonly string[],
): Array<{ severity: "info" | "warning"; text: string }> {
  const count = notes.length;
  const lines: Array<{ severity: "info" | "warning"; text: string }> = [
    {
      severity: "info",
      text: `compile: done, ${count === 0 ? "no notes" : `${count} note${count === 1 ? "" : "s"}`}`,
    },
  ];
  for (const note of notes) {
    lines.push({
      severity: /\bdeprecated\b/i.test(note) ? "warning" : "info",
      text: `compile: ${note}`,
    });
  }
  return lines;
}

export function progressLine(time: number, tFinal: number): string {
  return `progress: ${percentOf(time, tFinal)} %, ${formatSeconds(time)} of ${formatSeconds(tFinal)}`;
}

export interface FinishFacts {
  wallMs: number;
  rows: number;
  signals: number;
  resultPath: string;
}

export function finishLine(facts: FinishFacts): string {
  return (
    `finish: ${formatWallTime(facts.wallMs)}, ${facts.rows} samples of ` +
    `${facts.signals} signal${facts.signals === 1 ? "" : "s"}, result in ${facts.resultPath}`
  );
}

export function measurementLine(result: RunMeasurementResult): string {
  const value =
    result.value === null
      ? "not taken (nan)"
      : `${Number(result.value.toPrecision(6))}${result.unit ? ` ${result.unit}` : ""}`;
  return `measurement: ${result.name} = ${value}, ${result.window}`;
}

export function failLine(summary: string, wallMs: number): string {
  return `failed after ${formatWallTime(wallMs)}: ${summary}`;
}

/**
 * When the channel is brought forward by itself. `always` (the default) opens it on every Run
 * and when the first schematic of a session opens; `onError` only when a run fails, which was
 * the whole behaviour before #525; `never` leaves it to the user.
 */
export type RevealOutput = "always" | "onError" | "never";

export function readRevealOutput(value: unknown): RevealOutput {
  return value === "onError" || value === "never" ? value : "always";
}
