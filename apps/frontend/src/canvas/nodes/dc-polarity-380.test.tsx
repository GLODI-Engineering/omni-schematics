/**
 * #380: a DC source's `+` sits beside its `p` terminal at every rotation.
 *
 * `p` is the left lead (x = 0) and `n` the right (x = 60) in the symbol's own
 * frame. The glyphs are placed in that frame, so they turn with the part; only
 * each glyph's lettering is held upright, about its own centre. Before, the
 * pair was counter-rotated as one picture, which kept them side by side on an
 * upright source.
 */
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { SCHEMATIC_SYMBOLS } from "./component-symbols";

function glyphs(rotation: 0 | 90 | 180 | 270) {
  const symbol = SCHEMATIC_SYMBOLS["source.voltage.dc"];
  if (!symbol) throw new Error("no DC source symbol");
  const { container } = render(
    <svg>{symbol.render({ width: 60, height: 40, rotation, mirror: "none" } as never)}</svg>,
  );
  const find = (glyph: string) => {
    const text = [...container.querySelectorAll("text")].find((t) => t.textContent === glyph);
    if (!text) throw new Error(`no ${glyph}`);
    return {
      x: Number(text.getAttribute("x")),
      // The counter-rotation, when there is one, is about the glyph's own anchor.
      turn: text.parentElement?.getAttribute("transform") ?? "",
      inPolarity: !!text.closest('[data-polarity="dc"]'),
    };
  };
  return { plus: find("+"), minus: find("−") };
}

describe("DC source polarity (#380)", () => {
  for (const rotation of [0, 90, 180, 270] as const) {
    it(`puts + on the p side and − on the n side at ${rotation}°`, () => {
      const { plus, minus } = glyphs(rotation);
      expect(plus.x).toBeLessThan(30);
      expect(minus.x).toBeGreaterThan(30);
      expect(plus.inPolarity && minus.inPolarity).toBe(true);
      if (rotation !== 0) {
        expect(plus.turn).toContain(`translate(${plus.x} `);
        expect(minus.turn).toContain(`translate(${minus.x} `);
      }
    });
  }

  it("is not inside the counter-rotated pictogram group", () => {
    const symbol = SCHEMATIC_SYMBOLS["source.voltage.dc"];
    const { container } = render(
      <svg>{symbol?.render({ width: 60, height: 40, rotation: 90, mirror: "none" } as never)}</svg>,
    );
    const plus = [...container.querySelectorAll("text")].find((t) => t.textContent === "+");
    // The pictogram slot is counter-rotated about the circle's centre (30, 20).
    expect(plus?.closest('g[transform*="translate(30 20)"]')).toBeNull();
  });
});
