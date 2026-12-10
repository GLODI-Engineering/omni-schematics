/**
 * #379: a named input's label clears the arrowhead of the wire landing on it.
 *
 * The signal arrowhead (`#gensim-signal-arrow` in Canvas.tsx) is 16 units tall
 * and centred on the wire, so it reaches 8 units above the lead. The label's
 * baseline has to sit above that, with room for the glyphs' descent.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Port } from "./Port";

const CANVAS = readFileSync(path.resolve(process.cwd(), "src/canvas/Canvas.tsx"), "utf8");

/** Half the arrowhead's height, read from the marker the canvas defines. */
function arrowHalfHeight(): number {
  const marker = CANVAS.slice(CANVAS.indexOf('id="gensim-signal-arrow"'));
  const height = Number(/markerHeight=\{(\d+)\}/.exec(marker)?.[1]);
  if (!Number.isFinite(height)) throw new Error("no markerHeight on the signal arrow");
  return height / 2;
}

function labelBaseline(side: "left" | "right"): number {
  const { container } = render(
    <svg>
      <Port
        id="in1"
        x={0}
        y={0}
        kind={{ domain: "signal" }}
        direction="in"
        side={side}
        label="in1"
      />
    </svg>,
  );
  const text = [...container.querySelectorAll("text")].find((t) => t.textContent === "in1");
  if (!text) throw new Error("no label");
  return Number(text.getAttribute("y"));
}

describe("a port label clears the incoming arrowhead (#379)", () => {
  for (const side of ["left", "right"] as const) {
    it(`sits above the arrowhead's top edge on a ${side} port`, () => {
      // 2 units of the 11-unit font's descent below the baseline.
      expect(labelBaseline(side) + 2).toBeLessThanOrEqual(-arrowHalfHeight());
    });
  }
});
