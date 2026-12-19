/**
 * Artwork only. What this component *is* — ports, bbox, params, what it
 * compiles to — lives in its `metadata.yaml` and in gsim-core's compile
 * registry, and is not affected by anything in this file.
 *
 * Drawn from IEC 60617 / IEEE 315 convention, not ported from earlier
 * artwork.
 */
import type { ReactNode } from "react";

import {
  type DrawContext,
  FILL,
  STROKE,
  SW,
  type SymbolDrawing,
  SymbolLabel,
} from "../symbol-drawing";

/** An instance parameter as display text, for a drawing that shows a value. */
function param(ctx: DrawContext, key: string, fallback: string): string {
  const raw = ctx.params[key];
  if (raw === undefined || raw === null || raw === "") return fallback;
  return String(raw);
}
function draw(ctx: DrawContext): ReactNode {
  // The box is the component's own, not a constant. Three components share this artwork and
  // their boxes differ: `math.fn1` is 60x40 with one input, `math.fn2` 60x44 with two, and
  // `math.fn3` 60x66 with three. Drawn at a fixed 48x28 body inset into a 60x40 box, the body
  // reached none of the taller two's ports -- rendered, `fn3`'s second and third inputs and its
  // output were arrows floating in empty space below a box that stopped short of them (#115).
  //
  // It fills the box, as a generic catalogue block does, so a port on any edge at any offset
  // meets the body. That also makes the two fixed terminal stubs this used to draw unnecessary:
  // they ran from the edge to the inset body at y=20, which was the one offset `fn2` and `fn3`
  // do not have a port at.
  const { width, height } = ctx;
  return (
    <g>
      <rect
        x={0}
        y={0}
        width={width}
        height={height}
        fill={FILL}
        stroke={STROKE}
        strokeWidth={SW}
      />
      <SymbolLabel ctx={ctx} x={width / 2} y={height / 2} size="lg" maxWidth={width - 18}>
        {param(ctx, "name", "f(x)")}
      </SymbolLabel>
    </g>
  );
}

const drawing: SymbolDrawing = { draw };
export default drawing;
