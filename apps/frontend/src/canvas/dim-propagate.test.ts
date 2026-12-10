import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { Engine } from "@gensim/gsim-wasm/compile";
import { beforeAll, describe, expect, it } from "vitest";

import { initEngine } from "../engine/engine";
import { type PropagateModel, propagate as propagateWith } from "./dim-propagate";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const WASM = join(REPO_ROOT, "packages", "gsim-wasm", "pkg", "gsim_wasm_bg.wasm");

// The engine reads every signature (#421); these tests walk the graph it describes.
let engine: Engine;
beforeAll(async () => {
  engine = await initEngine(new Uint8Array(readFileSync(WASM)));
});
const propagate = (model: PropagateModel) => propagateWith(model, engine);

function expectDimMap(result: ReturnType<typeof propagate>): Map<string, number[]> {
  expect(result instanceof Map).toBe(true);
  if (!(result instanceof Map)) throw new Error(`Expected Map result, got ${result.error}`);
  return result;
}

describe("FE-65: dim-propagate", () => {
  it("test_propagate_scalar: a constant=1 → gain → scope chain produces dim [1] on every wire", () => {
    const model: PropagateModel = {
      blocks: [
        { id: "c1", type: "signal-flow.source.constant", params: { value: 1 } },
        { id: "g1", type: "signal-flow.math.gain", params: { k: 2 } },
        { id: "s1", type: "signal-flow.sink.scope" },
      ],
      wires: [
        { id: "w1", from: { block: "c1", port: "out" }, to: { block: "g1", port: "in" } },
        { id: "w2", from: { block: "g1", port: "out" }, to: { block: "s1", port: "in" } },
      ],
    };

    const dims = expectDimMap(propagate(model));
    expect(dims.get("w1")).toEqual([1]);
    expect(dims.get("w2")).toEqual([1]);
  });

  /*
   * The three tests that stood here asserted vector widths -- [3] through a
   * gain, [5] out of a mux, [2]+[3] out of a demux -- from a
   * `signal-flow.source.constant` carrying `value: [1, 2, 3]`.
   *
   * That document cannot exist. The catalogue declares `source.const` as
   * `{"out": "[1]"}` with `value` of type `number`: this engine has no vector
   * constant. The tests passed only because the catalogue had no signatures at
   * all before gsim-core 0.6.3 and the editor's own `BUILTIN_PORT_SIGS`
   * fallback inferred a width from the array literal -- an inference about a
   * sheet nobody could draw.
   *
   * They are replaced below by what is true and worth guarding: propagation
   * carries the declared width and does not invent one. A width that depends on
   * a parameter became expressible with gsim-core#96: `control.state_space`
   * declares its output `rows(c)`, and the tests after this one check it.
   */
  it("gives a state-space output the width of C's rows, and carries it downstream (#413)", () => {
    // `control.state_space` declares `out0: rows(c)` (gsim-core#96): one vector y, as wide as C
    // has rows. A 3-row C is a [3] signal through the gain.
    const model: PropagateModel = {
      blocks: [
        {
          id: "ss",
          type: "control.state_space",
          params: { a: [[0]], b: [[1]], c: [[1], [2], [3]], d: [[0], [0], [0]] },
        },
        { id: "g1", type: "control.gain", params: { k: 2 } },
      ],
      wires: [
        { id: "w1", from: { block: "ss", port: "out0" }, to: { block: "g1", port: "in" } },
        { id: "w2", from: { block: "g1", port: "out" }, to: { block: "g1x", port: "in" } },
      ],
    };

    const dims = expectDimMap(propagate(model));
    expect(dims.get("w1")).toEqual([3]);
    expect(dims.get("w2")).toEqual([3]);
  });

  it("counts a flat C as one row, as gsim-core does", () => {
    const model: PropagateModel = {
      blocks: [{ id: "ss", type: "control.state_space", params: { c: [1, 0] } }],
      wires: [{ id: "w1", from: { block: "ss", port: "out0" }, to: { block: "x", port: "in" } }],
    };
    expect(expectDimMap(propagate(model)).get("w1")).toEqual([1]);
  });

  it("gives no width, rather than a guessed one, when C is missing", () => {
    const model: PropagateModel = {
      blocks: [{ id: "ss", type: "control.state_space", params: {} }],
      wires: [{ id: "w1", from: { block: "ss", port: "out0" }, to: { block: "x", port: "in" } }],
    };
    const result = propagate(model);
    expect(result instanceof Map && result.has("w1")).toBe(false);
  });

  it("carries the declared width along a chain, and invents none", () => {
    const model: PropagateModel = {
      blocks: [
        { id: "c1", type: "signal-flow.source.constant", params: { value: 3 } },
        { id: "g1", type: "signal-flow.math.gain", params: { k: 2 } },
        { id: "s1", type: "signal-flow.sink.scope" },
      ],
      wires: [
        { id: "w1", from: { block: "c1", port: "out" }, to: { block: "g1", port: "in" } },
        { id: "w2", from: { block: "g1", port: "out" }, to: { block: "s1", port: "in" } },
      ],
    };

    const dims = expectDimMap(propagate(model));
    // The source declares [1]; the gain is `in: inherit` / `out: from(in)`, so
    // the width it passes on is the one it was given rather than one of its own.
    expect(dims.get("w1")).toEqual([1]);
    expect(dims.get("w2")).toEqual([1]);
  });

  it("does not read a width out of a parameter's array literal", () => {
    // The precise regression: an array in `params.value` must not become a
    // width, because the card the engine compiles takes a scalar there. A
    // propagation that guessed [3] here would draw a label no run could match.
    const model: PropagateModel = {
      blocks: [
        { id: "c1", type: "signal-flow.source.constant", params: { value: [1, 2, 3] } },
        { id: "s1", type: "signal-flow.sink.scope" },
      ],
      wires: [{ id: "w1", from: { block: "c1", port: "out" }, to: { block: "s1", port: "in" } }],
    };

    expect(expectDimMap(propagate(model)).get("w1")).toEqual([1]);
  });

  it.todo("a vector source widens a chain — needs gsim-core#96");

  it("test_propagate_signal_specification_pins: signal_specification dim=[4] pins downstream inherit chain to [4]", () => {
    const model: PropagateModel = {
      blocks: [
        { id: "c1", type: "signal-flow.source.constant", params: { value: [1, 2, 3] } },
        {
          id: "spec",
          type: "signal-flow.attributes.signal_specification",
          params: { dim: [4] },
        },
        { id: "g1", type: "signal-flow.math.gain", params: { k: 2 } },
        { id: "s1", type: "signal-flow.sink.scope" },
      ],
      wires: [
        { id: "w1", from: { block: "c1", port: "out" }, to: { block: "spec", port: "in" } },
        { id: "w2", from: { block: "spec", port: "out" }, to: { block: "g1", port: "in" } },
        { id: "w3", from: { block: "g1", port: "out" }, to: { block: "s1", port: "in" } },
      ],
    };

    const dims = expectDimMap(propagate(model));
    expect(dims.get("w2")).toEqual([4]);
    expect(dims.get("w3")).toEqual([4]);
  });

  it("test_dim_loop_detection: an inherit cycle raises DimLoopError naming all blocks in the cycle", () => {
    const model: PropagateModel = {
      blocks: [
        { id: "g1", type: "signal-flow.math.gain", params: { k: 1 } },
        { id: "g2", type: "signal-flow.math.gain", params: { k: 1 } },
      ],
      wires: [
        { id: "w1", from: { block: "g1", port: "out" }, to: { block: "g2", port: "in" } },
        { id: "w2", from: { block: "g2", port: "out" }, to: { block: "g1", port: "in" } },
      ],
    };

    const result = propagate(model);
    expect(result instanceof Map).toBe(false);
    if (result instanceof Map) return;

    expect(result.error).toBe("dim-loop");
    const cycleText = result.cycle.join(" ");
    expect(cycleText).toContain("g1");
    expect(cycleText).toContain("g2");
  });
});

describe("without the engine (#421)", () => {
  it("knows no dims rather than guessing them", () => {
    const model: PropagateModel = {
      blocks: [{ id: "c1", type: "signal-flow.source.constant", params: { value: [1, 2, 3] } }],
      wires: [],
    };
    expect(propagateWith(model, null)).toEqual(new Map());
  });
});
