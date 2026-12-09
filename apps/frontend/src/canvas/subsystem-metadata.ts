/**
 * The symbol of a grouped (virtual) subsystem, drawn from the block itself.
 *
 * `hierarchy.subsystem.virtual` has a catalogue entry since gsim-core#191, but the entry
 * declares **no ports**: a subsystem's ports are whatever `hierarchy.inport` /
 * `hierarchy.outport` blocks its body holds, so they are per instance and live in
 * `block.subsystem.ports`. Drawn from the catalogue alone, the block is a box no wire can reach
 * from outside -- and the wires `group-blocks.ts` re-pointed at it vanish from the sheet, because
 * they name ports the symbol does not have.
 *
 * So, as for a subcircuit instance (`synthesizeSubcktMetadata`), a `BlockMetadata` is built
 * per instance: the catalogue entry's identity and artwork, with the body's declared ports on
 * it. `direction` picks the side -- an inport on the left, an outport on the right, which is
 * where the group's own boundary blocks sit inside it -- and `kind` the port's domain, so the
 * marker and the wire colour are the ones the inner endpoint has.
 *
 * Every port offset and the box height are multiples of 20 symbol units, so with
 * `SYMBOL_SCALE = 2` each terminal lands on a grid intersection (schematic-rendering-spec §1).
 */

import type { Block, BlockMetadata, PortKindDomain, SubsystemPort } from "../model/types";

export const VIRTUAL_SUBSYSTEM_TYPE = "hierarchy.subsystem.virtual";

/** Pitch between two ports on one side, in symbol units (40 px on screen). */
const PORT_PITCH = 20;
/** Body width in symbol units: room for "Subsystem" or a short name inside the box. */
const WIDTH = 80;
/** Smallest body height, so a one-port side still reads as a part, not a stub. */
const MIN_HEIGHT = 40;

export function isVirtualSubsystem(block: Pick<Block, "type">): boolean {
  return block.type === VIRTUAL_SUBSYSTEM_TYPE;
}

/** Keyed by the port list: the store clones blocks on every edit, so identity is not stable. */
const cache = new Map<string, BlockMetadata>();

/**
 * Build the symbol for one subsystem block. `base` is the catalogue entry; without one (an
 * older bundle) a plain box stands in, because ports are what make the block usable and they
 * come from the document, not from the catalogue.
 */
export function synthesizeSubsystemMetadata(
  ports: readonly SubsystemPort[],
  base: BlockMetadata | undefined,
): BlockMetadata {
  const signature = `${base ? "c" : "-"}|${ports
    .map((port) => `${port.id}:${port.direction}:${port.kind}`)
    .join("|")}`;
  const cached = cache.get(signature);
  if (cached) return cached;

  const inputs = ports.filter((port) => port.direction === "in");
  const outputs = ports.filter((port) => port.direction !== "in");
  const height = Math.max(MIN_HEIGHT, (Math.max(inputs.length, outputs.length) + 1) * PORT_PITCH);

  // Centred on the side, still on the pitch: a side with fewer ports than the other starts
  // lower, by whole pitches only, so its terminals stay on grid.
  const side = (subset: SubsystemPort[], name: "left" | "right") => {
    const slots = height / PORT_PITCH - 1;
    const first = Math.floor((slots - subset.length) / 2) + 1;
    return subset.map((port, index) => ({
      id: port.id,
      label: port.id,
      kind: { domain: port.kind as PortKindDomain },
      side: name,
      offset: (first + index) * PORT_PITCH,
    }));
  };

  const metadata: BlockMetadata = {
    ...(base ?? {
      name: VIRTUAL_SUBSYSTEM_TYPE,
      label: "Subsystem",
      version: 1,
      category: "subsystems",
      description: "Virtual subsystem",
      paradigm: "hierarchy",
      domain: "signal",
      fidelities: [],
      params: [],
      behavior: {
        causality: "causal",
        domain: "mixed",
        state_count: 0,
        equation_template: VIRTUAL_SUBSYSTEM_TYPE,
      },
    }),
    ports: { inputs: side(inputs, "left"), outputs: side(outputs, "right") },
    symbol: {
      ...(base?.symbol ?? { shape: "rect", text: "Subsystem" }),
      bbox: [WIDTH, height],
    },
  } as BlockMetadata;

  cache.set(signature, metadata);
  return metadata;
}
