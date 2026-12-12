/**
 * Naming a node carries the sheet's references to it along (#538).
 *
 * The owner named the DAB's output wire `Vout`; the node became `V(Vout)`, and the next Run
 * refused the sheet, because its measurement `vout_avg` still read `V(n_cout_p)`, the name the
 * compiler had generated for that node before it had one. A measurement or a rule names a
 * node the way the engine does (that is what the user picked from the list of produced
 * signals, and what the netlist card carries), so a rename has to rewrite those names in the
 * same edit, and clearing a name has to map them back to the generated one.
 *
 * Why rewrite names rather than store a reference by identity (a pin such as `cout.p`): the
 * measurement and rule fields are the engine's own `.measure`/`.rule` fields, passed through
 * to the card as written, and readable as written. Storing a pin would make every one of them
 * unreadable in the file and in the netlist, and need a translation in the compiler for every
 * field of every measurement type. The rename is the one edit the editor makes that changes a
 * node's name, so following it there keeps the names right without changing the format.
 */
import type { Simulation } from "../../model/types";

type Entry = Record<string, unknown>;

/** A node reference inside a field: `V(a)`, `V(a,b)`, any case, any spaces. */
const VOLTAGE_CALL = /\b([Vv])\(\s*([^()]*?)\s*\)/g;

/** `text` with node `from` renamed `to` wherever it is a node in a `V(...)`. */
export function renameInExpression(text: string, from: string, to: string): string {
  return text.replace(VOLTAGE_CALL, (whole, v: string, args: string) => {
    const nodes = args.split(",").map((node) => node.trim());
    if (!nodes.includes(from)) return whole;
    return `${v}(${nodes.map((node) => (node === from ? to : node)).join(",")})`;
  });
}

function renameValue<T>(value: T, from: string, to: string): T {
  if (typeof value === "string") {
    // A field that is the node's name and nothing else is a node field (a rule's `node`, say).
    if (value === from) return to as T;
    return renameInExpression(value, from, to) as T;
  }
  if (Array.isArray(value)) return value.map((item) => renameValue(item, from, to)) as T;
  return value;
}

/** Rename `from` to `to` in every field but the entry's own `name` and `type`. Returns the count. */
function renameEntries(entries: readonly object[] | undefined, from: string, to: string) {
  let changed = 0;
  for (const entry of entries ?? []) {
    const record = entry as Entry;
    for (const [field, value] of Object.entries(record)) {
      if (field === "name" || field === "type") continue;
      const next = renameValue(value, from, to);
      if (JSON.stringify(next) !== JSON.stringify(value)) {
        record[field] = next;
        changed += 1;
      }
    }
  }
  return changed;
}

/**
 * Rename node `from` to `to` in the sheet's measurements and rules. Returns how many fields
 * changed, so the caller can say so.
 */
export function renameNodeReferences(
  simulation: Pick<Simulation, "measurements" | "rules"> | null | undefined,
  from: string,
  to: string,
): number {
  if (!simulation || from === to || from === "" || to === "") return 0;
  return (
    renameEntries(simulation.measurements, from, to) + renameEntries(simulation.rules, from, to)
  );
}

/** The compile's map of a net: its name, and the ports on it. */
export interface NetOfPorts {
  net: string;
  ports: Array<{ blocks: string[]; port: string }>;
}

/** The name the compile gave the node that `end` sits on, or null when it named none. */
export function netAt(
  nets: readonly NetOfPorts[] | undefined,
  end: { block: string; port: string },
): string | null {
  for (const net of nets ?? []) {
    if (net.ports.some((port) => port.port === end.port && port.blocks.includes(end.block))) {
      return net.net;
    }
  }
  return null;
}

/**
 * What a stale node reference most likely means now (#538): the reference `V(old)` to a node the
 * sheet no longer produces, mapped to a produced signal.
 *
 * A generated name says which pin it came from (`n_<block>_<port>`), so when that pin is still
 * on the sheet the answer is exact: whatever its node is called now. Otherwise the produced
 * signal of the same kind (`V(` or `I(`) nearest by edit distance.
 */
export function staleReferenceFix(
  reference: string,
  produced: readonly string[],
  nets: readonly NetOfPorts[] | undefined,
): string | null {
  const call = /^([VvIi])\((.*)\)$/.exec(reference.trim());
  if (!call) return null;
  const [, kind = "V", inner = ""] = call;
  const generated = /^n_(.+)_([^_]+)$/.exec(inner);
  if (generated && kind.toUpperCase() === "V") {
    const now = netAt(nets, { block: generated[1] as string, port: generated[2] as string });
    if (now && now !== inner) {
      const fix = `V(${now})`;
      if (produced.includes(fix)) return fix;
    }
  }
  const sameKind = produced.filter((name) =>
    name.toUpperCase().startsWith(`${kind.toUpperCase()}(`),
  );
  let best: string | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const name of sameKind) {
    const distance = editDistance(name.toLowerCase(), reference.toLowerCase());
    if (distance < bestDistance) {
      best = name;
      bestDistance = distance;
    }
  }
  return best;
}

function editDistance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let previous = row[0] as number;
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const kept = row[j] as number;
      row[j] = Math.min(
        (row[j] as number) + 1,
        (row[j - 1] as number) + 1,
        previous + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
      previous = kept;
    }
  }
  return row[b.length] as number;
}
