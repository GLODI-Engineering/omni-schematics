/**
 * The two faults a single wire can have on its own, by the same rules the sheet metrics count
 * them (#536): a run through a symbol's body, and a lead that turns back into its own symbol at
 * the pin. The router scores its candidates with these, so what it avoids is exactly what the
 * metrics measure.
 */
export type FaultPoint = [number, number];
export type FaultSide = "left" | "right" | "top" | "bottom";
export interface FaultBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

const OUTWARD: Record<FaultSide, FaultPoint> = {
  left: [-1, 0],
  right: [1, 0],
  top: [0, -1],
  bottom: [0, 1],
};

/** Does the axis-aligned segment pass through the open interior of the box? */
export function crossesInterior(a: FaultPoint, b: FaultPoint, box: FaultBox): boolean {
  const x0 = box.x;
  const x1 = box.x + box.width;
  const y0 = box.y;
  const y1 = box.y + box.height;
  const sx0 = Math.min(a[0], b[0]);
  const sx1 = Math.max(a[0], b[0]);
  const sy0 = Math.min(a[1], b[1]);
  const sy1 = Math.max(a[1], b[1]);
  if (a[1] === b[1]) {
    return a[1] > y0 && a[1] < y1 && sx1 > x0 && sx0 < x1;
  }
  if (a[0] === b[0]) {
    return a[0] > x0 && a[0] < x1 && sy1 > y0 && sy0 < y1;
  }
  return false;
}

/**
 * Does the wire leave the pin at `tip` heading back toward the pin's own body? `next` is the
 * first point after the tip that differs from it. A sideways first segment is allowed: the
 * pin's own stub already leaves the body by one lead length.
 */
export function leadsBackward(tip: FaultPoint, next: FaultPoint, side: FaultSide): boolean {
  const away: FaultPoint = [Math.sign(next[0] - tip[0]), Math.sign(next[1] - tip[1])];
  const out = OUTWARD[side];
  return away[0] === -out[0] && away[1] === -out[1];
}

/** How many bodies the polyline runs through, counting each body once. */
export function bodiesCrossed(points: FaultPoint[], boxes: FaultBox[]): number {
  let count = 0;
  for (const box of boxes) {
    for (let i = 0; i < points.length - 1; i += 1) {
      if (crossesInterior(points[i] as FaultPoint, points[i + 1] as FaultPoint, box)) {
        count += 1;
        break;
      }
    }
  }
  return count;
}

/** How many of the polyline's two ends lead back into their own symbol. */
export function backwardLeads(
  points: FaultPoint[],
  fromSide: FaultSide | null,
  toSide: FaultSide | null,
): number {
  const line = points.filter((p, i) => {
    const prev = points[i - 1];
    return !prev || prev[0] !== p[0] || prev[1] !== p[1];
  });
  if (line.length < 2) return 0;
  let count = 0;
  if (fromSide && leadsBackward(line[0] as FaultPoint, line[1] as FaultPoint, fromSide)) count += 1;
  const last = line.length - 1;
  if (toSide && leadsBackward(line[last] as FaultPoint, line[last - 1] as FaultPoint, toSide)) {
    count += 1;
  }
  return count;
}
