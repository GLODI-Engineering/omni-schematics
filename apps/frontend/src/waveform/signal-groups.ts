/**
 * The signal list's groups and its search (#531).
 *
 * A run of a converter lists forty-odd names in one alphabetical column, voltages, currents and
 * control signals mixed. The list is grouped by what a signal is, read from the engine's name
 * (the netlist's own convention, so it holds for any sheet):
 *
 * - `V(...)` is a node voltage, `I(...)` a branch current, `P(...)` a power;
 * - anything else is a signal: a signal block's output, a measured quantity.
 *
 * Inside a group the signals are sorted by what the list shows, the drawing's name
 * (`results/signal-labels.ts`), so `V(C1.p)` sits beside `V(C1.n)` rather than where the
 * engine's `V(n_c1_p)` would put it.
 *
 * The search matches either name, case-insensitively, anywhere in it: someone looking for the
 * output types `out`, someone reading the netlist types `n_cout`.
 */
import { labelOf } from "../results/signal-labels";

export type SignalGroupKind = "voltage" | "current" | "power" | "signal";

export interface SignalGroup {
  kind: SignalGroupKind;
  title: string;
  /** Engine names, in display order. */
  signals: string[];
}

const ORDER: ReadonlyArray<{ kind: SignalGroupKind; title: string }> = [
  { kind: "voltage", title: "Voltages" },
  { kind: "current", title: "Currents" },
  { kind: "power", title: "Power" },
  { kind: "signal", title: "Signals" },
];

/** What a signal is, from its engine name. */
export function signalKind(name: string): SignalGroupKind {
  const head = /^([vip])\(/i.exec(name)?.[1]?.toLowerCase();
  if (head === "v") return "voltage";
  if (head === "i") return "current";
  if (head === "p") return "power";
  return "signal";
}

/** Does `name` (or its label) match the search `query`? An empty query matches everything. */
export function matchesQuery(name: string, label: string, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return name.toLowerCase().includes(needle) || label.toLowerCase().includes(needle);
}

/**
 * The non-empty groups for `names`, in the fixed order Voltages, Currents, Power, Signals,
 * filtered by `query`.
 */
export function groupSignals(
  names: Iterable<string>,
  labels: Readonly<Record<string, string>> | undefined,
  query = "",
): SignalGroup[] {
  const buckets = new Map<SignalGroupKind, Array<{ name: string; label: string }>>();
  for (const name of names) {
    const label = labelOf(labels, name);
    if (!matchesQuery(name, label, query)) continue;
    const kind = signalKind(name);
    const bucket = buckets.get(kind);
    if (bucket) bucket.push({ name, label });
    else buckets.set(kind, [{ name, label }]);
  }
  const groups: SignalGroup[] = [];
  for (const { kind, title } of ORDER) {
    const bucket = buckets.get(kind);
    if (!bucket?.length) continue;
    bucket.sort(
      (a, b) =>
        a.label.localeCompare(b.label, undefined, { numeric: true, sensitivity: "base" }) ||
        a.name.localeCompare(b.name),
    );
    groups.push({ kind, title, signals: bucket.map((entry) => entry.name) });
  }
  return groups;
}
