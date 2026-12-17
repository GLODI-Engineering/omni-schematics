import { create } from "zustand";
import { registerBusTypesSource, withBusTypes } from "../canvas/nodes/bus-types-source";

import { netOf } from "../canvas/edges/junctions";
import { getBlockBoundingBox } from "../canvas/geometry";
import { SYMBOL_SCALE, getMetadataPortCenters } from "../canvas/nodes/port-hit-test";
import { resolveBlockBbox } from "../canvas/nodes/resolve-ports";
import { rerouteEndSegment } from "../canvas/router/attachment";
import { backwardLeads, bodiesCrossed } from "../canvas/router/drawing-faults";
import { type ObstacleBox, type RouterComponent, getObstacles } from "../canvas/router/obstacles";
import {
  GRID,
  type RouteSegment,
  pointsToSegments,
  routeBlocked,
  routeOrtho,
  routeOverlap,
  simplifyPts,
} from "../canvas/router/ortho-route";
import { resolveBlockMetadata } from "../canvas/subckt-metadata";
import { emit as emitAutosave } from "../file/autosave";
import { type SwapResult, swap as swapFidelity } from "../library/fidelity-swap";
import { designatorSnapshot, keepDrawnDesignators } from "../library/refdes";
import type {
  Annotation,
  Block,
  CodeBuild,
  LabelPin,
  Mirror,
  ModelDocument,
  ParamValue,
  Rotation,
  Simulation,
  Wire,
} from "../model/types";

import {
  type GraphDiffFrame,
  type GraphSnapshot,
  cloneGraphSnapshot,
  diffHasChanges,
} from "./graph-diff";
import { useLibraryStore } from "./library";
import { resolveModelTargetAtPath, syncAncestorSubsystemPorts } from "./model";
import { useUiStore } from "./ui";

function invariantInteger(value: number, label: string): void {
  if (!Number.isInteger(value)) {
    throw new Error(`${label} must be an integer`);
  }
}

function invariantPoint(point: [number, number], label: string): void {
  invariantInteger(point[0], `${label}[0]`);
  invariantInteger(point[1], `${label}[1]`);
}

function snapshotFromDocument(model: ModelDocument["model"]): GraphSnapshot {
  return {
    blocks: Object.fromEntries(model.blocks.map((block) => [block.id, structuredClone(block)])),
    wires: Object.fromEntries(model.wires.map((wire) => [wire.id, structuredClone(wire)])),
    model: structuredClone(model),
  };
}

function documentFromSnapshot(snapshot: GraphSnapshot): ModelDocument["model"] {
  return {
    ...structuredClone(snapshot.model),
    blocks: Object.values(snapshot.blocks),
    wires: Object.values(snapshot.wires),
  };
}

type ModelGraph = ModelDocument["model"];

/** Where a wire endpoint lands on the sheet; exported for tests. */
export function portCenterForWireEndpoint(
  model: ModelGraph,
  endpoint: { block: string; port: string },
): [number, number] | null {
  const block = model.blocks.find((candidate) => candidate.id === endpoint.block);
  if (!block) return null;
  if (block.type === "routing.junction") return block.position;
  const metadata = resolveBlockMetadata(
    block,
    useLibraryStore.getState().catalog,
    model.subckt_defs,
  );
  const center = metadata
    ? getMetadataPortCenters(block, metadata).find((port) => port.id === endpoint.port)?.stubTip
    : null;
  return center ? [Math.round(center.x), Math.round(center.y)] : block.position;
}

/**
 * The axis a wire must leave (or arrive at) this endpoint along: the port's own
 * facing direction after mirror+rotation. Junctions and unknown ports have no
 * facing, so they fall back to the router's own heuristics.
 */
/**
 * The *face* a port leaves by, after mirror and rotation.
 *
 * `portExitDirForWireEndpoint` below reduces this to an axis, which is all the
 * router's `Direction` can carry -- and an axis cannot distinguish "leaves
 * upward" from "leaves downward". That is how a wire came to approach a
 * top-facing port from underneath, cutting through the symbol to reach it:
 * arriving vertically was all that was being asked for. On a back-to-back
 * switch pair it hit only the mirrored device, because only there was the
 * wrong-side approach the shorter of the two.
 */
function portExitSideForWireEndpoint(
  model: ModelGraph,
  endpoint: { block: string; port: string },
): "left" | "right" | "top" | "bottom" | null {
  const block = model.blocks.find((candidate) => candidate.id === endpoint.block);
  if (!block || block.type === "routing.junction") return null;
  const metadata = resolveBlockMetadata(
    block,
    useLibraryStore.getState().catalog,
    model.subckt_defs,
  );
  if (!metadata) return null;
  return (
    getMetadataPortCenters(block, metadata).find((port) => port.id === endpoint.port)
      ?.rotatedSide ?? null
  );
}

/**
 * What a wire pays for running along another wire of its *own* net, per unit,
 * relative to running along a wire of a different net.
 *
 * Sharing a run within a net is electrically a trunk with branches, and the
 * junction dot it produces is a real node. But a branch that peels off halfway
 * along another branch puts that dot in the middle of a plain run, where it
 * reads as a crossing that has been wrongly connected. A small cost makes the
 * branches leave from the port instead, so the dot lands on the port where a
 * reader expects it. It stays well under 1 so that separating two different
 * nets always takes priority over tidying one.
 */
const SAME_NET_WEIGHT = 0.35;

/**
 * What a candidate route pays for each fault the sheet metrics count (#536), in the order a
 * reader is misled by them. A run through a body is scored with the blocked routes, at 1e6.
 * Then a run laid along a wire of another net, which reads as one conductor; then a lead that
 * turns back into its own symbol; then a crossing of another net, which a hop makes readable.
 * Each is far above the length-based overlap cost, so a tidier route only wins among routes
 * with the same faults.
 */
const CROSS_NET_OVERLAP_COST = 3e5;
const BACKWARD_LEAD_COST = 1e5;
const CROSSING_COST = 1e3;
/** A run beside a run of its own net, close enough to read as a doubled line, not merged. */
const UNMERGED_RUN_COST = 1e3;
/** Each corner, so that of two routes with the same faults the plainer one wins. */
const BEND_COST = 10;
/** Per unit of length, the last tie-break: of two equally plain routes, the shorter. */
const LENGTH_COST = 0.01;

/** How many times the wires routed on one pass are routed again against all the others. */
const IMPROVEMENT_PASSES = 2;

/**
 * How many of the route's runs lie beside a run of its own net, parallel, overlapping along
 * their length and closer than two grid steps without being on one line: the doubled rail the
 * sheet metrics count as unmerged (#536). On one line they are a trunk, which is what is wanted.
 */
function unmergedRuns(
  pts: Array<[number, number]>,
  occupied: RouteSegment[],
  net: string | number | undefined,
): number {
  if (net === undefined) return 0;
  let count = 0;
  for (const seg of pointsToSegments(pts, net)) {
    for (const other of occupied) {
      if (other.axis !== seg.axis || other.net !== net) continue;
      const gap = Math.abs(other.at - seg.at);
      if (gap === 0 || gap >= 2 * GRID) continue;
      if (Math.min(seg.hi, other.hi) - Math.max(seg.lo, other.lo) > 0) count += 1;
    }
  }
  return count;
}

/** A route's drawn length. */
function lengthOf(pts: Array<[number, number]>): number {
  return pointsToSegments(pts, undefined).reduce((sum, seg) => sum + seg.hi - seg.lo, 0);
}

/** Corners along a route. */
function bendsOf(pts: Array<[number, number]>): number {
  return Math.max(0, pointsToSegments(pts, undefined).length - 1);
}

/** How many runs of other nets the route crosses, at a point inside both. */
function foreignCrossings(
  pts: Array<[number, number]>,
  occupied: RouteSegment[],
  net: string | number | undefined,
): number {
  let count = 0;
  for (const seg of pointsToSegments(pts, net)) {
    for (const other of occupied) {
      if (other.axis === seg.axis) continue;
      if (net !== undefined && other.net === net) continue;
      if (other.at > seg.lo && other.at < seg.hi && seg.at > other.lo && seg.at < other.hi) {
        count += 1;
      }
    }
  }
  return count;
}

/**
 * How far a wire must stay from a terminal belonging to a different net.
 *
 * Rails land on the grid, but a port's stub tip does not: tips fall where the
 * symbol's geometry puts them, at 381 or 421 rather than 380 or 420. So a
 * perfectly legal rail could be drawn *one unit* from another net's terminal.
 * One unit is the same pixel at every zoom, and when that terminal carries a
 * junction dot -- as a node shared by two wires does -- the dot lands on top
 * of the passing wire and reads as a connection to it. That is how a snubber
 * came to look short-circuited across a switch while the netlist had it
 * wired correctly: the drain run passed at y=380 and the source node sat at
 * y=381.
 *
 * Near-misses are worse than either touching or clearing, because only a
 * near-miss is ambiguous. Foreign terminals therefore become small obstacles,
 * so a route either keeps a readable distance or crosses somewhere else
 * entirely.
 */
const FOREIGN_NODE_CLEARANCE = 8;

/**
 * How many grid steps out from a port an approach point may be placed.
 *
 * Zero comes first: two ports already in line want a straight wire, and
 * forcing a lead out of each of them put a one-step detour on a run that had
 * nothing to avoid. On a sheet whose parts are aligned — which is most of a
 * drawn-by-hand schematic — that is a small staircase at every pin, and at a
 * junction it is a visible staple standing above the node. Offering zero is
 * safe because `cost` scores a blocked route at 1e6, so the straight path
 * wins only where it is actually clear; anywhere it would cut through a body,
 * a stepped lead still beats it.
 *
 * One step is the next choice. More exist because the step decides which rail
 * the wire runs along to reach the port, and blocks that feed a common
 * destination usually sit in a column: every one of their ports then shares an
 * x, so every wire wants the same rail and they stack. Letting the lead out be
 * a little longer for one of them gives it a rail of its own, which is what
 * anyone drawing this by hand would do.
 */
const APPROACH_STEPS = [0, 1, 2, 3, 4];

/** `steps` grid steps out along the port's own facing. */
function approachPoint(
  point: [number, number],
  side: "left" | "right" | "top" | "bottom" | null,
  steps = 1,
): [number, number] {
  const step = GRID * steps;
  switch (side) {
    case "left":
      return [point[0] - step, point[1]];
    case "right":
      return [point[0] + step, point[1]];
    case "top":
      return [point[0], point[1] - step];
    case "bottom":
      return [point[0], point[1] + step];
    default:
      return point;
  }
}

function portExitDirForWireEndpoint(
  model: ModelGraph,
  endpoint: { block: string; port: string },
): "h" | "v" | null {
  const block = model.blocks.find((candidate) => candidate.id === endpoint.block);
  if (!block || block.type === "routing.junction") return null;
  const metadata = resolveBlockMetadata(
    block,
    useLibraryStore.getState().catalog,
    model.subckt_defs,
  );
  if (!metadata) return null;
  return (
    getMetadataPortCenters(block, metadata).find((port) => port.id === endpoint.port)?.exitDir ??
    null
  );
}

/**
 * Recompute orthogonal waypoints for every wire incident to a touched block,
 * operating on the supplied model graph (which may be a subsystem submodel).
 * Wires that are pinned, untouched, or reference a missing block are left as-is
 * so a dangling endpoint never snaps the wire to the canvas origin.
 */
function modelToRouterComponents(model: ModelGraph): RouterComponent[] {
  const catalog = useLibraryStore.getState().catalog;
  const subcktDefs = model.subckt_defs;
  return model.blocks.map((block) => {
    if (block.type === "routing.junction") {
      return {
        position: [block.position[0], block.position[1]],
        size: { w: 1, h: 1 },
        rotation: block.rotation,
        ports: [{ x: block.position[0], y: block.position[1] }],
      };
    }
    const metadata = resolveBlockMetadata(block, catalog, subcktDefs);
    // `resolveBlockBbox` (not the raw `metadata.symbol.bbox`) so a variadic-port
    // block's grown footprint is an obstacle too, not just its static declared size.
    // Both need `* SYMBOL_SCALE`: block/port/wire coordinates are already in scaled
    // model space (see getMetadataPortCenters below, and BlockNode.tsx's own `width`),
    // but this size was being read in raw pre-scale symbol units and handed straight
    // to the router — every obstacle box was undersized by exactly 1.6x, so the
    // "obstacle avoidance" router was correctly avoiding a box far smaller than what
    // is actually drawn, and wires routed straight through the visible symbol body.
    const [rawW, rawH] = metadata
      ? resolveBlockBbox(metadata, block.params)
      : [60 / SYMBOL_SCALE, 40 / SYMBOL_SCALE];
    const w = rawW * SYMBOL_SCALE;
    const h = rawH * SYMBOL_SCALE;
    const ports = metadata
      ? getMetadataPortCenters(block, metadata).map((entry) => ({
          x: entry.stubTip.x,
          y: entry.stubTip.y,
        }))
      : [{ x: block.position[0], y: block.position[1] }];
    return {
      position: [block.position[0], block.position[1]],
      size: { w, h },
      rotation: block.rotation,
      ports,
    };
  });
}

/**
 * Continuation bias read off the wire's own first waypoint. Only consulted when
 * the source port has no known facing — right after the owning block moved this
 * waypoint is stale, so a real port facing always wins over it.
 */
function inferRouteDir(from: [number, number], wire: Wire): "h" | "v" | null {
  const first = wire.waypoints[0];
  if (!first) {
    return null;
  }
  return from[0] === first[0] ? "v" : "h";
}

function isOrthogonal(points: Array<[number, number]>): boolean {
  for (let index = 0; index < points.length - 1; index += 1) {
    const current = points[index];
    const next = points[index + 1];
    if (!current || !next) {
      return false;
    }
    if (current[0] !== next[0] && current[1] !== next[1]) {
      return false;
    }
  }
  return true;
}

export function rerouteWiresForBlocks(
  model: ModelGraph,
  touchedBlockIds: Set<string>,
  options: { keepDrawn?: boolean; onlyWires?: ReadonlySet<string> } = {},
): void {
  // Ports are resolved against this model's bus types, not the store's: on load
  // the two differ (#367).
  withBusTypes(model.bus_types, () => rerouteWiresIn(model, touchedBlockIds, options));
}

/**
 * A wire whose written waypoints still make a square path between its two ends as they are now.
 * That path is the author's drawing; re-routing it on open replaced a hand-drawn sheet with the
 * router's own guess (#536).
 */
function drawnPathStillFits(model: ModelGraph, wire: Wire): boolean {
  if (wire.waypoints.length === 0) return false;
  const from = portCenterForWireEndpoint(model, wire.from);
  const to = portCenterForWireEndpoint(model, wire.to);
  return from !== null && to !== null && isOrthogonal([from, ...wire.waypoints, to]);
}

function rerouteWiresIn(
  model: ModelGraph,
  touchedBlockIds: Set<string>,
  { keepDrawn = false, onlyWires }: { keepDrawn?: boolean; onlyWires?: ReadonlySet<string> },
): void {
  // `onlyWires` routes just those wires and keeps every other one as drawn: a wire a person has
  // just drawn is routed by the same scoring as everything else, without moving its neighbours.
  const kept = new Set(
    onlyWires
      ? model.wires.filter((w) => !onlyWires.has(w.id)).map((w) => w.id)
      : keepDrawn
        ? model.wires.filter((w) => drawnPathStillFits(model, w)).map((w) => w.id)
        : [],
  );
  const obstacles = modelToRouterComponents(model);

  // Which net each wire belongs to, by the same rule the junction dots use:
  // wires sharing a (block, port) endpoint, or an explicit net name, are one
  // conductor. Two wires of one net may share a run -- that is a trunk with
  // branches -- so only cross-net overlap is avoided.
  const nets = netOf(model.wires);
  const netById = new Map(model.wires.map((wire, index) => [wire.id, nets[index]]));

  // Runs already taken. Wires this pass is not touching keep their drawn path,
  // so a rerouted wire avoids them; each wire this pass routes is added as it
  // goes, so a bundle fans out instead of stacking on one line.
  // Every terminal that carries a wire, with the net it belongs to. Used to
  // keep a wire a readable distance from terminals that are not its own.
  const nodePoints: Array<{ at: [number, number]; net: number | undefined }> = [];
  {
    const seen = new Set<string>();
    for (const wire of model.wires) {
      for (const end of [wire.from, wire.to]) {
        const key = `${end.block}\u0000${end.port}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const at = portCenterForWireEndpoint(model, end);
        if (at) nodePoints.push({ at, net: netById.get(wire.id) });
      }
    }
  }

  // Every symbol's drawn body, the wire's own included: the router's obstacle boxes leave out
  // the blocks a wire ends on, so without these a wire could run back through its own symbol
  // (#536). Scored with the same rules the sheet metrics count.
  const bodies = model.blocks
    .filter((block) => block.type !== "routing.junction")
    .map((block) =>
      getBlockBoundingBox(
        block,
        resolveBlockMetadata(block, useLibraryStore.getState().catalog, model.subckt_defs),
      ),
    );

  const occupied: RouteSegment[] = [];
  for (const wire of model.wires) {
    const fromMoved = touchedBlockIds.has(wire.from.block);
    const toMoved = touchedBlockIds.has(wire.to.block);
    if (!wire.pinned && !kept.has(wire.id) && (fromMoved || toMoved)) continue;
    const from = portCenterForWireEndpoint(model, wire.from);
    const to = portCenterForWireEndpoint(model, wire.to);
    if (!from || !to) continue;
    occupied.push(...pointsToSegments([from, ...wire.waypoints, to], netById.get(wire.id)));
  }

  const obstaclesFor = (
    net: number | undefined,
    from: [number, number],
    to: [number, number],
  ): ObstacleBox[] => [
    ...getObstacles(obstacles, from[0], from[1], to[0], to[1]),
    ...nodePoints
      .filter((node) => node.net !== net)
      .map((node) => ({
        x: node.at[0] - FOREIGN_NODE_CLEARANCE,
        y: node.at[1] - FOREIGN_NODE_CLEARANCE,
        w: FOREIGN_NODE_CLEARANCE * 2,
        h: FOREIGN_NODE_CLEARANCE * 2,
      })),
  ];

  // A wire with no waypoints of its own has never been routed, so route it
  // whole rather than patching its ends. Routing runs between *approach*
  // points -- one step out along each port's own facing -- and the port
  // points are put back afterwards. That is what stops a wire reaching a
  // port from the wrong side: the last thing it does is come in along the
  // port's own normal, so it cannot arrive through the body behind it. The
  // leading and trailing segments still run along the port's axis, which is
  // the property FE-20 pins.
  const routeWhole = (
    wire: Wire,
    from: [number, number],
    to: [number, number],
    occ: RouteSegment[],
  ) => {
    const net = netById.get(wire.id);
    const wireObstacles = obstaclesFor(net, from, to);
    const fromDir = portExitDirForWireEndpoint(model, wire.from);
    const toDir = portExitDirForWireEndpoint(model, wire.to);
    const fromSide = portExitSideForWireEndpoint(model, wire.from);
    const toSide = portExitSideForWireEndpoint(model, wire.to);
    const cost = (pts: Array<[number, number]>) =>
      (routeBlocked(pts, wireObstacles) ? 1e6 : 0) +
      bodiesCrossed(pts, bodies) * 1e6 +
      (routeOverlap(pts, occ, net) > 0 ? CROSS_NET_OVERLAP_COST : 0) +
      backwardLeads(pts, fromSide, toSide) * BACKWARD_LEAD_COST +
      foreignCrossings(pts, occ, net) * CROSSING_COST +
      unmergedRuns(pts, occ, net) * UNMERGED_RUN_COST +
      bendsOf(simplifyPts(pts)) * BEND_COST +
      lengthOf(pts) * LENGTH_COST +
      routeOverlap(pts, occ, net, SAME_NET_WEIGHT);

    let best: Array<[number, number]> | null = null;
    let bestCost = Number.POSITIVE_INFINITY;
    for (const outSteps of APPROACH_STEPS) {
      for (const inSteps of APPROACH_STEPS) {
        const fa = approachPoint(from, fromSide, outSteps);
        const ta = approachPoint(to, toSide, inSteps);
        const middle = routeOrtho(
          fa[0],
          fa[1],
          ta[0],
          ta[1],
          fromDir ?? inferRouteDir(from, wire),
          wireObstacles,
          toDir,
          { occupied: occ, net, sameNetWeight: SAME_NET_WEIGHT },
        );
        // `routeOrtho` returns its first unblocked shape, and between two pins that face the
        // same way that is a Z whose middle run lies between them: one of the two leads turns
        // back over its own pin. The two one-corner shapes between the approach points include
        // the U a person draws there (#536), so they are scored too -- only with a lead of at
        // least one grid step at each end, so neither leaves its pin sideways at the tip.
        const shapes =
          outSteps > 0 && inSteps > 0
            ? [
                middle,
                [fa, [ta[0], fa[1]] as [number, number], ta],
                [fa, [fa[0], ta[1]] as [number, number], ta],
              ]
            : [middle];
        for (const shape of shapes) {
          const candidate = simplifyPts([from, ...shape, to]);
          if (!isOrthogonal(candidate)) continue;
          // The shortest lead out is tried first and wins every tie, so a
          // wire only takes a longer one when it actually buys separation.
          const score = cost(candidate);
          if (score < bestCost) {
            bestCost = score;
            best = candidate;
            if (score === 0) break;
          }
        }
        if (bestCost === 0) break;
      }
      if (bestCost === 0) break;
    }
    return { best, bestCost, cost };
  };
  const routedWhole = new Set<string>();

  model.wires = model.wires.map((wire) => {
    const fromMoved = touchedBlockIds.has(wire.from.block);
    const toMoved = touchedBlockIds.has(wire.to.block);
    if (wire.pinned || kept.has(wire.id) || (!fromMoved && !toMoved)) {
      return wire;
    }

    const from = portCenterForWireEndpoint(model, wire.from);
    const to = portCenterForWireEndpoint(model, wire.to);
    if (!from || !to) {
      return wire;
    }

    const net = netById.get(wire.id);
    const wireObstacles = [
      ...getObstacles(obstacles, from[0], from[1], to[0], to[1]),
      ...nodePoints
        .filter((node) => node.net !== net)
        .map((node) => ({
          x: node.at[0] - FOREIGN_NODE_CLEARANCE,
          y: node.at[1] - FOREIGN_NODE_CLEARANCE,
          w: FOREIGN_NODE_CLEARANCE * 2,
          h: FOREIGN_NODE_CLEARANCE * 2,
        })),
    ];
    let points: Array<[number, number]> = [from, ...wire.waypoints, to].map(([x, y]) => [
      Math.round(x),
      Math.round(y),
    ]);

    const fromDir = portExitDirForWireEndpoint(model, wire.from);
    const toDir = portExitDirForWireEndpoint(model, wire.to);

    // A wire with no waypoints of its own has never been routed, so route it
    // whole rather than patching its ends. Routing runs between *approach*
    // points -- one step out along each port's own facing -- and the port
    // points are put back afterwards. That is what stops a wire reaching a
    // port from the wrong side: the last thing it does is come in along the
    // port's own normal, so it cannot arrive through the body behind it. The
    // leading and trailing segments still run along the port's axis, which is
    // the property FE-20 pins.
    if (fromMoved && toMoved && wire.waypoints.length === 0) {
      const { best } = routeWhole(wire, from, to, occupied);
      if (best) {
        occupied.push(...pointsToSegments(best, net));
        routedWhole.add(wire.id);
        return { ...wire, waypoints: best.slice(1, -1) };
      }
    }

    if (fromMoved) {
      points = rerouteEndSegment(points, "first", wireObstacles, fromDir);
    }
    if (toMoved) {
      points = rerouteEndSegment(points, "last", wireObstacles, toDir);
    }

    if (!isOrthogonal(points)) {
      points = routeOrtho(
        from[0],
        from[1],
        to[0],
        to[1],
        fromDir ?? inferRouteDir(from, wire),
        wireObstacles,
        toDir,
        { occupied, net, sameNetWeight: SAME_NET_WEIGHT },
      );
    } else if (routeOverlap(points, occupied, net) > 0 || routeBlocked(points, wireObstacles)) {
      // `rerouteEndSegment` already produced a legal *orthogonal* path, so the
      // full router was never consulted -- and on load that is every wire,
      // which is how a sheet ends up both with bundles drawn on one line and
      // with wires crossing straight through components. Orthogonal was the
      // only thing being checked here; neither obstacles nor other wires were.
      // Ask for a route that dodges both, and keep it only if it is better.
      const alternative = routeOrtho(
        from[0],
        from[1],
        to[0],
        to[1],
        fromDir ?? inferRouteDir(from, wire),
        wireObstacles,
        toDir,
        { occupied, net, sameNetWeight: SAME_NET_WEIGHT },
      );
      // Score both the same way the router does: a wire through a component is
      // worse than any amount of running alongside another wire.
      const cost = (pts: Array<[number, number]>) =>
        (routeBlocked(pts, wireObstacles) ? 1e6 : 0) +
        routeOverlap(pts, occupied, net, SAME_NET_WEIGHT);
      if (isOrthogonal(alternative) && cost(alternative) < cost(points)) {
        points = alternative;
      }
    }

    occupied.push(...pointsToSegments(points, net));
    return { ...wire, waypoints: points.slice(1, -1) };
  });

  // Each wire above was routed against only the wires before it, so the first wire to reach a
  // free run took it, even where a later wire had no other way to its pin: the ground rail went
  // to whichever wire came first in the file (#536). Route each wire again against all the
  // others, and keep the new route only where it is strictly better.
  for (let pass = 0; pass < IMPROVEMENT_PASSES && routedWhole.size > 0; pass += 1) {
    let changed = false;
    model.wires = model.wires.map((wire) => {
      if (!routedWhole.has(wire.id)) return wire;
      const from = portCenterForWireEndpoint(model, wire.from);
      const to = portCenterForWireEndpoint(model, wire.to);
      if (!from || !to) return wire;
      const others: RouteSegment[] = [];
      for (const other of model.wires) {
        if (other.id === wire.id) continue;
        const a = portCenterForWireEndpoint(model, other.from);
        const b = portCenterForWireEndpoint(model, other.to);
        if (!a || !b) continue;
        others.push(...pointsToSegments([a, ...other.waypoints, b], netById.get(other.id)));
      }
      const { best, bestCost, cost } = routeWhole(wire, from, to, others);
      if (!best || bestCost >= cost([from, ...wire.waypoints, to])) return wire;
      changed = true;
      return { ...wire, waypoints: best.slice(1, -1) };
    });
    if (!changed) break;
  }
}

function createEmptyModel(): ModelDocument {
  return {
    schema_version: 2,
    model: {
      id: "model-1",
      name: "Untitled model",
      grid: 10,
      params: [],
      blocks: [],
      wires: [],
      lines: [],
      nets: [],
      simulation: {},
      metadata: {},
    },
  };
}

export interface GraphStoreState {
  document: ModelDocument;
  undoStack: GraphDiffFrame[];
  redoStack: GraphDiffFrame[];
  isTransacting: boolean;
  transact: (name: string, fn: () => void) => void;
  undo: () => void;
  redo: () => void;
  clearHistory: () => void;
  loadDocument: (document: ModelDocument) => void;
  addBlock: (block: Block) => void;
  moveBlocks: (ids: string[], delta: [number, number]) => void;
  rotateBlocks: (ids: string[], dir: "cw" | "ccw") => void;
  mirrorBlocks: (ids: string[], axis: "x" | "y") => void;
  deleteBlocks: (ids: string[]) => void;
  addWire: (wire: Wire) => void;
  rerouteWire: (id: string, waypoints: Array<[number, number]>) => void;
  deleteWires: (ids: string[]) => void;
  addAnnotation: (annotation: Annotation) => void;
  updateAnnotation: (id: string, patch: Partial<Annotation>) => void;
  moveAnnotation: (id: string, delta: [number, number]) => void;
  setParam: (blockId: string, key: string, value: ParamValue) => void;
  /**
   * Set one of a block's **typed** fields — `source` or `build` (§20, #222).
   *
   * Not `setParam`, and the difference matters: these are siblings of `params`, not entries in
   * it, for the same reason `ratings` is one. A fidelity swap rewrites the parameter table, and
   * the file a user edits must survive that. An empty string removes the field, because an
   * absent `source` means "look by convention" while a present empty one would mean nothing at
   * all and the schema refuses it (`minLength: 1`).
   */
  setBlockField: (blockId: string, field: "source" | "build", value: string) => void;
  /**
   * Set one entry of a block's `ratings` (#93), or remove it with `undefined`.
   *
   * A sibling of `params`, like `source` and `build`: a fidelity swap rewrites the parameter
   * table, and a limit that vanished when someone changed a model would be lost without a word.
   * The map is removed when its last entry goes, because the format says it is absent when empty.
   */
  setRating: (blockId: string, field: string, value: ParamValue | undefined) => void;
  /**
   * Pin a block's name and value where the author dragged them (#573), or unpin them with
   * `undefined`, which hands the label back to automatic placement.
   */
  setLabelPin: (blockId: string, pin: LabelPin | undefined) => void;
  /**
   * The sheet's build plan (§20, #263), or `undefined` to remove it.
   *
   * Removed rather than stored empty: a document carrying `"code_build": {"steps": []}` claims
   * to describe a build and describes none, while an absent section means exactly what §20 says
   * it means — nothing builds this sheet's code blocks.
   */
  setCodeBuild: (plan: CodeBuild | undefined) => void;
  setModelParams: (
    params: Array<{ name: string; value: ParamValue; unit?: string; doc?: string }>,
  ) => void;
  /**
   * The sheet's bus types (gsim-core decision 0011, #367), declared once per document.
   *
   * `renamed` carries a rename made in the same edit: every bus block whose `bus_type` names
   * the old name, subsystem bodies included, follows it, so renaming a type does not leave
   * the blocks that use it pointing at a name nothing declares. An empty list removes the
   * section rather than storing `"bus_types": []`.
   */
  setBusTypes: (
    types: Array<{ name: string; members: string[]; doc?: string }>,
    renamed?: { from: string; to: string },
  ) => void;
  deleteAnnotations: (ids: string[]) => void;
  setSimulation: (simulation: Simulation) => void;
  swapFidelity: (blockId: string, newFidelity: string) => SwapResult;
  mutateModelAtPath: (path: string[], mutate: (model: ModelDocument["model"]) => void) => void;
}

function requireTransaction(state: GraphStoreState): void {
  if (import.meta.env.DEV && !state.isTransacting) {
    throw new Error("Graph mutations must run inside transact()");
  }
}

function withDocumentMutation(
  state: GraphStoreState,
  mutate: (document: ModelDocument) => void,
): Partial<GraphStoreState> {
  requireTransaction(state);
  const document = structuredClone(state.document);
  mutate(document);
  return { document };
}

export const useGraphStore = create<GraphStoreState>((set, get) => ({
  document: createEmptyModel(),
  undoStack: [],
  redoStack: [],
  isTransacting: false,
  transact: (name, fn) => {
    const before = snapshotFromDocument(get().document.model);
    set({ isTransacting: true });
    try {
      fn();
    } finally {
      set({ isTransacting: false });
    }
    const after = snapshotFromDocument(get().document.model);
    if (!diffHasChanges(before, after)) {
      return;
    }
    set((state) => ({
      undoStack: [
        ...state.undoStack,
        { name, before: cloneGraphSnapshot(before), after: cloneGraphSnapshot(after) },
      ],
      redoStack: [],
    }));
    emitAutosave("commit");
  },
  undo: () => {
    const state = get();
    const frame = state.undoStack.at(-1);
    if (!frame) {
      return;
    }
    set({
      document: { schema_version: 2, model: documentFromSnapshot(frame.before) },
      undoStack: state.undoStack.slice(0, -1),
      redoStack: [...state.redoStack, frame],
    });
  },
  redo: () => {
    const state = get();
    const frame = state.redoStack.at(-1);
    if (!frame) {
      return;
    }
    set({
      document: { schema_version: 2, model: documentFromSnapshot(frame.after) },
      redoStack: state.redoStack.slice(0, -1),
      undoStack: [...state.undoStack, frame],
    });
  },
  clearHistory: () => {
    set({ undoStack: [], redoStack: [] });
  },
  loadDocument: (document) => {
    const snapshot = snapshotFromDocument(document.model);
    for (const block of Object.values(snapshot.blocks)) {
      invariantPoint(block.position, `block ${block.id} position`);
    }
    for (const wire of Object.values(snapshot.wires)) {
      for (const [index, waypoint] of wire.waypoints.entries()) {
        invariantPoint(waypoint, `wire ${wire.id} waypoints[${index}]`);
      }
    }

    const normalized = structuredClone(document);
    if (normalized.model.blocks.length > 0 && normalized.model.wires.length > 0) {
      // A wire with no waypoints, or whose waypoints no longer meet its pins, is routed. A wire
      // whose written path still fits is the author's drawing and is kept as written (#536).
      rerouteWiresForBlocks(
        normalized.model,
        new Set(normalized.model.blocks.map((block) => block.id)),
        { keepDrawn: true },
      );
    }

    set({
      document: normalized,
      undoStack: [],
      redoStack: [],
      isTransacting: false,
    });
  },
  addBlock: (block) => {
    invariantPoint(block.position, `block ${block.id} position`);
    set((state) =>
      withDocumentMutation(state, (document) => {
        document.model.blocks.push(structuredClone(block));
      }),
    );
  },
  moveBlocks: (ids, delta) => {
    invariantPoint(delta, "move delta");
    set((state) =>
      withDocumentMutation(state, (document) => {
        const idSet = new Set(ids);
        document.model.blocks = document.model.blocks.map((block) => {
          if (!idSet.has(block.id)) {
            return block;
          }
          const position: [number, number] = [
            block.position[0] + delta[0],
            block.position[1] + delta[1],
          ];
          invariantPoint(position, `block ${block.id} position`);
          return { ...block, position };
        });
        rerouteWiresForBlocks(document.model, idSet);
      }),
    );
  },
  rotateBlocks: (ids, dir) => {
    const turns: Rotation[] = [0, 90, 180, 270];
    set((state) =>
      withDocumentMutation(state, (document) => {
        const idSet = new Set(ids);
        document.model.blocks = document.model.blocks.map((block) => {
          if (!idSet.has(block.id)) {
            return block;
          }
          const index = turns.indexOf(block.rotation);
          if (index === -1) {
            throw new Error(`Unsupported rotation ${block.rotation} for block ${block.id}`);
          }
          const nextIndex =
            dir === "cw" ? (index + 1) % turns.length : (index + turns.length - 1) % turns.length;
          const rotation = turns[nextIndex];
          if (rotation === undefined) {
            throw new Error(`Rotation lookup failed for block ${block.id}`);
          }
          return { ...block, rotation };
        });
        rerouteWiresForBlocks(document.model, idSet);
      }),
    );
  },
  mirrorBlocks: (ids, axis) => {
    const nextMirror = (current: Mirror): Mirror => {
      if (axis === "x") {
        return current === "x" ? "none" : "x";
      }
      return current === "y" ? "none" : "y";
    };
    set((state) =>
      withDocumentMutation(state, (document) => {
        const idSet = new Set(ids);
        document.model.blocks = document.model.blocks.map((block) =>
          idSet.has(block.id) ? { ...block, mirror: nextMirror(block.mirror) } : block,
        );
        rerouteWiresForBlocks(document.model, idSet);
      }),
    );
  },
  deleteBlocks: (ids) => {
    set((state) =>
      withDocumentMutation(state, (document) => {
        const idSet = new Set(ids);
        const before = designatorSnapshot(document.model.blocks);
        document.model.blocks = keepDrawnDesignators(
          before,
          document.model.blocks.filter((block) => !idSet.has(block.id)),
        );
        document.model.wires = document.model.wires.filter(
          (wire) => !idSet.has(wire.from.block) && !idSet.has(wire.to.block),
        );
      }),
    );
  },
  addWire: (wire) => {
    for (const [index, waypoint] of wire.waypoints.entries()) {
      invariantPoint(waypoint, `wire ${wire.id} waypoints[${index}]`);
    }
    set((state) =>
      withDocumentMutation(state, (document) => {
        document.model.wires.push(structuredClone(wire));
      }),
    );
  },
  rerouteWire: (id, waypoints) => {
    for (const [index, waypoint] of waypoints.entries()) {
      invariantPoint(waypoint, `wire ${id} waypoints[${index}]`);
    }
    set((state) =>
      withDocumentMutation(state, (document) => {
        document.model.wires = document.model.wires.map((wire) =>
          wire.id === id ? { ...wire, waypoints: structuredClone(waypoints) } : wire,
        );
      }),
    );
  },
  deleteWires: (ids) => {
    set((state) =>
      withDocumentMutation(state, (document) => {
        const idSet = new Set(ids);
        document.model.wires = document.model.wires.filter((wire) => !idSet.has(wire.id));
      }),
    );
  },
  addAnnotation: (annotation) => {
    set((state) =>
      withDocumentMutation(state, (document) => {
        document.model.lines.push(structuredClone(annotation));
      }),
    );
  },
  updateAnnotation: (id, patch) => {
    set((state) =>
      withDocumentMutation(state, (document) => {
        document.model.lines = document.model.lines.map((ann) =>
          ann.id === id ? ({ ...ann, ...structuredClone(patch) } as Annotation) : ann,
        );
      }),
    );
  },
  moveAnnotation: (id, delta) => {
    invariantPoint(delta, "annotation delta");
    set((state) =>
      withDocumentMutation(state, (document) => {
        document.model.lines = document.model.lines.map((ann) => {
          if (ann.id !== id) {
            return ann;
          }
          const position = ann.position ?? [0, 0];
          const nextPosition: [number, number] = [position[0] + delta[0], position[1] + delta[1]];
          invariantPoint(nextPosition, `annotation ${id} position`);
          return { ...ann, position: nextPosition };
        });
      }),
    );
  },
  setParam: (blockId, key, value) => {
    set((state) =>
      withDocumentMutation(state, (document) => {
        // An edit lands where the user is looking. This only ever touched the
        // root sheet, so changing any parameter of a block inside a subsystem
        // body silently did nothing -- including a boundary port's `id`, the
        // one parameter that has to be editable in there for a subsystem to
        // declare its own interface.
        const path = useUiStore.getState().hierarchyPath;
        const resolved = resolveModelTargetAtPath(document.model, path);
        const active = resolved?.model;
        // Falls back to the root sheet, so a caller that addresses a root
        // block by id while the user happens to be inside a body still works.
        const inside = active?.blocks.some((block) => block.id === blockId) === true;
        const target = inside ? (active as typeof document.model) : document.model;
        target.blocks = target.blocks.map((block) =>
          block.id === blockId
            ? { ...block, params: { ...block.params, [key]: structuredClone(value) } }
            : block,
        );
        // Inside a **composite** the model above is an adapter over a `SubcktDef`, and the
        // line before this one *reassigns* `blocks` -- so without the write-back the edit
        // would land on an object the document does not hold. Editing a value inside a
        // composite did nothing at all until this line, and nothing said so.
        if (inside) resolved?.commit();
        syncAncestorSubsystemPorts(document, target === document.model ? [] : path);
      }),
    );
  },
  setBlockField: (blockId, field, value) => {
    set((state) =>
      withDocumentMutation(state, (document) => {
        // The same hierarchy walk `setParam` does, and for the same reason: an edit lands
        // where the user is looking, and inside a composite the model above is an adapter
        // whose `blocks` reassignment has to be written back.
        const path = useUiStore.getState().hierarchyPath;
        const resolved = resolveModelTargetAtPath(document.model, path);
        const active = resolved?.model;
        const inside = active?.blocks.some((block) => block.id === blockId) === true;
        const target = inside ? (active as typeof document.model) : document.model;
        const trimmed = value.trim();
        target.blocks = target.blocks.map((block) => {
          if (block.id !== blockId) return block;
          const { [field]: _dropped, ...rest } = block;
          return trimmed === "" ? rest : { ...rest, [field]: trimmed };
        });
        if (inside) resolved?.commit();
      }),
    );
  },
  setRating: (blockId, field, value) => {
    set((state) =>
      withDocumentMutation(state, (document) => {
        // The hierarchy walk `setBlockField` does, for the same reason.
        const path = useUiStore.getState().hierarchyPath;
        const resolved = resolveModelTargetAtPath(document.model, path);
        const active = resolved?.model;
        const inside = active?.blocks.some((block) => block.id === blockId) === true;
        const target = inside ? (active as typeof document.model) : document.model;
        target.blocks = target.blocks.map((block) => {
          if (block.id !== blockId) return block;
          const { [field]: _dropped, ...others } = block.ratings ?? {};
          const ratings = value === undefined ? others : { ...others, [field]: value };
          const { ratings: _old, ...rest } = block;
          return Object.keys(ratings).length === 0 ? rest : { ...rest, ratings };
        });
        if (inside) resolved?.commit();
      }),
    );
  },
  setLabelPin: (blockId, pin) => {
    set((state) =>
      withDocumentMutation(state, (document) => {
        // The hierarchy walk `setBlockField` does, for the same reason.
        const path = useUiStore.getState().hierarchyPath;
        const resolved = resolveModelTargetAtPath(document.model, path);
        const active = resolved?.model;
        const inside = active?.blocks.some((block) => block.id === blockId) === true;
        const target = inside ? (active as typeof document.model) : document.model;
        target.blocks = target.blocks.map((block) => {
          if (block.id !== blockId) return block;
          const { label_pin: _old, ...rest } = block;
          return pin === undefined ? rest : { ...rest, label_pin: pin };
        });
        if (inside) resolved?.commit();
      }),
    );
  },
  setCodeBuild: (plan) => {
    set((state) =>
      withDocumentMutation(state, (document) => {
        // On the root model only. §20 puts the build on the sheet rather than on a block
        // because five blocks sharing two sources need one place to say so -- and a subsystem
        // is flattened into this sheet's netlist, so its blocks are built by this plan too.
        if (plan === undefined) {
          const { code_build: _removed, ...rest } = document.model;
          document.model = rest as typeof document.model;
          return;
        }
        document.model.code_build = structuredClone(plan) as typeof document.model.code_build;
      }),
    );
  },
  setModelParams: (params) => {
    set((state) =>
      withDocumentMutation(state, (document) => {
        document.model.params = structuredClone(params) as typeof document.model.params;
      }),
    );
  },
  setBusTypes: (types, renamed) => {
    set((state) =>
      withDocumentMutation(state, (document) => {
        if (types.length === 0) {
          const { bus_types: _removed, ...rest } = document.model;
          document.model = rest as typeof document.model;
        } else {
          document.model.bus_types = structuredClone(types);
        }
        if (!renamed || renamed.from === renamed.to) return;
        const follow = (blocks: typeof document.model.blocks) => {
          for (const block of blocks) {
            if (block.type.startsWith("routing.bus_") && block.params.bus_type === renamed.from) {
              block.params = { ...block.params, bus_type: renamed.to };
            }
            if (block.subsystem?.blocks) follow(block.subsystem.blocks);
          }
        };
        follow(document.model.blocks);
      }),
    );
  },
  deleteAnnotations: (ids) => {
    set((state) =>
      withDocumentMutation(state, (document) => {
        const idSet = new Set(ids);
        document.model.lines = document.model.lines.filter((ann) => !idSet.has(ann.id));
      }),
    );
  },
  setSimulation: (simulation) => {
    set((state) =>
      withDocumentMutation(state, (document) => {
        document.model.simulation = structuredClone(simulation) as typeof document.model.simulation;
      }),
    );
  },
  swapFidelity: (blockId, newFidelity) => {
    let result: SwapResult | null = null;
    set((state) =>
      withDocumentMutation(state, (document) => {
        result = swapFidelity(blockId, newFidelity, document.model);
      }),
    );
    if (!result) {
      throw new Error("swapFidelity: expected swap result");
    }
    return result;
  },
  mutateModelAtPath: (path, mutate) => {
    set((state) =>
      withDocumentMutation(state, (document) => {
        // `resolveModelTargetAtPath`, not `resolveModelAtPath`: inside a **composite** the
        // model is an adapter over a `SubcktDef`, and almost every mutation in this repository
        // *reassigns* `model.blocks`. Without the write-back, an edit inside a composite would
        // appear on screen for one render and be gone on the next -- see `store/model.ts`.
        const target = resolveModelTargetAtPath(document.model, path);
        if (!target) {
          return;
        }
        const { model, commit } = target;
        const before = designatorSnapshot(model.blocks);
        mutate(model);
        // #577: an edit never renames another part's drawn designator.
        model.blocks = keepDrawnDesignators(before, model.blocks);
        commit();
        // The single funnel for every edit inside a subsystem body, so a
        // parent-side block's ports follow what the body declares.
        syncAncestorSubsystemPorts(document, path);
      }),
    );
  },
}));

// The port resolver reads the document's bus types through this getter, at resolve time, so a
// bus creator's member pins follow an edit to its type on the next render (#450).
registerBusTypesSource(() => useGraphStore.getState().document.model.bus_types);
