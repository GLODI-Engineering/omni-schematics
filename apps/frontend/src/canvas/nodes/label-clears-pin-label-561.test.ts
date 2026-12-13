/**
 * #561: a block with a pin on every face puts its name on one of them. The name used to clear the
 * stub but not the pin's own label at its tip, so a signal-clamp PID's "PID Controller" sat on
 * its `hi`.
 */
import { describe, expect, it } from "vitest";

import { labelAnchorFor } from "./BlockSymbol";

describe("labelAnchorFor on a crowded face (#561)", () => {
  it("moves a name further out when a pin on that face draws its label", () => {
    const plain = labelAnchorFor("top", 0, 120, 80, true, 80);
    const labelled = labelAnchorFor("top", 0, 120, 80, true, 80, true);
    expect(labelled.y).toBeLessThan(plain.y);
    expect(plain.y - labelled.y).toBeGreaterThanOrEqual(12);

    const below = labelAnchorFor("bottom", 0, 120, 80, true, 80);
    const belowLabelled = labelAnchorFor("bottom", 0, 120, 80, true, 80, true);
    expect(belowLabelled.y).toBeGreaterThan(below.y);
  });

  it("changes nothing on a free face, labelled pins or not", () => {
    expect(labelAnchorFor("top", 0, 120, 80, false, 80, true)).toEqual(
      labelAnchorFor("top", 0, 120, 80, false, 80),
    );
  });
});
