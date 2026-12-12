/**
 * Naming a node from a wire (#501).
 *
 * The Label tool used to write `wire.label`, which the compiler never reads: it names a node from
 * `wire.net`. A wire labelled `vout` therefore still compiled to a generated name such as
 * `n_C1_p`, and the run's column was `V(n_C1_p)`. A node is one name, not one wire's, so naming
 * a wire names every wire of its node.
 *
 * The node is found the way gsim-core finds it (`compile/nets.rs`, `resolve_scope`): physical
 * wires are joined through the block ports they share. A signal wire has no node, so its label
 * stays a label.
 */
import type { Block, Wire } from "../../model/types";
import { isCausalDomain } from "./wire-color";

/** What the netlist keeps unchanged: gsim-core's `sanitize` is the identity on these. */
const NET_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

const GROUND_TYPES = new Set(["routing.ground"]);

function endpointKey(end: { block: string; port: string }): string {
  return `${end.block}\u0000${end.port}`;
}

/** Whether a wire joins a node: the acausal wires the compiler unions into nets. */
export function isNodeWire(wire: Wire): boolean {
  return !isCausalDomain(wire.kind);
}

/** The ids of every wire on the same node as `wireId`, itself included. */
export function wiresOfNode(wires: readonly Wire[], wireId: string): string[] {
  const start = wires.find((wire) => wire.id === wireId);
  if (!start || !isNodeWire(start)) return start ? [start.id] : [];
  const physical = wires.filter(isNodeWire);
  const byEndpoint = new Map<string, Wire[]>();
  for (const wire of physical) {
    for (const end of [wire.from, wire.to]) {
      const key = endpointKey(end);
      byEndpoint.set(key, [...(byEndpoint.get(key) ?? []), wire]);
    }
  }
  const seen = new Set<string>([start.id]);
  const queue: Wire[] = [start];
  while (queue.length > 0) {
    const wire = queue.pop() as Wire;
    for (const end of [wire.from, wire.to]) {
      for (const next of byEndpoint.get(endpointKey(end)) ?? []) {
        if (!seen.has(next.id)) {
          seen.add(next.id);
          queue.push(next);
        }
      }
    }
  }
  return physical.filter((wire) => seen.has(wire.id)).map((wire) => wire.id);
}

/**
 * Why `name` cannot name the node of `wireId`, or null when it can.
 *
 * An empty name is accepted: it clears the node's name and the compiler goes back to the
 * generated one.
 */
export function netNameRefusal(
  name: string,
  wireId: string,
  wires: readonly Wire[],
  blocks: readonly Block[],
): string | null {
  if (name === "") return null;
  const node = new Set(wiresOfNode(wires, wireId));
  const blockType = new Map(blocks.map((block) => [block.id, block.type]));
  const isGround = wires.some(
    (wire) =>
      node.has(wire.id) &&
      [wire.from, wire.to].some((end) => GROUND_TYPES.has(blockType.get(end.block) ?? "")),
  );
  if (isGround) {
    return "This node is ground: the netlist always calls it 0, so it takes no other name.";
  }
  if (name === "0" || name.toLowerCase() === "gnd") {
    return `"${name}" is ground's name. Connect a ground block to make a node ground.`;
  }
  if (!NET_NAME.test(name)) {
    return `"${name}" cannot be a node name: use letters, digits and _ only, starting with a letter or _.`;
  }
  const taken = wires.find(
    (wire) => !node.has(wire.id) && isNodeWire(wire) && wire.net !== null && wire.net === name,
  );
  if (taken) {
    return `Another node is already named "${name}". Two nodes cannot share a name; wire them together to make them one node.`;
  }
  return null;
}

/**
 * Name the node of `wireId`. Every wire on it gets `net`; the clicked wire shows the name, and
 * the node's other wires drop any label they showed, which could only be a stale name now.
 */
export function nameNode(wires: Wire[], wireId: string, name: string): void {
  const node = new Set(wiresOfNode(wires, wireId));
  const value = name === "" ? null : name;
  for (const wire of wires) {
    if (!node.has(wire.id)) continue;
    wire.label = wire.id === wireId ? value : null;
    if (isNodeWire(wire)) wire.net = value;
  }
}

/**
 * Documents written before #501 carry a wire's name only in `label`. Carry it into `net`
 * where the compiler reads it, when it is a name the netlist keeps and nothing else on the
 * sheet already holds it. Returns how many wires changed.
 */
export function migrateLabelsToNets(wires: Wire[]): number {
  let changed = 0;
  for (const wire of wires) {
    if (!isNodeWire(wire) || wire.net !== null || !wire.label) continue;
    const name = wire.label.trim();
    if (!NET_NAME.test(name) || name === "0" || name.toLowerCase() === "gnd") continue;
    wire.net = name;
    changed += 1;
  }
  return changed;
}
