/**
 * #487: every independent voltage source marks its `+` terminal.
 *
 * The DC source had `+` and `−` (#380); a SIN, PULSE or PWL source drew only its waveform, so
 * its polarity could not be read from the sheet. The mark sits on the `p` side (x < 30 in the
 * symbol's own frame, where `p` is the left lead), outside the counter-rotated pictogram.
 */
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { SCHEMATIC_SYMBOLS } from "./component-symbols";

const VOLTAGE_SOURCES = Object.keys(SCHEMATIC_SYMBOLS).filter(
  (type) => /(^|\.)source\.voltage[._]/.test(type) && !type.endsWith(".signal"),
);

describe("voltage source polarity (#487)", () => {
  it("covers the waveform sources", () => {
    expect(VOLTAGE_SOURCES).toEqual(
      expect.arrayContaining(["source.voltage.dc", "source.voltage.sin", "source.voltage.pulse"]),
    );
  });

  for (const type of VOLTAGE_SOURCES) {
    for (const rotation of [0, 90] as const) {
      it(`${type} marks + on the p side at ${rotation}°`, () => {
        const symbol = SCHEMATIC_SYMBOLS[type];
        const { container } = render(
          <svg>{symbol?.render({ width: 60, height: 40, rotation, mirror: "none" } as never)}</svg>,
        );
        const plus = [...container.querySelectorAll("text")].find((t) => t.textContent === "+");
        expect(plus, `${type} draws no +`).toBeTruthy();
        expect(Number(plus?.getAttribute("x"))).toBeLessThan(30);
        expect(plus?.closest("[data-polarity]")).not.toBeNull();
        expect(plus?.closest('g[transform*="translate(30 20)"]')).toBeNull();
      });
    }
  }
});
