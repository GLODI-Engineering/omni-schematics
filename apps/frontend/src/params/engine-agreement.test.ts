/**
 * Where the editor's §5.2 evaluator and the engine's agree — asserted, so that a change on
 * either side has to come here first.
 *
 * ## Why this file exists instead of a deletion
 *
 * `gsim-core#106` asked the engine to report what a block parameter resolved to, so that
 * `param_expression.ts` could be deleted rather than explained: two implementations of one
 * grammar is what #143 and #153 each cost a release to undo. The engine now reports it —
 * `compile()` carries `block_params`, and since #309 this route does too.
 *
 * The resolution agrees, and the first two blocks below are the measurement. What does not
 * follow is that the readout can be *served* from it, and the third block is why: `block_params`
 * answers for a document that compiled as a whole, while the readout's job is to answer on a
 * sheet the user is still drawing. Those three cases are asserted in the direction they
 * currently hold, in the manner of `file/engine-agreement.test.ts`'s arm 3 — if the engine ever
 * resolves a parameter without needing the rest of the sheet to compile, they go red, and that
 * is the signal that this module can finally go.
 *
 * So the duplication that remains is held to agreement instead of to a comment.
 */

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { beforeAll, describe, expect, it } from "vitest";

import type { Engine } from "@gensim/gsim-wasm/compile";
import { compileDocument } from "@gensim/gsim-wasm/compile";
import { initEngine, resetEngineForTests } from "../engine/engine";
import { tryEvalExpr } from "./param_expression";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const WASM = join(REPO_ROOT, "packages", "gsim-wasm", "pkg", "gsim_wasm_bg.wasm");

let engine: Engine;

beforeAll(async () => {
  resetEngineForTests();
  // The bytes are read rather than fetched: `engine/engine.test.ts` explains why a
  // `wasm-pack --target web` bundle needs this under jsdom.
  engine = await initEngine(new Uint8Array(readFileSync(WASM)));
}, 30_000);

/** Sheet parameters, in the document's own shape. */
type SheetParams = { name: string; value: string | number }[];

/**
 * The smallest sheet that compiles: a source, a resistor and a ground.
 *
 * The resistor's `R` is the parameter under test. It has to be a *compiling* sheet, because
 * `block_params` is a product of a successful compile and of nothing else — which is the
 * constraint this file ends up recording.
 */
function sheet(params: SheetParams, r: string | number) {
  const block = (
    id: string,
    type: string,
    paradigm: string,
    position: [number, number],
    blockParams: Record<string, string | number>,
  ) => ({
    id,
    type,
    paradigm,
    domain: "physical-electrical",
    fidelity: "ideal",
    position,
    rotation: 0,
    mirror: "none",
    params: blockParams,
    ic: {},
  });
  const wire = (id: string, from: [string, string], to: [string, string]) => ({
    id,
    from: { block: from[0], port: from[1] },
    to: { block: to[0], port: to[1] },
    kind: "physical-electrical",
    waypoints: [],
    pinned: false,
    net: null,
  });
  return {
    id: "agreement",
    name: "agreement",
    grid: 10,
    params,
    blocks: [
      block("vin", "source.voltage.dc", "physical-network", [0, 0], { V: 10 }),
      block("rload", "passive.resistor", "physical-network", [100, 0], { R: r }),
      block("gnd", "routing.ground", "routing", [50, 100], {}),
    ],
    wires: [
      wire("w1", ["vin", "p"], ["rload", "p"]),
      wire("w2", ["rload", "n"], ["gnd", "gnd"]),
      wire("w3", ["vin", "n"], ["gnd", "gnd"]),
    ],
    subckt_defs: [],
    lines: [],
    nets: [],
    simulation: {
      default_analysis: "tran",
      analyses: [{ id: "tran", type: "TRAN", t_start: 0, t_end: 1e-3, t_step: 1e-6 }],
    },
    metadata: {},
  };
}

/** What the engine resolved `rload.R` to, for a parameter written `value`. */
function engineResolved(value: string | number, params: SheetParams = []) {
  return compileDocument(engine, sheet(params, value)).blockParams.rload?.R;
}

/** What the editor's own evaluator makes of the same string, as the inspector asks it. */
function editorResolved(expr: string, params: Record<string, number> = {}) {
  return tryEvalExpr(expr, params);
}

describe("the engine and the editor resolve §5.2 the same way", () => {
  // The corpus `param_expression.test.ts` defines, which is the acceptance list FE-52 was
  // written against. Each case is evaluated by *both* implementations and the two answers
  // compared to each other -- not to a number recorded here, which would let them drift
  // together.
  const CORPUS = [
    "1 + 2",
    "3 * 4",
    "2 ** 3",
    "-5",
    "+5",
    "(1 + 2) * 3",
    "10 / 4",
    "2 ** 3 ** 2",
    "1 + 2 * 3",
    "sin(pi/2)",
    "cos(0)",
    "tan(0)",
    "exp(1)",
    "log(e)",
    "log10(100)",
    "sqrt(9)",
    "abs(-7)",
    "min(3, 5)",
    "max(3, 5)",
    "pow(2, 10)",
    "pi",
    "e",
  ];

  it.each(CORPUS)("{%s} resolves to the same number on both sides", (expr) => {
    const fromEngine = engineResolved(`{${expr}}`);
    const fromEditor = editorResolved(expr);

    expect(fromEditor).not.toBeNull();
    expect(typeof fromEngine).toBe("number");
    // Both evaluate in f64 but through different libm implementations, so the agreement is to
    // within a few ULP rather than bit for bit: `exp(1)` is 2.7182818284590455 in Rust and
    // 2.718281828459045 in JavaScript. A relative tolerance, because the corpus spans 0 to 1024.
    const engineValue = fromEngine as number;
    const editorValue = fromEditor as number;
    const scale = Math.max(Math.abs(engineValue), Math.abs(editorValue), 1);
    expect(Math.abs(engineValue - editorValue) / scale).toBeLessThan(1e-12);
  });

  it("a sheet parameter is read the same way by both", () => {
    expect(engineResolved("{Rload * 2}", [{ name: "Rload", value: 1000 }])).toBe(2000);
    expect(editorResolved("Rload * 2", { Rload: 1000 })).toBe(2000);
  });

  it("a bare identifier is a reference on both sides, not an error", () => {
    // The inspector's third input form (`resolveDisplay`'s identifier branch).
    expect(engineResolved("Rload", [{ name: "Rload", value: 1000 }])).toBe(1000);
    expect(editorResolved("Rload", { Rload: 1000 })).toBe(1000);
  });

  it("a chain of sheet parameters resolves, however it is ordered", () => {
    // `Rhalf` is written before the `Rload` it depends on, which is the case
    // `resolveModelParams`'s iterate-until-stable loop exists for.
    const params: SheetParams = [
      { name: "Rhalf", value: "{Rload / 2}" },
      { name: "Rload", value: 1000 },
    ];
    expect(compileDocument(engine, sheet(params, "{Rhalf}")).params).toEqual({
      Rload: 1000,
      Rhalf: 500,
    });
    expect(engineResolved("{Rhalf}", params)).toBe(500);
  });
});

describe("the engine refuses what the corpus requires to be refused", () => {
  // FE-52's "disallowed expressions": the editor throws (so `tryEvalExpr` returns null). The
  // engine refuses the compile outright, and says more than the editor can -- it names the
  // block and the parameter, because it knows them.
  const DISALLOWED: [string, RegExp][] = [
    ["obj.attr", /attribute access/i],
    ["arr[0]", /subscript/i],
    ["1 < 2", /comparison/i],
  ];

  it.each(DISALLOWED)("{%s} is refused, naming the block and the parameter", (expr, reason) => {
    expect(editorResolved(expr)).toBeNull();
    expect(() => engineResolved(`{${expr}}`)).toThrow(reason);
    expect(() => engineResolved(`{${expr}}`)).toThrow(/block 'rload' parameter 'R'/);
  });

  it("a parameter cycle is refused, naming the cycle", () => {
    const params: SheetParams = [
      { name: "a", value: "{b}" },
      { name: "b", value: "{a}" },
    ];
    expect(() => compileDocument(engine, sheet(params, "{a}"))).toThrow(/a -> b -> a/);
  });

  it("a parameter that is not declared is refused, naming what the sheet does declare", () => {
    expect(() => engineResolved("{nope}", [{ name: "Rload", value: 1000 }])).toThrow(/nope/);
    expect(editorResolved("nope", { Rload: 1000 })).toBeNull();
  });
});

describe("why block_params cannot serve the readout yet", () => {
  // Asserted in the direction they hold today. Each one going red means the engine can answer
  // about a parameter without the rest of the sheet being answerable -- which is the signal
  // that `param_expression.ts` can be deleted and the readout served from the engine
  // (gsim-core#106).

  it("a sheet with one wire still undrawn has no reply at all, though the parameter is fine", () => {
    const model = sheet([], "{3 + 4}");
    model.wires = model.wires.filter((w) => w.id !== "w2");
    expect(() => compileDocument(engine, model)).toThrow(/needs a node/);
    // The editor answers anyway, which is the whole reason the readout works mid-drawing.
    expect(editorResolved("3 + 4")).toBe(7);
  });

  it("one bad parameter on another block takes every readout on the sheet with it", () => {
    const model = sheet([], "{3 + 4}");
    const vin = model.blocks.find((b) => b.id === "vin");
    if (vin === undefined) throw new Error("the fixture has a vin block");
    vin.params.V = "{nope}";
    expect(() => compileDocument(engine, model)).toThrow(/block 'vin' parameter 'V'/);
    expect(editorResolved("3 + 4")).toBe(7);
  });

  it("a half-typed expression is carried through verbatim rather than refused", () => {
    // So a caller cannot read `block_params` as "a number or a refusal": it is also, sometimes,
    // the text back again. The inspector hides the readout for this case, and a consumer of
    // `blockParams` has to reach the same conclusion by testing the type.
    expect(engineResolved("{3 +")).toBe("{3 +");
    expect(editorResolved("3 +")).toBeNull();
  });
});

describe("the route carries what the engine resolved", () => {
  it("block_params names every parameter of every block, defaults included", () => {
    // `rload` sets only `R`; `vin` sets only `V`. Both come back complete, which is what makes
    // this answerable without the catalogue.
    const out = compileDocument(engine, sheet([], 5));
    expect(out.blockParams.rload).toEqual({ R: 5 });
    expect(out.blockParams.vin).toEqual({ V: 10 });
  });

  it("params is the sheet's own table, resolved, and empty when it has none", () => {
    expect(compileDocument(engine, sheet([], 5)).params).toEqual({});
  });

  it("the netlist carries the same number the readout would show", () => {
    // The point of asking the engine at all: one pass produced both, so they cannot disagree.
    const out = compileDocument(engine, sheet([{ name: "Rload", value: 1000 }], "{Rload * 2}"));
    expect(out.blockParams.rload?.R).toBe(2000);
    expect(out.netlist).toMatch(/^rload \S+ \S+ 2000$/m);
  });
});
