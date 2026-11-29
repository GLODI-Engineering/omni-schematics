/**
 * Which blocks a compile refusal is about (#260).
 *
 * The rule under test is the conservative one: a wrong block id on a Problems entry sends a
 * user to read code that is fine while the broken one sits unmarked, so this answers only when
 * the document makes the answer plain.
 */
import { describe, expect, it } from "vitest";

import { blocksForRefusal, defineNamedIn } from "./compile-failure-blocks";

const REFUSAL =
  "underivable-define: define 'L_F' is built from model parameter 'L_f', and that parameter is not in this sheet. Refusing to build rather than guess";

const blocks = [{ id: "CTRL", build: "ctrl" }, { id: "MOD", build: "modulator" }, { id: "R1" }];

describe("the define a refusal names", () => {
  it("reads it out of the engine's own sentence", () => {
    expect(defineNamedIn(REFUSAL)).toBe("L_F");
  });

  it("says nothing for a message that names none, rather than inventing one", () => {
    expect(defineNamedIn("floating-port: block 'R1' port 'p' is not wired")).toBeNull();
  });
});

describe("the blocks a refusal is about", () => {
  it("names only the step's own blocks when the define is declared on one step", () => {
    const plan = {
      defines: [],
      steps: [
        { id: "ctrl", defines: [{ name: "L_F" }] },
        { id: "modulator", defines: [{ name: "F_SW" }] },
      ],
    };
    expect(blocksForRefusal(REFUSAL, plan, blocks)).toEqual(["CTRL"]);
  });

  it("names every built block when the define is the plan's, because every one carries it", () => {
    const plan = { defines: [{ name: "L_F" }], steps: [{ id: "ctrl" }, { id: "modulator" }] };
    expect(blocksForRefusal(REFUSAL, plan, blocks)).toEqual(["CTRL", "MOD"]);
  });

  it("never names a block that is not built at all", () => {
    const plan = { defines: [{ name: "L_F" }], steps: [{ id: "ctrl" }] };
    expect(blocksForRefusal(REFUSAL, plan, blocks)).not.toContain("R1");
  });

  it("says nothing when the define belongs to no step and no plan entry", () => {
    const plan = { defines: [{ name: "OTHER" }], steps: [{ id: "ctrl", defines: [] }] };
    expect(blocksForRefusal(REFUSAL, plan, blocks)).toEqual([]);
  });

  it("says nothing for a sheet with no plan, and for a refusal about something else", () => {
    expect(blocksForRefusal(REFUSAL, undefined, blocks)).toEqual([]);
    expect(blocksForRefusal("floating-port: block 'R1' port 'p'", { defines: [] }, blocks)).toEqual(
      [],
    );
  });
});
