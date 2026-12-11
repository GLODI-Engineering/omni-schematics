/**
 * The block-metadata schema accepts gsim-core#186's `visible_when`, on a component's own params
 * and on a tier's, and refuses the malformed shapes (#464).
 *
 * The production validator is the precompiled one, so a stale `generated/validators` would fail
 * here rather than blank the library at load.
 */
import { describe, expect, it } from "vitest";

import { validateBlockMetadataSchema as validate } from "../generated/validators/block-metadata.js";

function pid(visibleWhen: unknown) {
  return {
    name: "control.pid",
    label: "PID",
    paradigm: "signal-flow",
    domain: "signal",
    params: [
      {
        name: "structure",
        label: "Structure",
        type: "enum",
        choices: ["pi", "pid"],
        default: "pid",
      },
      { name: "ti", label: "Ti", type: "number", default: 1, visible_when: visibleWhen },
    ],
    fidelities: [
      {
        tier: "ideal",
        ports: [],
        params: [
          { id: "structure", type: "enum", choices: ["pi", "pid"], default: "pid" },
          { id: "ti", type: "number", default: 1, visible_when: visibleWhen },
        ],
        doc: "A PID controller.",
      },
    ],
  };
}

describe("visible_when in block-metadata.schema.json", () => {
  it("is accepted as gsim-core declares it", () => {
    expect(validate(pid({ structure: ["pi", "pid"], form: ["ideal"] }))).toBe(true);
  });

  it.each([
    ["an empty condition", {}],
    ["an empty list of values", { structure: [] }],
    ["a value that is not a list", { structure: "pi" }],
    ["a repeated value", { structure: ["pi", "pi"] }],
    ["a non-string value", { structure: [1] }],
    ["a key that is not a parameter name", { "1structure": ["pi"] }],
  ])("refuses %s", (_label, condition) => {
    expect(validate(pid(condition))).toBe(false);
  });
});
