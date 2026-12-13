/**
 * Where a run's signal is on the drawing (#531, click-to-locate).
 *
 * The inverse of the probe's resolution (`canvas/probe-resolve.ts`): there a wire or a part
 * becomes a signal name, here a signal name becomes the wires and parts to show. The compile's
 * map (provenance) is the bridge both ways:
 *
 * - `V(net)` is a node: every wire of it. Found through the map's `nets`, which list the drawn
 *   pins the node joins, or, for a node the user named, through the wires carrying that name.
 * - `I(element)` and `P(element)` are a part: the block the map says the card came from.
 * - anything else is a signal block's output, `gate` or `gate_drive.u`: the block before the
 *   first dot, or the block whose card has that name.
 *
 * Only the top level: a node inside a subsystem reaches the netlist under a prefixed name, and
 * its part is not on the sheet the user is looking at. Pure; `null` when the sheet has nothing
 * by that name, which the caller says in words.
 */
import type { RunProvenance } from "@gensim/webview-protocol";

import { isNodeWire, wiresOfNode } from "../canvas/edges/net-name";
import type { Model } from "../model/types";

export interface Located {
  /** Parts to select: a current's part, a signal's block. Empty for a node. */
  blocks: string[];
  /** Wires to select: a node's wires. */
  wires: string[];
  /** Everything to bring into view: the selection and, for a node, the parts on its pins. */
  frame: string[];
}

const pinKey = (block: string, port: string) => `${block}\u0000${port}`;

function locateNode(
  model: Pick<Model, "blocks" | "wires">,
  provenance: RunProvenance | null | undefined,
  net: string,
): Located | null {
  const lower = net.toLowerCase();
  const pins = new Set<string>();
  const entry = (provenance?.nets ?? []).find((candidate) => candidate.net.toLowerCase() === lower);
  for (const port of entry?.ports ?? []) {
    if (port.blocks.length === 1) pins.add(pinKey(port.blocks[0] as string, port.port));
  }
  const seeds = model.wires.filter(
    (wire) =>
      isNodeWire(wire) &&
      (wire.net?.toLowerCase() === lower ||
        pins.has(pinKey(wire.from.block, wire.from.port)) ||
        pins.has(pinKey(wire.to.block, wire.to.port))),
  );
  if (seeds.length === 0) return null;
  const wires = new Set<string>();
  for (const seed of seeds) {
    for (const id of wiresOfNode(model.wires, seed.id)) wires.add(id);
  }
  const byId = new Map(model.wires.map((wire) => [wire.id, wire]));
  const parts = new Set<string>();
  for (const id of wires) {
    const wire = byId.get(id);
    if (wire) {
      parts.add(wire.from.block);
      parts.add(wire.to.block);
    }
  }
  return { blocks: [], wires: [...wires], frame: [...parts] };
}

function locateBlock(model: Pick<Model, "blocks">, id: string | undefined): Located | null {
  if (!id) return null;
  const lower = id.toLowerCase();
  const block = model.blocks.find((candidate) => candidate.id.toLowerCase() === lower);
  return block ? { blocks: [block.id], wires: [], frame: [block.id] } : null;
}

/** The top-level block whose card is named `element`, without case, as the netlist compares. */
function blockOfElement(
  provenance: RunProvenance | null | undefined,
  element: string,
): string | undefined {
  const lower = element.toLowerCase();
  return (provenance?.elements ?? []).find(
    (entry) => entry.element.toLowerCase() === lower && entry.blocks.length >= 1,
  )?.blocks[0];
}

export function locateSignal(
  model: Pick<Model, "blocks" | "wires">,
  provenance: RunProvenance | null | undefined,
  name: string,
): Located | null {
  const call = /^([vip])\((.+)\)$/i.exec(name.trim());
  if (call) {
    const [, head, inner] = call as unknown as [string, string, string];
    if (head.toLowerCase() === "v") return locateNode(model, provenance, inner);
    return locateBlock(model, blockOfElement(provenance, inner) ?? inner);
  }
  const bare = name.trim();
  return (
    locateBlock(model, blockOfElement(provenance, bare)) ??
    locateBlock(model, bare) ??
    locateBlock(model, bare.split(".")[0])
  );
}
