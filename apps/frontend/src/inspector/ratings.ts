/**
 * What the inspector's Ratings section offers, read from the engine's manifest (#93).
 *
 * gsim-core#37 lets a block carry a `ratings` map (`i_max`, `i_sat`, `v_max` and the `hold` /
 * `on_violation` / `severity` modifiers), written onto its element card. Which of them a type
 * takes, and the closed sets of the two choices, are `capabilities().ratings` and
 * `types[].ratings`, copied into `engine-capabilities.json` by `gen-engine-catalog.mjs`. Nothing
 * here lists a field by hand: a type the manifest gives no ratings has no section.
 */
import capabilities from "../library/engine-capabilities.json";
import type { ParamValue } from "../model/types";
import { hasOperator, parseSpiceNumber } from "../netlist/spice-number";

export interface RatingsSpec {
  /** The fields this type takes, in the manifest's order. */
  fields: string[];
  /** Which of them are limits; the rest are modifiers of a limit. */
  limits: string[];
  /** The closed set `on_violation` takes. */
  onViolation: string[];
  /** The closed set `severity` takes. */
  severity: string[];
}

interface Manifest {
  ratings?: { limits?: string[]; on_violation?: string[]; severity?: string[] };
  types?: Array<{ type: string; ratings?: string[] }>;
}

const MANIFEST = capabilities as unknown as Manifest;

/** The fields a type takes, or `null` when the manifest gives it none. */
export function ratingsSpecFor(type: string): RatingsSpec | null {
  const fields = MANIFEST.types?.find((entry) => entry.type === type)?.ratings;
  if (!fields || fields.length === 0) return null;
  const limits = MANIFEST.ratings?.limits ?? [];
  return {
    fields: [...fields],
    limits: fields.filter((field) => limits.includes(field)),
    onViolation: [...(MANIFEST.ratings?.on_violation ?? [])],
    severity: [...(MANIFEST.ratings?.severity ?? [])],
  };
}

/** The fields picked from a closed set rather than typed. */
export function choicesFor(spec: RatingsSpec, field: string): string[] | null {
  if (field === "on_violation") return spec.onViolation;
  if (field === "severity") return spec.severity;
  return null;
}

/** A plain decimal number, which is stored as a number; everything else keeps its text. */
const PLAIN_NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

/**
 * What to store for a typed limit or `hold`, `undefined` to remove the field, or `null` to
 * refuse the edit.
 *
 * The netlist's number grammar (`60m`, `6e1`, `.5`), not coerced: `60m` is stored as the text
 * `60m`, which reaches the card as written, rather than as `0.06`. A plain decimal is stored as
 * the number it is. Arithmetic and parameter names are refused: a rating is a datasheet figure,
 * written on the card as one token.
 */
export function ratingValueFrom(raw: string): ParamValue | undefined | null {
  const text = raw.trim();
  if (text === "") return undefined;
  if (PLAIN_NUMBER.test(text)) return Number(text);
  if (hasOperator(text) || parseSpiceNumber(text) === null) return null;
  return text;
}

/**
 * The modifiers set with no limit beside them. The compiler refuses such a block, and
 * `on_violation=stop` alone reads exactly like a block that is guarded.
 */
export function orphanModifiers(
  ratings: Readonly<Record<string, ParamValue>> | undefined,
  spec: RatingsSpec,
): string[] {
  const set = Object.keys(ratings ?? {});
  if (set.some((field) => spec.limits.includes(field))) return [];
  return set.filter((field) => !spec.limits.includes(field));
}
