import type { Block, BlockMetadata } from "../../model/types";
import { getMetadataPortCenters } from "../nodes/port-hit-test";
import type { PinSide } from "./wire-path";

/**
 * Where every port a wire can end on is, keyed `block:port`, and which way each pin faces.
 *
 * A junction is a point: its one port, "node", is where it stands, and it faces no way. It was
 * left out, because it has no catalogue entry to read ports from, so every wire ending on a
 * junction had no ends: it took no part in the junction dots, the hops, or the snap of an
 * edge onto its model point (#536).
 */
export function wireEndTips(
  blocks: Block[],
  metadataFor: (block: Block) => BlockMetadata | null,
): { tips: Map<string, [number, number]>; sides: Map<string, PinSide> } {
  const tips = new Map<string, [number, number]>();
  const sides = new Map<string, PinSide>();
  for (const block of blocks) {
    if (block.type === "routing.junction") {
      tips.set(`${block.id}:node`, [block.position[0], block.position[1]]);
      continue;
    }
    const metadata = metadataFor(block);
    if (!metadata) continue;
    for (const port of getMetadataPortCenters(block, metadata)) {
      tips.set(`${block.id}:${port.id}`, [port.stubTip.x, port.stubTip.y]);
      sides.set(`${block.id}:${port.id}`, port.rotatedSide);
    }
  }
  return { tips, sides };
}
