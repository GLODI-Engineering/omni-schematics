export type WirePoint = [number, number];

export function buildWirePoints(
  source: { x: number; y: number },
  waypoints: WirePoint[],
  target: { x: number; y: number },
): WirePoint[] {
  return [
    [Math.round(source.x), Math.round(source.y)],
    ...waypoints.map(([x, y]): WirePoint => [Math.round(x), Math.round(y)]),
    [Math.round(target.x), Math.round(target.y)],
  ];
}

/**
 * FE-156: a wire's stored waypoints are computed independently of whatever
 * ReactFlow reports as the connected nodes' actual handle position (e.g.
 * a schematic builder's own getMetadataPortCenters() math vs ReactFlow's
 * rendered handle) — the two rarely land on the *exact* same pixel, off by
 * a few px even for a perfectly valid, intentionally-orthogonal wire. Before
 * this tolerance, that trivial mismatch flipped `isOrthogonalPolyline` to
 * false and made WireEdge treat the whole wire as invalid (dashed red reject
 * styling) — previously masked because a separate bug (see WireEdge.tsx)
 * meant colors/widths didn't render as authored at all, so nobody noticed.
 * A small tolerance absorbs that class of near-miss while still catching
 * genuinely diagonal/broken waypoint data (real mismatches run to tens or
 * hundreds of px, not a handful).
 */
const ORTHOGONAL_TOLERANCE_PX = 6;

export function isOrthogonalPolyline(points: WirePoint[]): boolean {
  for (let index = 0; index < points.length - 1; index += 1) {
    const current = points[index];
    const next = points[index + 1];
    if (!current || !next) {
      return false;
    }
    const dx = Math.abs(current[0] - next[0]);
    const dy = Math.abs(current[1] - next[1]);
    if (dx > ORTHOGONAL_TOLERANCE_PX && dy > ORTHOGONAL_TOLERANCE_PX) {
      return false;
    }
  }
  return true;
}

/**
 * `isOrthogonalPolyline`'s tolerance decides whether a wire is *valid* (not
 * reject-styled) — it does not change what gets drawn. Left alone, a segment
 * that passed only because it's within tolerance (say dx=4, dy=280) was still
 * rendered as that exact, still-slightly-diagonal straight line: a small but
 * visible lean before the wire "goes straight," at every one of these
 * near-miss segments. This snaps each near-miss axis to exact, chaining
 * forward through the polyline so segment N's snap is measured from segment
 * N-1's already-snapped point, the same order the path is actually drawn in.
 * A segment whose *both* axes are within tolerance (a near-zero-length stub)
 * snaps to horizontal — an arbitrary but consistent choice, since there is no
 * visible line to get wrong either way.
 */
/**
 * Only the segment touching a *live* endpoint (points[0] or the last point — ReactFlow's own
 * rendered handle position, computed independently of the router, see the FE-156 note above)
 * ever needs tolerance-based correction: every interior point is a stored, already-`Math.round`ed
 * waypoint the router placed exactly, so a middle segment (between two interior points) is
 * already exact and is left untouched. The two live endpoints themselves are never moved —
 * moving either would visibly detach the wire from the port it's drawn to touch.
 *
 * For a segment adjacent to a live endpoint, only the *other* point (an interior waypoint, or
 * the opposite live endpoint for a plain 2-point wire) gets adjusted, and only the axis that
 * was already near-zero: whichever of dx/dy is smaller gets snapped to match the live endpoint
 * exactly, and the larger one's real movement is kept. This is what makes the common
 * one-waypoint case work correctly even when *both* ends independently want a near-miss fix
 * (the interior point ends up with one axis pinned to the source, the other pinned to the
 * target — a real L-bend — rather than either correction accidentally discarding the other's).
 */
export function snapNearOrthogonal(points: WirePoint[]): WirePoint[] {
  if (points.length < 2) {
    return points;
  }
  const snapped: WirePoint[] = points.map((p) => [p[0], p[1]]);
  const last = snapped.length - 1;

  const snapToward = (liveIndex: number, otherIndex: number) => {
    const live = snapped[liveIndex];
    const other = snapped[otherIndex];
    if (!live || !other) {
      return;
    }
    const dx = Math.abs(other[0] - live[0]);
    const dy = Math.abs(other[1] - live[1]);
    if (dx === 0 || dy === 0) {
      return; // already exact on at least one axis — nothing to correct
    }
    if (dx <= dy) {
      snapped[otherIndex] = [live[0], other[1]];
    } else {
      snapped[otherIndex] = [other[0], live[1]];
    }
  };

  snapToward(0, 1);
  if (last > 1) {
    snapToward(last, last - 1);
  }
  return snapped;
}

export function wireSvgPath(points: WirePoint[]): string {
  if (points.length === 0) {
    return "";
  }
  const [first, ...rest] = points;
  if (!first) {
    return "";
  }
  return [`M ${first[0]} ${first[1]}`, ...rest.map(([x, y]) => `L ${x} ${y}`)].join(" ");
}

/** The side of its block a pin leaves from, after the block's rotation and mirror. */
export type PinSide = "left" | "right" | "top" | "bottom";

/** Which way each end of a wire leaves its block, when the caller knows. */
export interface WireEnds {
  from?: PinSide;
  to?: PinSide;
}

/** Where a wire's two ends are in the model, when the canvas knows (#536). */
export interface WireTips {
  from?: WirePoint;
  to?: WirePoint;
}

/** How far React Flow's handle may sit from the model's point and still be the same point. */
const HANDLE_DRIFT = 3;

/**
 * The point an edge is drawn from: the model's, when React Flow's handle is within a few pixels
 * of it, else React Flow's. A handle box can sit a pixel off its port (a junction's most of all),
 * and drawing from it leaned the wire and moved its neighbouring waypoint to straighten it (#536).
 * While a block is being dragged its handles are far from the model's point, which has not moved
 * yet, so the wire follows the handle.
 */
export function edgeEnd(handle: WirePoint, model: WirePoint | undefined): WirePoint {
  if (!model) return handle;
  const near =
    Math.abs(handle[0] - model[0]) <= HANDLE_DRIFT &&
    Math.abs(handle[1] - model[1]) <= HANDLE_DRIFT;
  return near ? [model[0], model[1]] : handle;
}

/** How far an auto-routed wire runs straight out of a pin before it may turn: two grid steps. */
const PIN_LEAD = 20;

const OUTWARD: Record<PinSide, WirePoint> = {
  left: [-1, 0],
  right: [1, 0],
  top: [0, -1],
  bottom: [0, 1],
};

function step(a: WirePoint, b: WirePoint): WirePoint {
  return [Math.sign(b[0] - a[0]), Math.sign(b[1] - a[1])];
}

/**
 * True when the route never turns back on itself, counting the way it leaves the source pin
 * (outward) and the way it enters the target pin (inward) as its first and last directions.
 * A U-turn at a pin is exactly a wire drawn back across its own symbol.
 */
function noUTurn(route: WirePoint[], ends: Required<WireEnds>): boolean {
  const out = OUTWARD[ends.to];
  const dirs: WirePoint[] = [OUTWARD[ends.from]];
  for (let i = 0; i < route.length - 1; i += 1) {
    const a = route[i];
    const b = route[i + 1];
    if (a && b && (a[0] !== b[0] || a[1] !== b[1])) dirs.push(step(a, b));
  }
  dirs.push([-out[0], -out[1]]);
  return dirs.every((d, i) => {
    const next = dirs[i + 1];
    return !next || d[0] !== -next[0] || d[1] !== -next[1];
  });
}

/** True when the first segment leaves along the source pin and the last enters the target pin. */
function alongPins(route: WirePoint[], ends: Required<WireEnds>): boolean {
  const first = route[0];
  const second = route[1];
  const last = route[route.length - 1];
  const beforeLast = route[route.length - 2];
  if (!first || !second || !last || !beforeLast) return false;
  const out = OUTWARD[ends.from];
  const into = OUTWARD[ends.to];
  const a = step(first, second);
  const b = step(beforeLast, last);
  return a[0] === out[0] && a[1] === out[1] && b[0] === -into[0] && b[1] === -into[1];
}

/** The route without repeated points or straight-through corners. */
function dropCollinear(route: WirePoint[]): WirePoint[] {
  const distinct = route.filter((p, i) => {
    const prev = route[i - 1];
    return !prev || prev[0] !== p[0] || prev[1] !== p[1];
  });
  return distinct.filter((p, i) => {
    const prev = distinct[i - 1];
    const next = distinct[i + 1];
    if (!prev || !next) return true;
    return !((prev[0] === p[0] && p[0] === next[0]) || (prev[1] === p[1] && p[1] === next[1]));
  });
}

/**
 * The route for a wire with no waypoints between two pins that do not line up (#437).
 *
 * Without the pins' sides, this is one elbow at (target x, source y), as before. With them:
 *
 * 1. One elbow, if one of the two leaves the source pin along its lead and enters the target pin
 *    along its lead. (target x, source y) is tried first.
 * 2. Two pins facing each other across a gap get the usual Z, turning halfway between them.
 * 3. Otherwise each end first runs `PIN_LEAD` straight out of its pin, and the two lead ends are
 *    joined by whichever elbow never turns back on itself, or by a detour crossing over halfway
 *    between them when the target is behind the source. Turning back at a pin is what drew the
 *    wire across its own symbol: the old elbow ran straight down through a capacitor to reach
 *    the pin on its top.
 * 4. If neither does, the plain elbow, as before.
 */
function elbowRoute(source: WirePoint, target: WirePoint, ends?: WireEnds): WirePoint[] {
  const plain: WirePoint[] = [source, [target[0], source[1]], target];
  if (!ends?.from || !ends.to) return plain;
  const known = { from: ends.from, to: ends.to };
  const direct: WirePoint[][] = [plain, [source, [source[0], target[1]], target]];
  const one = direct.find((route) => alongPins(route, known));
  if (one) return one;
  // Two pins facing each other across a gap: the usual Z, turning halfway between them.
  const mx = Math.round((source[0] + target[0]) / 2);
  const my = Math.round((source[1] + target[1]) / 2);
  const halfway: WirePoint[][] = [
    [source, [mx, source[1]], [mx, target[1]], target],
    [source, [source[0], my], [target[0], my], target],
  ];
  const z = halfway.find((route) => alongPins(route, known));
  if (z) return z;
  const out = OUTWARD[known.from];
  const into = OUTWARD[known.to];
  const s: WirePoint = [source[0] + out[0] * PIN_LEAD, source[1] + out[1] * PIN_LEAD];
  const t: WirePoint = [target[0] + into[0] * PIN_LEAD, target[1] + into[1] * PIN_LEAD];
  // One elbow between the two lead ends, or, when the target is behind the source, a detour
  // that crosses over halfway between them.
  const led = [
    [source, s, [t[0], s[1]] as WirePoint, t, target],
    [source, s, [s[0], t[1]] as WirePoint, t, target],
    [source, s, [s[0], my] as WirePoint, [t[0], my] as WirePoint, t, target],
    [source, s, [mx, s[1]] as WirePoint, [mx, t[1]] as WirePoint, t, target],
  ].map(dropCollinear);
  return led.find((route) => noUTurn(route, known)) ?? plain;
}

/**
 * The points a wire is drawn through: its source, waypoints and target, as the
 * canvas renders them.
 *
 * - An orthogonal polyline is drawn as is, its near-miss segments snapped.
 * - A wire with no waypoints whose ends are not aligned is routed by `elbowRoute`, which
 *   respects which way each pin faces when `ends` says.
 * - Anything else is bad model data and is returned unchanged.
 *
 * `WireEdge` and the subcircuit body preview both call this, so the preview
 * routes a wire the way the opened body does (#435).
 */
export function wireRenderPoints(points: WirePoint[], ends?: WireEnds): WirePoint[] {
  if (isOrthogonalPolyline(points)) {
    return snapNearOrthogonal(points);
  }
  const source = points[0];
  const target = points[points.length - 1];
  if (points.length === 2 && source && target) {
    return elbowRoute(source, target, ends);
  }
  return points;
}

/**
 * The wire path, with a small arc wherever it steps over a wire it is not
 * connected to.
 *
 * The arc always bulges the same way along the direction of travel, so a wire
 * crossing five others reads as one line hopping five times rather than as a
 * line that wanders. Hops that fall too close to a corner are dropped: an arc
 * that ran into a bend would distort the corner, and a corner is load-bearing
 * -- it is how the eye follows the wire.
 */
export function wireSvgPathWithHops(
  points: WirePoint[],
  hops: Array<{ at: WirePoint }>,
  radius: number,
): string {
  if (points.length === 0) {
    return "";
  }
  if (hops.length === 0) {
    return wireSvgPath(points);
  }
  const first = points[0];
  if (!first) {
    return "";
  }
  const out = [`M ${first[0]} ${first[1]}`];
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    if (!a || !b) continue;
    const horizontal = a[1] === b[1];
    const along = horizontal ? Math.sign(b[0] - a[0]) : Math.sign(b[1] - a[1]);
    const start = horizontal ? a[0] : a[1];
    const end = horizontal ? b[0] : b[1];

    const onThis = hops
      .filter(({ at }) => {
        const across = horizontal ? at[1] : at[0];
        const position = horizontal ? at[0] : at[1];
        if (across !== (horizontal ? a[1] : a[0])) return false;
        const lo = Math.min(start, end);
        const hi = Math.max(start, end);
        // Clear of both ends by a whole arc, so no corner is eaten.
        return position - radius > lo && position + radius < hi;
      })
      .map(({ at }) => (horizontal ? at[0] : at[1]))
      .sort((m, n) => (along > 0 ? m - n : n - m));

    for (const position of onThis) {
      const before = position - radius * along;
      const after = position + radius * along;
      // Sweep is chosen from the direction of travel so the bulge stays on
      // the same side of the wire whichever way the wire runs.
      const sweep = horizontal ? (along > 0 ? 1 : 0) : along > 0 ? 0 : 1;
      if (horizontal) {
        out.push(`L ${before} ${a[1]}`);
        out.push(`A ${radius} ${radius} 0 0 ${sweep} ${after} ${a[1]}`);
      } else {
        out.push(`L ${a[0]} ${before}`);
        out.push(`A ${radius} ${radius} 0 0 ${sweep} ${a[0]} ${after}`);
      }
    }
    out.push(`L ${b[0]} ${b[1]}`);
  }
  return out.join(" ");
}
