/**
 * How close a drawn sheet is to a textbook drawing, as numbers (#536).
 *
 * The owner's complaint about the router was visual: a wire that leaves a pin
 * back through its own symbol, three wires of one net running side by side to
 * ground instead of one rail with dots, a crossing that need not be there. A
 * picture shows that to a person once; it does not say whether a router change
 * made the next sheet better or worse. These are the same defects counted, on
 * the geometry the canvas draws, so a change can be held to them.
 *
 * The geometry is the canvas's own:
 * - a wire runs from its source pin's lead tip, through its waypoints, to its
 *   target pin's lead tip (`Canvas.tsx`'s endpoint resolver);
 * - it is drawn through `wireRenderPoints`, so a waypoint-less wire is measured
 *   along the elbow the canvas draws for it, not as a diagonal;
 * - a block's body is `getBlockBoundingBox`, the box `BlockNode` draws in.
 *
 * One difference, on purpose: a wire ending on a `routing.junction` ends at the
 * junction's position. The canvas cannot resolve that end yet (a junction has no
 * catalogue entry), which is a defect of its own, reported on #536; measuring
 * the wire as if it had no end there would hide the wires a junction joins.
 *
 * Pure and DOM-free: the caller supplies each block's metadata.
 */

import type { Block, BlockMetadata, ModelDocument, Wire } from "../../model/types";

type ModelGraph = ModelDocument["model"];
import { netOf } from "../edges/junctions";
import { type PinSide, type WireEnds, type WirePoint, wireRenderPoints } from "../edges/wire-path";
import { getBlockBoundingBox } from "../geometry";
import type { LabelCrossing } from "../label-placement";
import { getMetadataPortCenters } from "../nodes/port-hit-test";
import { crossesInterior, leadsBackward } from "../router/drawing-faults";

export type MetadataFor = (block: Block) => BlockMetadata | null;

/** A wire drawn back toward its own symbol at a pin, instead of away from it. */
export interface WrongWayLead {
  wire: string;
  end: "from" | "to";
  block: string;
  port: string;
}

/** A wire segment passing through a symbol's body. */
export interface BodyCrossing {
  wire: string;
  block: string;
}

/** Two runs of one net, parallel and closer than `parallelGap`, drawn as two lines. */
export interface UnmergedRun {
  wires: [string, string];
  /** The distance between the two runs, in sheet units. */
  gap: number;
  /** How long they run side by side. */
  overlap: number;
}

/** Two wires of different nets that cross (or share a run, which reads as a connection). */
export interface NetCrossing {
  wires: [string, string];
  at: WirePoint;
  /** `overlap` when the two lie on one line for a stretch: worse than a crossing. */
  kind: "cross" | "overlap";
}

export interface SheetMetrics {
  wires: number;
  blocks: number;
  bodyCrossings: BodyCrossing[];
  wrongWayLeads: WrongWayLead[];
  unmergedRuns: UnmergedRun[];
  netCrossings: NetCrossing[];
  /** Corners per wire, as drawn. */
  bends: { total: number; max: number; perWire: Record<string, number> };
  /** Total drawn wire length, in sheet units. */
  length: number;
  /**
   * #151: a name or value with a wire drawn through it, or over another symbol, after the labels
   * are placed clear of the wires where any face allows (target 0). Empty unless measured with
   * `MetricsOptions.labels`.
   */
  labelCrossings: LabelCrossing[];
}

export interface MetricsOptions {
  /** Same-net parallel runs closer than this and not on one line are unmerged. Default: 2 grid steps. */
  parallelGap?: number;
  /**
   * #151: measures the labels a wire or symbol covers (`labelCrossingsOf` in `sheet-report.ts`).
   * Passed in rather than imported, so this module stays free of the store and of React and can
   * be loaded by the Playwright specs. Without it `labelCrossings` is empty.
   */
  labels?: (model: ModelGraph, metadataFor: MetadataFor) => LabelCrossing[];
}

interface Drawn {
  wire: Wire;
  net: number;
  points: WirePoint[];
}

interface Segment {
  wire: string;
  net: number;
  a: WirePoint;
  b: WirePoint;
  horizontal: boolean;
}

function distinct(points: WirePoint[]): WirePoint[] {
  return points.filter((p, i) => {
    const prev = points[i - 1];
    return !prev || prev[0] !== p[0] || prev[1] !== p[1];
  });
}

function direction(a: WirePoint, b: WirePoint): WirePoint {
  return [Math.sign(b[0] - a[0]), Math.sign(b[1] - a[1])];
}

/** Corners of a polyline: points where the direction changes. */
export function countBends(points: WirePoint[]): number {
  const line = distinct(points);
  let bends = 0;
  for (let i = 1; i < line.length - 1; i += 1) {
    const before = direction(line[i - 1] as WirePoint, line[i] as WirePoint);
    const after = direction(line[i] as WirePoint, line[i + 1] as WirePoint);
    if (before[0] !== after[0] || before[1] !== after[1]) bends += 1;
  }
  return bends;
}

/** The drawn polyline of every wire whose ends can be placed. */
export function drawnWires(model: ModelGraph, metadataFor: MetadataFor): Drawn[] {
  const tips = new Map<string, { at: WirePoint; side?: PinSide }>();
  for (const block of model.blocks) {
    if (block.type === "routing.junction") {
      for (const port of ["node"]) {
        tips.set(`${block.id}:${port}`, { at: [block.position[0], block.position[1]] });
      }
      continue;
    }
    const metadata = metadataFor(block);
    if (!metadata) continue;
    for (const port of getMetadataPortCenters(block, metadata)) {
      tips.set(`${block.id}:${port.id}`, {
        at: [port.stubTip.x, port.stubTip.y],
        side: port.rotatedSide,
      });
    }
  }
  const junctionIds = new Set(
    model.blocks.filter((b) => b.type === "routing.junction").map((b) => b.id),
  );
  const tipOf = (end: Wire["from"]): { at: WirePoint; side?: PinSide } | undefined => {
    const known = tips.get(`${end.block}:${end.port}`);
    if (known || !junctionIds.has(end.block)) return known;
    const block = model.blocks.find((b) => b.id === end.block);
    return block ? { at: [block.position[0], block.position[1]] } : undefined;
  };

  const nets = netOf(model.wires);
  const out: Drawn[] = [];
  model.wires.forEach((wire, index) => {
    const from = tipOf(wire.from);
    const to = tipOf(wire.to);
    if (!from || !to) return;
    const ends: WireEnds = { from: from.side, to: to.side };
    const raw: WirePoint[] = [
      from.at,
      ...wire.waypoints.map(([x, y]) => [x, y] as WirePoint),
      to.at,
    ];
    out.push({ wire, net: nets[index] ?? index, points: distinct(wireRenderPoints(raw, ends)) });
  });
  return out;
}

function segmentsOf(drawn: Drawn[]): Segment[] {
  const segments: Segment[] = [];
  for (const d of drawn) {
    for (let i = 0; i < d.points.length - 1; i += 1) {
      const a = d.points[i] as WirePoint;
      const b = d.points[i + 1] as WirePoint;
      if (a[0] === b[0] && a[1] === b[1]) continue;
      if (a[0] !== b[0] && a[1] !== b[1]) continue; // diagonal: not a schematic wire
      segments.push({ wire: d.wire.id, net: d.net, a, b, horizontal: a[1] === b[1] });
    }
  }
  return segments;
}

/** Overlap length of two intervals, negative when apart. */
function overlap(a0: number, a1: number, b0: number, b1: number): number {
  return (
    Math.min(Math.max(a0, a1), Math.max(b0, b1)) - Math.max(Math.min(a0, a1), Math.min(b0, b1))
  );
}

export function sheetMetrics(
  model: ModelGraph,
  metadataFor: MetadataFor,
  options: MetricsOptions = {},
): SheetMetrics {
  const grid = typeof model.grid === "number" && model.grid > 0 ? model.grid : 20;
  const parallelGap = options.parallelGap ?? 2 * grid;
  const drawn = drawnWires(model, metadataFor);
  const segments = segmentsOf(drawn);

  // Bodies: every drawn symbol except the junction dot.
  const bodies = model.blocks
    .filter((block) => block.type !== "routing.junction")
    .map((block) => ({ block, box: getBlockBoundingBox(block, metadataFor(block)) }));

  const bodyCrossings: BodyCrossing[] = [];
  for (const d of drawn) {
    const hit = new Set<string>();
    for (let i = 0; i < d.points.length - 1; i += 1) {
      const a = d.points[i] as WirePoint;
      const b = d.points[i + 1] as WirePoint;
      for (const { block, box } of bodies) {
        if (!hit.has(block.id) && crossesInterior(a, b, box)) hit.add(block.id);
      }
    }
    for (const block of hit) bodyCrossings.push({ wire: d.wire.id, block });
  }

  // A lead that turns back toward its own body at the pin. A sideways first segment is
  // allowed: the pin's own stub already leaves the body by one lead length.
  const sideOf = new Map<string, PinSide>();
  for (const block of model.blocks) {
    const metadata = block.type === "routing.junction" ? null : metadataFor(block);
    if (!metadata) continue;
    for (const port of getMetadataPortCenters(block, metadata)) {
      sideOf.set(`${block.id}:${port.id}`, port.rotatedSide);
    }
  }
  const wrongWayLeads: WrongWayLead[] = [];
  for (const d of drawn) {
    const check = (end: "from" | "to") => {
      const at = end === "from" ? d.wire.from : d.wire.to;
      const side = sideOf.get(`${at.block}:${at.port}`);
      if (!side || d.points.length < 2) return;
      const tip = (end === "from" ? d.points[0] : d.points[d.points.length - 1]) as WirePoint;
      const next = (end === "from" ? d.points[1] : d.points[d.points.length - 2]) as WirePoint;
      if (leadsBackward(tip, next, side)) {
        wrongWayLeads.push({ wire: d.wire.id, end, block: at.block, port: at.port });
      }
    };
    check("from");
    check("to");
  }

  const unmergedRuns: UnmergedRun[] = [];
  const netCrossings: NetCrossing[] = [];
  const seenPair = new Set<string>();
  for (let i = 0; i < segments.length; i += 1) {
    const s = segments[i] as Segment;
    for (let j = i + 1; j < segments.length; j += 1) {
      const t = segments[j] as Segment;
      if (s.wire === t.wire) continue;
      const pair = [s.wire, t.wire].sort().join("\u0000");
      if (s.horizontal === t.horizontal) {
        const gap = s.horizontal ? Math.abs(s.a[1] - t.a[1]) : Math.abs(s.a[0] - t.a[0]);
        const run = s.horizontal
          ? overlap(s.a[0], s.b[0], t.a[0], t.b[0])
          : overlap(s.a[1], s.b[1], t.a[1], t.b[1]);
        if (run <= 0) continue;
        if (s.net === t.net) {
          if (gap > 0 && gap < parallelGap && !seenPair.has(`u${pair}`)) {
            seenPair.add(`u${pair}`);
            unmergedRuns.push({ wires: [s.wire, t.wire], gap, overlap: run });
          }
        } else if (gap === 0 && !seenPair.has(`o${pair}`)) {
          seenPair.add(`o${pair}`);
          const at: WirePoint = s.horizontal
            ? [Math.max(Math.min(s.a[0], s.b[0]), Math.min(t.a[0], t.b[0])), s.a[1]]
            : [s.a[0], Math.max(Math.min(s.a[1], s.b[1]), Math.min(t.a[1], t.b[1]))];
          netCrossings.push({ wires: [s.wire, t.wire], at, kind: "overlap" });
        }
        continue;
      }
      if (s.net === t.net) continue;
      const h = s.horizontal ? s : t;
      const v = s.horizontal ? t : s;
      const x = v.a[0];
      const y = h.a[1];
      const inH = x > Math.min(h.a[0], h.b[0]) && x < Math.max(h.a[0], h.b[0]);
      const inV = y > Math.min(v.a[1], v.b[1]) && y < Math.max(v.a[1], v.b[1]);
      if (inH && inV) netCrossings.push({ wires: [s.wire, t.wire], at: [x, y], kind: "cross" });
    }
  }

  const perWire: Record<string, number> = {};
  let length = 0;
  for (const d of drawn) {
    perWire[d.wire.id] = countBends(d.points);
    for (let i = 0; i < d.points.length - 1; i += 1) {
      const a = d.points[i] as WirePoint;
      const b = d.points[i + 1] as WirePoint;
      length += Math.abs(b[0] - a[0]) + Math.abs(b[1] - a[1]);
    }
  }
  const counts = Object.values(perWire);

  return {
    wires: model.wires.length,
    blocks: model.blocks.length,
    bodyCrossings,
    wrongWayLeads,
    unmergedRuns,
    netCrossings,
    bends: {
      total: counts.reduce((sum, n) => sum + n, 0),
      max: counts.length === 0 ? 0 : Math.max(...counts),
      perWire,
    },
    length,
    labelCrossings: options.labels?.(model, metadataFor) ?? [],
  };
}

/** One line per metric, for a terminal. */
export function formatSheetMetrics(name: string, m: SheetMetrics): string {
  const crossings = m.netCrossings.filter((c) => c.kind === "cross").length;
  const overlaps = m.netCrossings.filter((c) => c.kind === "overlap").length;
  return [
    `${name}: ${m.blocks} blocks, ${m.wires} wires`,
    `  wires through a symbol body     ${m.bodyCrossings.length}`,
    `  leads drawn back into a symbol  ${m.wrongWayLeads.length}`,
    `  unmerged same-net parallel runs ${m.unmergedRuns.length}`,
    `  crossings between nets          ${crossings}`,
    `  overlaps between nets           ${overlaps}`,
    `  bends: ${m.bends.total} total, ${m.bends.max} at most on one wire`,
    `  wire length: ${m.length}`,
    `  labels a wire or symbol covers  ${m.labelCrossings.length}`,
  ].join("\n");
}
