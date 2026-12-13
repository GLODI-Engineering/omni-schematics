/**
 * The Measure menu's choices (#503), apart from the code that resolves and writes them, so the
 * waveform viewer's menus can list them without loading the compiler.
 */
import type { MeasurementType } from "../model/types";

/** One entry of the Measure menu. */
export interface QuickMeasure {
  id: "rms" | "avg" | "min" | "max" | "pp" | "thd" | "four" | "more";
  label: string;
  type: MeasurementType;
  /** Fields the row starts with besides the signal and the window. */
  preset?: Record<string, number>;
  /** The field the panel opens flagged: one only the user can fill. */
  ask?: string;
}

export const QUICK_MEASURES: readonly QuickMeasure[] = [
  { id: "rms", label: "RMS", type: "rms" },
  { id: "avg", label: "Average", type: "avg" },
  { id: "min", label: "Min", type: "min" },
  { id: "max", label: "Max", type: "max" },
  { id: "pp", label: "Peak-to-peak", type: "pp" },
  // `four` reports the THD with the harmonics; ten terms is the usual THD over harmonics 2 to 9.
  { id: "thd", label: "THD", type: "four", preset: { harmonics: 10 }, ask: "fundamental" },
  { id: "four", label: "Fourier", type: "four", preset: { harmonics: 10 }, ask: "fundamental" },
  // Any other type: the row starts as an average and opens with its type flagged to change.
  { id: "more", label: "More…", type: "avg", ask: "type" },
];

/** A time window, in seconds; either end may be open. */
export interface MeasureWindow {
  from?: number;
  to?: number;
}
