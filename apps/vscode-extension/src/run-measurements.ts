/**
 * A run's measurement results (#492).
 *
 * The engine evaluates every `kind=measure` card over the finished trace and writes the results to
 * `<netlist stem>.log`, one `NAME = value` line each, whatever `--format` is. The editor never
 * read that file, so the numbers a measurement exists to produce reached no one who had not gone
 * looking in the run directory.
 *
 * The `.log` holds names and values only. The unit and the window come from the card that asked
 * for the result, which is in the deck this run wrote beside it, so both an imported netlist's
 * cards and a sheet's `simulation.measurements` are read the same way.
 */

import type { RunMeasurementResult } from "@gensim/webview-protocol";

/** The fields of one `NAME kind=measure ...` card that say what its results mean. */
export interface MeasureCard {
  name: string;
  type: string;
  fields: Record<string, string>;
}

/** Every `kind=measure` card in a deck, by name. */
export function measureCards(netlist: string): Map<string, MeasureCard> {
  const cards = new Map<string, MeasureCard>();
  for (const raw of netlist.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("*")) continue;
    const [name, ...rest] = line.split(/\s+/);
    if (!name) continue;
    const fields: Record<string, string> = {};
    for (const token of rest) {
      const eq = token.indexOf("=");
      if (eq > 0) fields[token.slice(0, eq).toLowerCase()] = token.slice(eq + 1);
    }
    if (fields.kind?.toLowerCase() !== "measure") continue;
    cards.set(name, { name, type: (fields.type ?? "").toLowerCase(), fields });
  }
  return cards;
}

/** `NAME = value` lines, in file order. A line that is not one is skipped, not guessed at. */
export function logResults(log: string): Array<{ name: string; value: number | null }> {
  const out: Array<{ name: string; value: number | null }> = [];
  for (const raw of log.split(/\r?\n/)) {
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(\S+)\s*$/.exec(raw);
    if (!match) continue;
    const value = Number(match[2]);
    if (Number.isNaN(value) && !/^[-+]?(nan|inf)$/i.test(match[2] ?? "")) continue;
    out.push({ name: match[1] as string, value: Number.isFinite(value) ? value : null });
  }
  return out;
}

/** The card a `.log` key belongs to: its own name, or the longest `NAME_` prefix. */
function cardFor(key: string, cards: Map<string, MeasureCard>): MeasureCard | undefined {
  const exact = cards.get(key);
  if (exact) return exact;
  let best: MeasureCard | undefined;
  for (const card of cards.values()) {
    if (key.startsWith(`${card.name}_`) && (!best || card.name.length > best.name.length)) {
      best = card;
    }
  }
  return best;
}

/** The unit of the signal a card measures: volts for `V(...)`, amperes for `I(...)`. */
function signalUnit(card: MeasureCard): string {
  const out = card.fields.out ?? card.fields.trig ?? card.fields.targ ?? "";
  if (/^V\(/i.test(out)) return "V";
  if (/^I\(/i.test(out)) return "A";
  return "";
}

/** Types whose result is a time, in seconds, whatever they measure. */
const TIME_TYPES = new Set(["max_at", "min_at", "when", "trig_targ", "on_time", "off_time"]);

function unitOf(key: string, card: MeasureCard | undefined): string {
  if (!card) return "";
  const suffix = key === card.name ? "" : key.slice(card.name.length + 1);
  if (suffix.endsWith("phase_deg")) return "deg";
  if (suffix.endsWith("percent")) return "%";
  if (TIME_TYPES.has(card.type)) return "s";
  if (card.type === "freq") return "Hz";
  const unit = signalUnit(card);
  if (card.type === "integ") return unit === "" ? "s" : `${unit}·s`;
  if (card.type === "deriv") return unit === "" ? "1/s" : `${unit}/s`;
  return unit;
}

function windowOf(card: MeasureCard | undefined): string {
  if (!card) return "";
  const { from, to, at } = card.fields;
  if (at !== undefined) return `at ${at} s`;
  if (from !== undefined && to !== undefined) return `${from} s to ${to} s`;
  if (from !== undefined) return `from ${from} s`;
  if (to !== undefined) return `to ${to} s`;
  return "whole run";
}

/** The rows the editor shows: every `.log` result with its unit and window. */
export function readMeasurements(netlist: string, log: string): RunMeasurementResult[] {
  const cards = measureCards(netlist);
  return logResults(log).map(({ name, value }) => {
    const card = cardFor(name, cards);
    return {
      name,
      value,
      unit: unitOf(name, card),
      window: windowOf(card),
      ...(card ? { type: card.type } : {}),
    };
  });
}
