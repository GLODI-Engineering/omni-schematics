/**
 * The readout route and the compile route, held to each other.
 *
 * ## What this file was, and what it is now
 *
 * It used to hold *two implementations of §5.2* to each other: the engine's, and 295 lines of
 * lexer and recursive-descent parser in `params/param_expression.ts`. That module existed
 * because the engine could not answer the question the inspector's resolved-value readout asks —
 * `compile().blockParams` is a product of a successful **whole-document** compile, and the
 * readout answers while a sheet is still being drawn. Three cases recorded what that cost, under
 * a heading that said "why block_params cannot serve the readout yet", asserted in the direction
 * they then held and written to go red when the engine grew a narrower door.
 *
 * `gsim-core` 0.13.0 grew it (`resolveParams`), those three went red, and `param_expression.ts`
 * is **deleted**. There is one implementation of §5.2 now, which is what `gsim-core#106` and
 * omni#329 were for.
 *
 * ## So what is still worth asserting
 *
 * Two *entry points* into that one implementation. The readout asks `resolveParams`; the Run
 * button asks `compile`. A user reads a number from the first and gets a netlist from the
 * second, so the two must agree — and because they share the engine's substitution pass, they
 * agree exactly rather than to within a few ULP, which is itself the thing to assert: a
 * tolerance here would hide a second code path appearing.
 *
 * The corpus below is the one the deleted module's own tests defined (FE-52's acceptance list),
 * kept because it is the list a user's expressions actually come from. It is no longer compared
 * against a second evaluator; it is compared across the two routes, and neither answer is
 * recorded in this file, which would let both drift together.
 */

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { beforeAll, describe, expect, it } from "vitest";

import type { Engine } from "@gensim/gsim-wasm/compile";
import { compileDocument, resolveParams } from "@gensim/gsim-wasm/compile";
import { initEngine, resetEngineForTests } from "../engine/engine";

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

/**
 * What the *readout* route resolves `rload.R` to, for a parameter written `value` — the call the
 * inspector makes on every keystroke. No document is handed over: the sheet's declarations and
 * the one written value, and nothing else.
 */
function readoutResolved(value: string | number, params: SheetParams = []) {
  return resolveParams(engine, params, { R: value }).values.R;
}

describe("the two routes into §5.2 agree", () => {
  // FE-52's acceptance list, which is the list the deleted evaluator's own tests defined.
  // Neither answer is recorded here: each case is resolved by both routes and the two compared,
  // so they cannot drift together.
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

  it.each(CORPUS)("{%s} is the same number through both routes", (expr) => {
    const fromCompile = engineResolved(`{${expr}}`);
    const fromReadout = readoutResolved(`{${expr}}`).resolved;

    expect(typeof fromCompile).toBe("number");
    // Exactly equal, not to within a tolerance. Both routes run the engine's own substitution
    // pass, so a difference of one ULP would mean a second code path had appeared -- which is
    // precisely what this file exists to notice. The old version of this assertion needed a
    // relative tolerance because the other side was JavaScript's libm.
    expect(fromReadout).toBe(fromCompile);
  });

  it("a sheet parameter is read the same way by both", () => {
    const params: SheetParams = [{ name: "Rload", value: 1000 }];
    expect(engineResolved("{Rload * 2}", params)).toBe(2000);
    expect(readoutResolved("{Rload * 2}", params).resolved).toBe(2000);
  });

  it("a bare identifier is a reference on both routes, not an error", () => {
    // The inspector's third input form, which used to be a regex branch in the component.
    const params: SheetParams = [{ name: "Rload", value: 1000 }];
    expect(engineResolved("Rload", params)).toBe(1000);
    expect(readoutResolved("Rload", params).resolved).toBe(1000);
  });

  it("a chain of sheet parameters resolves, however it is ordered", () => {
    // `Rhalf` is written before the `Rload` it depends on -- the case the deleted
    // `resolveModelParams`'s iterate-until-stable loop existed for, and which the engine
    // settles topologically.
    const params: SheetParams = [
      { name: "Rhalf", value: "{Rload / 2}" },
      { name: "Rload", value: 1000 },
    ];
    expect(compileDocument(engine, sheet(params, "{Rhalf}")).params).toEqual({
      Rload: 1000,
      Rhalf: 500,
    });
    expect(readoutResolved("{Rhalf}", params).resolved).toBe(500);
    // And the table the panels show beside their fields is the same table.
    const table = resolveParams(engine, params, {}).params;
    expect(table.Rload?.resolved).toBe(1000);
    expect(table.Rhalf?.resolved).toBe(500);
  });
});

describe("both routes refuse what the corpus requires to be refused", () => {
  // FE-52's "disallowed expressions". The deleted evaluator threw an `Error` with a message of
  // its own; both engine routes now say more than it could, because they name the site.
  const DISALLOWED: [string, RegExp][] = [
    ["obj.attr", /attribute access/i],
    ["arr[0]", /subscript/i],
    ["1 < 2", /comparison/i],
  ];

  it.each(DISALLOWED)("{%s} is refused by both, with the same reason", (expr, reason) => {
    expect(() => engineResolved(`{${expr}}`)).toThrow(reason);
    expect(() => engineResolved(`{${expr}}`)).toThrow(/block 'rload' parameter 'R'/);

    // The readout reports the refusal rather than throwing: on a draft, a parameter that does
    // not resolve is an ordinary state and not a failure of the call. The reason is the same
    // one, and the entry carries no `resolved`, so a caller cannot read a number out of it.
    const refused = readoutResolved(`{${expr}}`);
    expect(refused.refused).toMatch(reason);
    expect(refused.resolved).toBeUndefined();
  });

  it("a parameter cycle is refused by both, naming the cycle", () => {
    const params: SheetParams = [
      { name: "a", value: "{b}" },
      { name: "b", value: "{a}" },
    ];
    expect(() => compileDocument(engine, sheet(params, "{a}"))).toThrow(/a -> b -> a/);
    expect(resolveParams(engine, params, {}).params.a?.refused).toMatch(/a -> b -> a/);
  });

  it("a parameter that is not declared is refused, naming what the sheet does declare", () => {
    const params: SheetParams = [{ name: "Rload", value: 1000 }];
    expect(() => engineResolved("{nope}", params)).toThrow(/nope/);
    expect(readoutResolved("{nope}", params).refused).toMatch(/nope/);
  });
});

describe("the readout answers where block_params cannot", () => {
  // These three were the reason `param_expression.ts` could not be deleted. They are asserted
  // the other way round now: the compile still cannot answer -- it should not, a compile is
  // all-or-nothing -- and the readout can.

  it("a sheet with one wire still undrawn is answered, though it does not compile", () => {
    const model = sheet([], "{3 + 4}");
    model.wires = model.wires.filter((w) => w.id !== "w2");
    expect(() => compileDocument(engine, model)).toThrow(/needs a node/);
    expect(readoutResolved("{3 + 4}").resolved).toBe(7);
  });

  it("one bad parameter on another block no longer takes the readout with it", () => {
    const model = sheet([], "{3 + 4}");
    const vin = model.blocks.find((b) => b.id === "vin");
    if (vin === undefined) throw new Error("the fixture has a vin block");
    vin.params.V = "{nope}";
    expect(() => compileDocument(engine, model)).toThrow(/block 'vin' parameter 'V'/);

    // The readout is asked about one block's values, so a sibling's mistake is not in the
    // question. Both of this block's parameters are answered, and `vin`'s own refusal is
    // reported against `vin` when it is asked about -- never against this one.
    const both = resolveParams(engine, [], { R: "{3 + 4}", V: "{nope}" }).values;
    expect(both.R?.resolved).toBe(7);
    expect(both.V?.refused).toMatch(/nope/);
  });

  it("a half-typed expression is reported as unresolved rather than as itself", () => {
    // The sharpest of the three. `compile()` carries `"{3 +"` through to the deck verbatim --
    // §5.1 does not recognise it as an expression at all -- so a consumer of `blockParams` that
    // printed what it got would show `{3 +` beside the field as though it had resolved.
    expect(engineResolved("{3 +")).toBe("{3 +");

    const entry = readoutResolved("{3 +");
    expect(entry.asWritten).toBe(true);
    expect(entry.resolved).toBeUndefined();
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
    expect(resolveParams(engine, [], {}).params).toEqual({});
  });

  it("the netlist carries the same number the readout shows", () => {
    // The point of asking the engine at all, now asserted across both routes rather than
    // between two implementations.
    const params: SheetParams = [{ name: "Rload", value: 1000 }];
    const out = compileDocument(engine, sheet(params, "{Rload * 2}"));
    expect(out.blockParams.rload?.R).toBe(2000);
    expect(out.netlist).toMatch(/^rload \S+ \S+ 2000$/m);
    expect(readoutResolved("{Rload * 2}", params).resolved).toBe(2000);
  });

  it("a netlist-level name is reported as written, not as a failure", () => {
    // Most of what the inspector shows is in this state. The deleted evaluator returned `null`
    // for all of it, which is also what the panel wants -- but `null` could not tell a caller
    // whether the text was meaningless or merely unresolvable, and the component had three
    // regex branches trying to guess.
    const values = resolveParams(engine, [], { ts: "variable", lib: "./ctrl.so", n: 10 }).values;
    expect(values.ts?.asWritten).toBe(true);
    expect(values.lib?.asWritten).toBe(true);
    expect(values.n?.resolved).toBe(10);
  });
});
