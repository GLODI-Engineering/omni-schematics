/**
 * A block's name and value placed clear of the wires (#151).
 *
 * The label used to go on the first face the block's own ports left free, whatever the router
 * then drew there, so a wire could run straight through `Transformer1` or the `2` of `D2`.
 * Placement now runs after routing: each face a label may go on is tried, best first, and the
 * first whose text clears every drawn wire and every other symbol wins. When no face is clear the
 * one with the fewest hits is kept, and `labelCrossings` reports what is still covered, so the
 * sheet metrics (and the gate that holds the examples to them) see it instead of a person having
 * to.
 *
 * A block whose label the author pinned (`label_pin`, #573) is left where it is: its face and
 * offset are the author's, and the placer only measures it, so a pin that covers a wire is still
 * counted in `labelCrossings`.
 *
 * The geometry is the canvas's own: wires as `drawnWires` draws them, label text as
 * `blockLabelPlan`/`labelBoxes` measure what `BlockSymbol` draws. Text width is estimated from
 * the font size, not measured, since this runs where there is no DOM; the estimate is on the
 * generous side.
 */
import type { Block, LabelPin, ModelDocument } from "../model/types";
import { getBlockBoundingBox } from "./geometry";
import {
  type LabelBox,
  blockLabelPlan,
  labelBoxes,
  labelSideCandidates,
} from "./nodes/BlockSymbol";
import type { PortSide } from "./nodes/Port";
import { type MetadataFor, drawnWires } from "./quality/sheet-metrics";

type ModelGraph = Pick<ModelDocument["model"], "blocks" | "wires" | "grid">;
type Point = [number, number];

/** A label's text that a wire, or another symbol, is drawn through. */
export interface LabelCrossing {
  block: string;
  text: string;
  /** The wire through it, or the symbol over it. */
  wire?: string;
  over?: string;
}

interface Obstacles {
  segments: Array<{ wire: string; a: Point; b: Point }>;
  bodies: Array<{ block: string; x: number; y: number; width: number; height: number }>;
}

function obstaclesOf(model: ModelGraph, metadataFor: MetadataFor): Obstacles {
  const segments: Obstacles["segments"] = [];
  for (const drawn of drawnWires(model as ModelDocument["model"], metadataFor)) {
    for (let i = 0; i < drawn.points.length - 1; i += 1) {
      segments.push({
        wire: drawn.wire.id,
        a: drawn.points[i] as Point,
        b: drawn.points[i + 1] as Point,
      });
    }
  }
  const bodies = model.blocks
    .filter((block) => block.type !== "routing.junction")
    .map((block) => ({ block: block.id, ...getBlockBoundingBox(block, metadataFor(block)) }));
  return { segments, bodies };
}

/** Whether segment a-b passes through the inside of box (a touch along its edge does not count). */
function segmentHitsBox(a: Point, b: Point, box: LabelBox): boolean {
  const x0 = box.x + 1;
  const x1 = box.x + box.width - 1;
  const y0 = box.y + 1;
  const y1 = box.y + box.height - 1;
  if (a[1] === b[1]) {
    return a[1] > y0 && a[1] < y1 && Math.max(a[0], b[0]) > x0 && Math.min(a[0], b[0]) < x1;
  }
  if (a[0] === b[0]) {
    return a[0] > x0 && a[0] < x1 && Math.max(a[1], b[1]) > y0 && Math.min(a[1], b[1]) < y1;
  }
  // A diagonal is not a schematic wire; test its bounding box, which is conservative.
  return (
    Math.max(a[0], b[0]) > x0 &&
    Math.min(a[0], b[0]) < x1 &&
    Math.max(a[1], b[1]) > y0 &&
    Math.min(a[1], b[1]) < y1
  );
}

function boxesOverlap(
  box: LabelBox,
  other: { x: number; y: number; width: number; height: number },
): boolean {
  return (
    box.x < other.x + other.width &&
    box.x + box.width > other.x &&
    box.y < other.y + other.height &&
    box.y + box.height > other.y
  );
}

/** The label boxes of `block` on `side` (or its default face), in sheet coordinates. */
function boxesOn(
  block: Block,
  metadataFor: MetadataFor,
  label: string | undefined,
  side?: PortSide,
  offset: readonly [number, number] = [0, 0],
): { boxes: LabelBox[]; candidates: PortSide[]; side: PortSide } | null {
  if (block.type === "routing.junction") return null;
  const metadata = metadataFor(block);
  if (!metadata) return null;
  const plan = blockLabelPlan(
    metadata,
    block.rotation,
    block.mirror,
    block.params,
    block.position,
    label,
    side,
  );
  const boxes = labelBoxes(plan).map((box) => ({
    ...box,
    x: box.x + block.position[0] + offset[0],
    y: box.y + block.position[1] + offset[1],
  }));
  return { boxes, candidates: labelSideCandidates(plan.occupiedSides), side: plan.labelSide };
}

function hitsOf(block: Block, boxes: LabelBox[], obstacles: Obstacles): LabelCrossing[] {
  const hits: LabelCrossing[] = [];
  for (const box of boxes) {
    const wires = new Set<string>();
    for (const segment of obstacles.segments) {
      if (!wires.has(segment.wire) && segmentHitsBox(segment.a, segment.b, box)) {
        wires.add(segment.wire);
        hits.push({ block: block.id, text: box.text, wire: segment.wire });
      }
    }
    for (const body of obstacles.bodies) {
      if (body.block !== block.id && boxesOverlap(box, body)) {
        hits.push({ block: block.id, text: box.text, over: body.block });
      }
    }
  }
  return hits;
}

/** A label hidden under a symbol is worse than one a wire crosses: the wire leaves it readable. */
function cost(hits: LabelCrossing[]): number {
  return hits.reduce((sum, hit) => sum + (hit.over ? 3 : 1), 0);
}

/**
 * The face each block's labels go on, for the blocks whose default face is covered and another
 * is not (or is less so). A block absent from the map keeps its default.
 */
export function placeLabels(
  model: ModelGraph,
  metadataFor: MetadataFor,
  labels: ReadonlyMap<string, string | undefined>,
): Map<string, PortSide> {
  const obstacles = obstaclesOf(model, metadataFor);
  const placed = new Map<string, PortSide>();
  for (const block of model.blocks) {
    // #573: a pinned label is the author's; only its face is reported, for the canvas to draw.
    if (block.label_pin) {
      placed.set(block.id, block.label_pin.side);
      continue;
    }
    const label = labels.get(block.id) ?? block.label ?? undefined;
    const first = boxesOn(block, metadataFor, label);
    if (!first || first.boxes.length === 0) continue;
    const firstHits = cost(hitsOf(block, first.boxes, obstacles));
    if (firstHits === 0) continue;
    let best = { side: first.side, hits: firstHits };
    for (const side of first.candidates) {
      if (side === first.side) continue;
      const tried = boxesOn(block, metadataFor, label, side);
      if (!tried) continue;
      const hits = cost(hitsOf(block, tried.boxes, obstacles));
      if (hits < best.hits) best = { side, hits };
      if (hits === 0) break;
    }
    if (best.side !== first.side) placed.set(block.id, best.side);
  }
  return placed;
}

/** What is still drawn through a label once every label is placed. */
export function labelCrossings(
  model: ModelGraph,
  metadataFor: MetadataFor,
  labels: ReadonlyMap<string, string | undefined>,
): LabelCrossing[] {
  const obstacles = obstaclesOf(model, metadataFor);
  const sides = placeLabels(model, metadataFor, labels);
  const out: LabelCrossing[] = [];
  for (const block of model.blocks) {
    const label = labels.get(block.id) ?? block.label ?? undefined;
    const placed = boxesOn(
      block,
      metadataFor,
      label,
      sides.get(block.id),
      block.label_pin?.offset ?? [0, 0],
    );
    if (placed) out.push(...hitsOf(block, placed.boxes, obstacles));
  }
  return out;
}

/**
 * The pin a drag of a block's label writes (#573). The label's first box moves by `delta`; the
 * face it lands nearest becomes its face, and what is left is the offset from that face's own
 * place, rounded to whole canvas units. A drop back on a face's own place is a pin with no offset.
 */
export function pinFromDrag(
  block: Block,
  metadata: Parameters<typeof blockLabelPlan>[0],
  label: string | undefined,
  from: { side: PortSide; offset: readonly [number, number] },
  delta: readonly [number, number],
): LabelPin | null {
  const centreOn = (side: PortSide): [number, number] | null => {
    const plan = blockLabelPlan(
      metadata,
      block.rotation,
      block.mirror,
      block.params,
      block.position,
      label,
      side,
    );
    const box = labelBoxes(plan)[0];
    return box ? [box.x + box.width / 2, box.y + box.height / 2] : null;
  };
  const start = centreOn(from.side);
  if (!start) return null;
  const target: [number, number] = [
    start[0] + from.offset[0] + delta[0],
    start[1] + from.offset[1] + delta[1],
  ];
  let best: { side: PortSide; centre: [number, number]; distance: number } | null = null;
  for (const side of ["top", "bottom", "left", "right"] as const) {
    const centre = centreOn(side);
    if (!centre) continue;
    const distance = Math.hypot(target[0] - centre[0], target[1] - centre[1]);
    if (!best || distance < best.distance) best = { side, centre, distance };
  }
  if (!best) return null;
  const dx = Math.round(target[0] - best.centre[0]);
  const dy = Math.round(target[1] - best.centre[1]);
  return dx === 0 && dy === 0 ? { side: best.side } : { side: best.side, offset: [dx, dy] };
}
