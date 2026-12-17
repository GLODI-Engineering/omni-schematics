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

/** The signal a card measures, as the deck spells it. */
function signalOf(card: MeasureCard): string {
  return card.fields.out ?? card.fields.trig ?? card.fields.targ ?? "";
}

/**
 * What the run knows about its signals (#594): the unit the result container gives each one, and
 * the drawn label (`Am1.i`) the schematic gives it. Both keyed by the engine name in lower case.
 */
export interface SignalContext {
  units?: ReadonlyMap<string, string>;
  labels?: Readonly<Record<string, string>>;
}

/**
 * The unit of the signal a card measures. The run's container says it for every signal it
 * carries, a block's output included (a current sensor's `am_i` is `A`), so it is asked first.
 * A deck read without its container falls back to the netlist's own grammar: `V(...)` is a
 * voltage and `I(...)` a current whatever the node or branch.
 */
function signalUnit(card: MeasureCard, context: SignalContext): string {
  const out = signalOf(card);
  const known = context.units?.get(out.toLowerCase());
  if (known) return known;
  if (/^V\(/i.test(out)) return "V";
  if (/^I\(/i.test(out)) return "A";
  return "";
}

/**
 * What a comparison type's number is (#109), said beside it, because "0.0047" alone is not a
 * measurement. `err1`/`err2` are relative, so they have no unit; `error` is a norm of the
 * difference, in the signal's own unit, and its `norm=` is `l2` when left out.
 */
function normOf(card: MeasureCard): string | undefined {
  if (card.type === "err1") return "mean relative error";
  if (card.type === "err2") return "RMS relative error";
  if (card.type !== "error") return undefined;
  const norm = (card.fields.norm ?? "l2").toLowerCase();
  if (norm === "l1") return "L1 norm of the difference";
  if (norm === "infnorm") return "infinity norm of the difference";
  return "L2 norm of the difference";
}

/** Types whose result is a ratio, with no unit, whatever they measure. */
const RELATIVE_TYPES = new Set(["err1", "err2"]);

/** Types whose result is a time, in seconds, whatever they measure. */
const TIME_TYPES = new Set(["max_at", "min_at", "when", "trig_targ", "on_time", "off_time"]);

function unitOf(key: string, card: MeasureCard | undefined, context: SignalContext): string {
  if (!card) return "";
  const suffix = key === card.name ? "" : key.slice(card.name.length + 1);
  if (suffix.endsWith("phase_deg")) return "deg";
  if (suffix.endsWith("percent")) return "%";
  if (TIME_TYPES.has(card.type)) return "s";
  if (RELATIVE_TYPES.has(card.type)) return "";
  if (card.type === "freq") return "Hz";
  const unit = signalUnit(card, context);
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

/** The rows the editor shows: every `.log` result with its signal, unit and window. */
export function readMeasurements(
  netlist: string,
  log: string,
  context: SignalContext = {},
): RunMeasurementResult[] {
  const cards = measureCards(netlist);
  return logResults(log).map(({ name, value }) => {
    const card = cardFor(name, cards);
    const signal = card ? signalOf(card) : "";
    const signalLabel = signal === "" ? undefined : context.labels?.[signal.toLowerCase()];
    const reference = card?.fields.ref;
    const referenceLabel =
      reference === undefined ? undefined : context.labels?.[reference.toLowerCase()];
    const norm = card ? normOf(card) : undefined;
    return {
      name,
      value,
      unit: unitOf(name, card, context),
      window: windowOf(card),
      ...(card ? { type: card.type } : {}),
      ...(signal === "" ? {} : { signal }),
      ...(signalLabel && signalLabel !== signal ? { signalLabel } : {}),
      // #109: the pair a comparison was computed from, and which norm it is.
      ...(reference === undefined ? {} : { reference }),
      ...(referenceLabel && referenceLabel !== reference ? { referenceLabel } : {}),
      ...(norm === undefined ? {} : { norm }),
    };
  });
}
