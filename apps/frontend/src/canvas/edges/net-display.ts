/**
 * Every node's name, as the sheet shows it (#532).
 *
 * A node the user named (the Label tool, or a double-click on one of its wires) shows that
 * name: it is the name the netlist and the run use. A node nobody named still has one in the
 * netlist, the compiler's generated `n_cout_p`, which is the block's id and the port's and is
 * nowhere on the drawing. The sheet shows it instead in the drawing's own words, the part and
 * pin it is on: `C1.p`. The part is the reference designator drawn beside the symbol and the
 * pin the port's name, so it can be found by looking; it stays the same from run to run while
 * the wiring does; and two nodes can never share it, because one pin is on one node.
 *
 * Which pin, when several meet: the one a reader thinks of the node by. A load or an output
 * capacitor names an output, a source names an input, before an inductor, a diode or a switch,
 * whose pins sit on every node of a converter.
 */
import type { Block, Wire } from "../../model/types";
import { isNodeWire, wiresOfNode } from "./net-name";

/** What one wire carries for its node: shown on that wire only, once per node. */
export interface NetTag {
  text: string;
  /** True when nobody named the node and the text is its part-and-pin name. */
  auto: boolean;
}

const GROUND_TYPES = new Set(["routing.ground"]);

/** Lower is the pin a node is named after first. */
function pinRank(type: string): number {
  const t = type.toLowerCase();
  // A signal-controlled source is a gate drive's or a model's, not the circuit's input: its pins
  // sit on a switch's gate and source, which are not what a reader calls those nodes.
  if (t === "source.voltage.signal" || t === "source.current.signal") return 7;
  if (t.includes("resistor")) return 0;
  if (t.includes("capacitor")) return 1;
  if (t.includes("source.voltage") || t.includes("source.current")) return 2;
  if (t.includes("inductor")) return 3;
  if (t.includes("transformer")) return 4;
  if (t.includes("diode")) return 5;
  if (t.includes("switch") || t.includes("mosfet") || t.includes("igbt")) return 6;
  return 7;
}

/**
 * The part-and-pin name of one pin: `C1.p`. `null` for a pin with no drawn designator, which
 * cannot be found by looking and so names nothing.
 */
export function pinDisplayName(
  end: { block: string; port: string },
  designators: ReadonlyMap<string, string>,
): string | null {
  const designator = designators.get(end.block);
  return designator ? `${designator}.${end.port}` : null;
}

/**
 * The part-and-pin name a node is shown by, from the pins on it: the best-ranked part, then the
 * designator in reading order, then the port. `null` when no pin on it has a designator.
 */
export function nodeDisplayName(
  pins: ReadonlyArray<{ block: string; port: string }>,
  blocks: readonly Block[],
  designators: ReadonlyMap<string, string>,
): string | null {
  const typeOf = new Map(blocks.map((block) => [block.id, block.type]));
  let best: { rank: number; name: string } | null = null;
  for (const pin of pins) {
    const type = typeOf.get(pin.block);
    if (!type || type === "routing.junction") continue;
    const name = pinDisplayName(pin, designators);
    if (!name) continue;
    const rank = pinRank(type);
    if (
      !best ||
      rank < best.rank ||
      (rank === best.rank && name.localeCompare(best.name, undefined, { numeric: true }) < 0)
    ) {
      best = { rank, name };
    }
  }
  return best?.name ?? null;
}

/**
 * The tag each node shows, keyed by the wire it is drawn on.
 *
 * Named nodes always; unnamed ones only with `auto`, which the canvas turns on with the "Net
 * names" toggle and after a run. Ground is never tagged: its name is the symbol. The tag sits on
 * the wire that already shows the node's name, else on the node's longest wire.
 */
export function netTags(
  wires: readonly Wire[],
  blocks: readonly Block[],
  designators: ReadonlyMap<string, string>,
  options: { auto: boolean; lengthOf?: (wire: Wire) => number },
): Map<string, NetTag> {
  const tags = new Map<string, NetTag>();
  const typeOf = new Map(blocks.map((block) => [block.id, block.type]));
  const seen = new Set<string>();
  for (const wire of wires) {
    if (seen.has(wire.id) || !isNodeWire(wire)) continue;
    const ids = new Set(wiresOfNode(wires, wire.id));
    for (const id of ids) seen.add(id);
    const node = wires.filter((candidate) => ids.has(candidate.id));
    const pins = node.flatMap((candidate) => [candidate.from, candidate.to]);
    if (pins.some((pin) => GROUND_TYPES.has(typeOf.get(pin.block) ?? ""))) continue;

    const named = node.find((candidate) => candidate.net)?.net ?? null;
    const text = named ?? (options.auto ? nodeDisplayName(pins, blocks, designators) : null);
    if (!text) continue;

    const lengthOf = options.lengthOf ?? (() => 0);
    const carrier =
      node.find((candidate) => named !== null && candidate.label === named) ??
      node.reduce((longest, candidate) =>
        lengthOf(candidate) > lengthOf(longest) ? candidate : longest,
      );
    tags.set(carrier.id, { text, auto: named === null });
  }
  return tags;
}
