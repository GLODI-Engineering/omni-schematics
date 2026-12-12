/**
 * A sheet's measurements as text, and text back as measurements (#492).
 *
 * Both directions are gsim-core's (`measurementToText` / `measurementFromText`, #265), so the
 * Measurements panel's text view writes the engine's syntax and refuses what the engine would
 * refuse, with the engine's message and column. Nothing here parses a measurement itself.
 *
 * The field list each type takes is gsim-core's too: `capabilities().measurements`, as copied
 * into `engine-capabilities.json` by `gen-engine-catalog.mjs`.
 */
import type { Engine } from "@gensim/gsim-wasm/compile";

import capabilities from "../library/engine-capabilities.json";
import type { Measurement, MeasurementType } from "../model/types";

export type FieldForm = "signal" | "number" | "integer" | "occurrence" | "choice";

export interface MeasurementField {
  name: string;
  form: FieldForm;
  required: boolean;
  doc: string;
  choices?: string[];
}

export interface MeasurementTypeSpec {
  type: MeasurementType;
  doc: string;
  fields: MeasurementField[];
}

/** Every type the engine measures, in the order gsim-core publishes them. */
export const MEASUREMENT_TYPES: MeasurementTypeSpec[] = (
  capabilities as unknown as { measurements: MeasurementTypeSpec[] }
).measurements;

export function measurementSpec(type: string): MeasurementTypeSpec | undefined {
  return MEASUREMENT_TYPES.find((spec) => spec.type === type);
}

/** The window fields, which every row shows in its own columns. */
export const WINDOW_FIELDS = ["from", "to"] as const;

/**
 * One entry as its line. An entry the engine refuses to write (a row still missing its signal,
 * say) is spelled out field by field instead, so the text view still shows it; reading that
 * line back then reports what is missing, in the engine's words.
 */
export function measurementLine(engine: Engine, entry: Measurement): string {
  try {
    return engine.measurementToText(JSON.stringify(entry));
  } catch {
    const fields = Object.entries(entry)
      .filter(([key]) => key !== "name" && key !== "type")
      .map(([key, value]) => `${key}=${value}`);
    return [entry.name, `type=${entry.type}`, ...fields].join(" ");
  }
}

export function measurementsToText(engine: Engine, entries: readonly Measurement[]): string {
  return entries.map((entry) => measurementLine(engine, entry)).join("\n");
}

export interface MeasurementTextError {
  /** 1-based line of the text view. */
  line: number;
  /** 1-based column within that line, as gsim-core gives it; null when it gives none. */
  column: number | null;
  /** gsim-core's message, and its hint when it has one. */
  message: string;
  code: string | null;
}

export interface ParsedMeasurements {
  /** Every line that parsed, in order. */
  entries: Measurement[];
  /** Every line that did not, with gsim-core's reason. */
  errors: MeasurementTextError[];
}

interface EngineDiagnostic {
  code?: string;
  message?: string;
  hint?: string;
  fields?: { column?: number };
}

function diagnosticOf(thrown: unknown): EngineDiagnostic {
  if (thrown && typeof thrown === "object" && "diagnostic" in thrown) {
    return (thrown as { diagnostic: EngineDiagnostic }).diagnostic;
  }
  return { message: thrown instanceof Error ? thrown.message : String(thrown) };
}

/**
 * Read the text view back. Blank lines are skipped. `produced` is `producedSignals`' list, or
 * null when the sheet does not compile yet; with null, a signal is not checked against it.
 */
export function parseMeasurementsText(
  engine: Engine,
  text: string,
  produced: readonly string[] | null,
): ParsedMeasurements {
  const entries: Measurement[] = [];
  const errors: MeasurementTextError[] = [];
  const producedJson = produced ? JSON.stringify(produced) : null;
  const names = new Set<string>();
  text.split("\n").forEach((raw, index) => {
    const line = raw.trim();
    if (line === "") return;
    try {
      const entry = JSON.parse(engine.measurementFromText(line, producedJson)) as Measurement;
      if (names.has(entry.name)) {
        errors.push({
          line: index + 1,
          column: raw.indexOf(entry.name) + 1,
          message: `a measurement named '${entry.name}' is already on an earlier line. Give each measurement its own name.`,
          code: "duplicate-measurement",
        });
        return;
      }
      names.add(entry.name);
      entries.push(entry);
    } catch (thrown) {
      const diagnostic = diagnosticOf(thrown);
      const column = diagnostic.fields?.column;
      errors.push({
        line: index + 1,
        // The engine counts from the trimmed line's start; the view counts from the raw line's.
        column: typeof column === "number" ? column + (raw.length - raw.trimStart().length) : null,
        message: [diagnostic.message, diagnostic.hint].filter(Boolean).join(". "),
        code: diagnostic.code ?? null,
      });
    }
  });
  return { entries, errors };
}

/**
 * The signals a measurement on this model may read, or null when the sheet does not compile
 * (the picker then takes any text, and the compile at Run says what is wrong).
 */
export function producedSignalsOf(engine: Engine, model: unknown): string[] | null {
  try {
    return JSON.parse(engine.producedSignals(JSON.stringify(model), "general-simulator"));
  } catch {
    return null;
  }
}

/** A name no row has yet: m1, m2, ... */
export function freshMeasurementName(entries: readonly Measurement[]): string {
  const taken = new Set(entries.map((entry) => entry.name));
  for (let n = 1; ; n += 1) {
    const name = `m${n}`;
    if (!taken.has(name)) return name;
  }
}
