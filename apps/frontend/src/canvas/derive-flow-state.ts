import type { Edge, Node } from "reactflow";

import { deriveDisplayLabels } from "../library/refdes";
import type { BlockMetadata } from "../model/types";
import type { Block, Wire } from "../model/types";
import { useLibraryStore } from "../store";
import type { NetTag } from "./edges/net-display";
import type { WireEnds, WireTips } from "./edges/wire-path";
import { placeLabels } from "./label-placement";
import { activeSubcktDefsFromStore } from "./model-mutation";
import type { PortSide } from "./nodes/Port";
import { SYMBOL_SCALE } from "./nodes/port-hit-test";
import { resolveBlockBbox } from "./nodes/resolve-ports";
import { resolveBlockMetadata } from "./subckt-metadata";

export { deriveDisplayLabels };

export interface FlowBlockData {
  block: Block;
  metadata: BlockMetadata | null;
  /**
   * What the symbol prints above itself: the author's own label when there is
   * one, otherwise a derived reference designator. See `deriveDisplayLabels`.
   */
  displayLabel?: string;
  /** #151: the face the labels go on, when the routed wires cover the default one. */
  labelSide?: PortSide;
}

function labelForBlock(block: Block, metadata: BlockMetadata | null): string {
  if (!metadata) {
    return block.type;
  }
  const symbolText = metadata.symbol.text;
  if (!symbolText) {
    return metadata.label;
  }
  return symbolText.replace(/\{([a-z][a-z0-9_]*)\}/gi, (_, name: string) =>
    String(block.params[name] ?? `{${name}}`),
  );
}

export function deriveFlowNodes(
  blocks: Block[],
  wires: readonly Wire[] = [],
  grid = 20,
): Array<Node<FlowBlockData>> {
  const catalog = useLibraryStore.getState().catalog;
  const subcktDefs = activeSubcktDefsFromStore();
  const displayLabels = deriveDisplayLabels(blocks);
  // #151: labels placed after routing, on a face the drawn wires leave clear.
  const labelSides =
    wires.length > 0
      ? placeLabels(
          { blocks, wires: [...wires], grid },
          (block) => resolveBlockMetadata(block, catalog, subcktDefs),
          displayLabels,
        )
      : new Map<string, PortSide>();
  return blocks.map((block) => {
    const metadata = resolveBlockMetadata(block, catalog, subcktDefs);
    const baseBbox: [number, number] =
      block.type === "routing.junction"
        ? [1, 1]
        : metadata
          ? resolveBlockBbox(metadata, block.params)
          : [96, 48];
    const bbox: [number, number] =
      block.rotation === 90 || block.rotation === 270 ? [baseBbox[1], baseBbox[0]] : baseBbox;
    return {
      id: block.id,
      type: "block",
      position: { x: block.position[0], y: block.position[1] },
      data: {
        block,
        metadata,
        displayLabel: displayLabels.get(block.id),
        ...(block.label_pin
          ? { labelSide: block.label_pin.side }
          : labelSides.has(block.id)
            ? { labelSide: labelSides.get(block.id) }
            : {}),
      },
      draggable: true,
      selectable: true,
      style: {
        width: bbox[0] * SYMBOL_SCALE,
        height: bbox[1] * SYMBOL_SCALE,
        border: "0",
        background: "transparent",
      },
      ariaLabel:
        block.type === "routing.junction"
          ? "wire junction"
          : `${metadata?.label ?? block.type}: ${labelForBlock(block, metadata)}`,
    };
  });
}

export function deriveFlowEdges(
  wires: Wire[],
  hops?: Map<string, Array<{ at: [number, number] }>>,
  ends?: Map<string, WireEnds>,
  tips?: Map<string, WireTips>,
  netTags?: Map<string, NetTag>,
): Edge[] {
  return wires.map((wire) => ({
    id: wire.id,
    source: wire.from.block,
    target: wire.to.block,
    sourceHandle: wire.from.port,
    targetHandle: wire.to.port,
    type: "wire",
    animated: false,
    selectable: true,
    deletable: false,
    data: {
      wire,
      hops: hops?.get(wire.id) ?? [],
      ends: ends?.get(wire.id),
      tips: tips?.get(wire.id),
      netTag: netTags?.get(wire.id),
    },
    label: wire.pinned ? "pinned" : undefined,
  }));
}
