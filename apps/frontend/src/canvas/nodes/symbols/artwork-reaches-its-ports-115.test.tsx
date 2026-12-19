/**
 * A drawing's body reaches every port its component declares (#115).
 *
 * `math.fn1`, `math.fn2` and `math.fn3` share one drawing and do not share a box: 60x40 with one
 * input, 60x44 with two, 60x66 with three. The drawing painted a fixed 48x28 body, so on the
 * taller two the body stopped short of the lower ports and their leads were arrows floating in
 * empty space. Nothing failed: the artwork is not checked against the catalogue that positions
 * the pins, and the two halves had only ever been compared by eye, in a note that turned out to
 * name the wrong three components.
 *
 * This is that comparison, mechanically: render each drawing at its own component's box and
 * assert the ink reaches the offset of every port. It is the same question the renders in #115
 * answered, asked without a browser.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { loadCatalogFromManifest } from "../../../library/catalog";
import { getSchematicSymbol } from "../component-symbols";

/** Every numeric x and y an element contributes, by element kind. */
function inkExtent(markup: string): { x: [number, number]; y: [number, number] } {
  const xs: number[] = [];
  const ys: number[] = [];
  const num = (raw: string | undefined) => (raw === undefined ? Number.NaN : Number(raw));
  const attr = (tag: string, name: string) =>
    num(new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1]);

  // A `path` would need a `d` parser to measure, and a drawing that silently measured as empty
  // would make this test pass by reading nothing. None of the drawings here uses one.
  expect(
    markup,
    "this test cannot measure a <path>; teach it or exclude the drawing",
  ).not.toContain("<path");

  for (const tag of markup.match(/<(rect|line|polygon|circle)\b[^>]*>/g) ?? []) {
    if (tag.startsWith("<rect")) {
      const x = attr(tag, "x");
      const y = attr(tag, "y");
      xs.push(x, x + attr(tag, "width"));
      ys.push(y, y + attr(tag, "height"));
    } else if (tag.startsWith("<line")) {
      xs.push(attr(tag, "x1"), attr(tag, "x2"));
      ys.push(attr(tag, "y1"), attr(tag, "y2"));
    } else if (tag.startsWith("<circle")) {
      const r = attr(tag, "r");
      xs.push(attr(tag, "cx") - r, attr(tag, "cx") + r);
      ys.push(attr(tag, "cy") - r, attr(tag, "cy") + r);
    } else {
      const points = /\bpoints="([^"]*)"/.exec(tag)?.[1] ?? "";
      for (const pair of points.trim().split(/\s+/)) {
        const [px, py] = pair.split(",").map(Number);
        xs.push(px);
        ys.push(py);
      }
    }
  }
  const clean = (v: number[]) => v.filter((n) => Number.isFinite(n));
  const cx = clean(xs);
  const cy = clean(ys);
  expect(cx.length, "no measurable ink in this drawing").toBeGreaterThan(0);
  return { x: [Math.min(...cx), Math.max(...cx)], y: [Math.min(...cy), Math.max(...cy)] };
}

/** Within a unit: artwork is drawn on whole numbers, and a stroke is about two units wide. */
const TOUCHING = 1;

/**
 * Does any element meet the box's `side` edge at `offset` along it? A rect counts when it spans
 * the edge's coordinate and the offset; a line or a polygon when one of its points is on the
 * edge at that offset.
 */
function touchesEdgeAt(
  markup: string,
  side: string,
  offset: number,
  width: number,
  height: number,
): boolean {
  const attr = (tag: string, name: string) =>
    Number(new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1]);
  const vertical = side === "left" || side === "right";
  const edge = side === "left" || side === "top" ? 0 : vertical ? width : height;
  // `across` is the coordinate the edge is at; `along` the one the offset is measured in.
  const onEdge = (across: number) => Math.abs(across - edge) <= TOUCHING;
  const atOffset = (along: number) => Math.abs(along - offset) <= TOUCHING;
  const point = (x: number, y: number) =>
    vertical ? onEdge(x) && atOffset(y) : onEdge(y) && atOffset(x);

  for (const tag of markup.match(/<(rect|line|polygon|circle)\b[^>]*>/g) ?? []) {
    if (tag.startsWith("<rect")) {
      const x = attr(tag, "x");
      const y = attr(tag, "y");
      const x2 = x + attr(tag, "width");
      const y2 = y + attr(tag, "height");
      const spansOffset = vertical
        ? offset >= y - TOUCHING && offset <= y2 + TOUCHING
        : offset >= x - TOUCHING && offset <= x2 + TOUCHING;
      const spansEdge = vertical
        ? onEdge(x) || onEdge(x2) || (x < edge && x2 > edge)
        : onEdge(y) || onEdge(y2) || (y < edge && y2 > edge);
      if (spansOffset && spansEdge) return true;
    } else if (tag.startsWith("<line")) {
      if (point(attr(tag, "x1"), attr(tag, "y1")) || point(attr(tag, "x2"), attr(tag, "y2"))) {
        return true;
      }
    } else if (tag.startsWith("<polygon")) {
      const points = /\bpoints="([^"]*)"/.exec(tag)?.[1] ?? "";
      for (const pair of points.trim().split(/\s+/)) {
        const [px, py] = pair.split(",").map(Number);
        if (point(px, py)) return true;
      }
    }
  }
  return false;
}

/**
 * The five types #115 was opened about. Three of them — `source.dependent.cccs`/`ccvs` and
 * `math.fn1` — were already right; the note that said otherwise was stale, and they are here so
 * that stays checked rather than remembered.
 */
const TYPES = [
  "math.fn1",
  "math.fn2",
  "math.fn3",
  "source.dependent.cccs",
  "source.dependent.ccvs",
];

describe("a drawing's body reaches the ports its component declares", () => {
  const catalog = loadCatalogFromManifest();

  for (const type of TYPES) {
    it(`${type}`, () => {
      const metadata = catalog[type];
      expect(metadata, `${type} is not in the catalogue`).toBeDefined();
      const [width, height] = metadata.symbol.bbox;

      const symbol = getSchematicSymbol(type);
      expect(symbol, `no drawing registered for ${type}`).toBeDefined();
      // biome-ignore lint/style/noNonNullAssertion: asserted defined above
      const markup = renderToStaticMarkup(symbol!.render({ width, height, params: {} }));
      const extent = inkExtent(markup);

      for (const port of [...metadata.ports.inputs, ...metadata.ports.outputs]) {
        const side = port.side ?? "left";
        const offset = port.offset;
        if (offset === undefined) continue;
        const acrossIsVertical = side === "left" || side === "right";
        const [lo, hi] = acrossIsVertical ? extent.y : extent.x;

        // Along the side the port sits on: the pin's offset is within the ink.
        expect(
          offset >= lo && offset <= hi,
          `${type}: port '${port.id}' sits at ${offset} on the ${side}, outside the artwork's ${
            acrossIsVertical ? "vertical" : "horizontal"
          } span ${lo}..${hi} — its lead floats clear of the body`,
        ).toBe(true);

        // And at it: some ink touches the edge *at this port's offset*. Reaching the edge
        // somewhere is not enough -- a body inset from the edge with one terminal stub at one
        // fixed offset reaches it only there, and leaves every port at any other offset with a
        // gap between pin and body. That is the other half of what #115 looked at.
        expect(
          touchesEdgeAt(markup, side, offset, width, height),
          `${type}: nothing in the artwork meets the ${side} edge at ${offset}, where port ` +
            `'${port.id}' is — there is a gap between the pin and the body`,
        ).toBe(true);
      }
    });
  }
});
