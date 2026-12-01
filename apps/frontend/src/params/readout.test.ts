/**
 * The readout's own contract — the part that is not the grammar.
 *
 * §5.2 itself is the engine's, and `engine-agreement.test.ts` holds the two routes into it to
 * each other. What is left here is this module's share of the job: which answers become a number
 * on the panel, which become nothing, and what happens before the engine is in the page.
 *
 * That last one is a behaviour change worth asserting rather than mentioning. The deleted
 * `param_expression.ts` was pure JavaScript and answered on the first render; the engine is
 * fetched lazily, so there is a window with no readout, and a webview that cannot instantiate
 * WebAssembly at all stays in it.
 */

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { beforeAll, describe, expect, it } from "vitest";

import type { Engine } from "@gensim/gsim-wasm/compile";
import { initEngine, resetEngineForTests } from "../engine/engine";
import { resolveSheetParams, resolveWrittenValue } from "./readout";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const WASM = join(REPO_ROOT, "packages", "gsim-wasm", "pkg", "gsim_wasm_bg.wasm");

let engine: Engine;

beforeAll(async () => {
  resetEngineForTests();
  engine = await initEngine(new Uint8Array(readFileSync(WASM)));
}, 30_000);

describe("before the engine is in the page", () => {
  it("there is no readout, and asking is not an error", () => {
    // Every caller renders synchronously and must survive this: the inspector opens, the
    // readout is absent for one frame, and it appears when the module lands. A throw here
    // would be a blank panel instead of a blank readout.
    expect(resolveWrittenValue(null, "{3 + 4}", {})).toBeNull();
    expect(resolveSheetParams(null, [{ name: "Rload", value: 1000 }])).toEqual({});
  });
});

describe("what becomes a number beside the field", () => {
  it("resolves the three forms the inspector accepts", () => {
    const table = { Rload: 1000 };
    expect(resolveWrittenValue(engine, 2200, table)).toBe(2200);
    expect(resolveWrittenValue(engine, "Rload", table)).toBe(1000);
    expect(resolveWrittenValue(engine, "{Rload / 2}", table)).toBe(500);
  });

  it("shows nothing for text §5.1 gives no meaning to", () => {
    // Each of these used to be a decision made in the component, by regex. `10u` is the one it
    // got wrong in an interesting way: it is a value the solver reads and the grammar does not,
    // and the component's identifier branch did not match it either, so it showed nothing then
    // too -- by accident rather than by rule.
    for (const written of ["", "variable", "./ctrl.so", "10u", "{3 +"]) {
      expect(resolveWrittenValue(engine, written, { Rload: 1000 })).toBeNull();
    }
  });

  it("treats a numeric string as text, which is why the inspector asks about the committed value", () => {
    // §5.1's forms are an expression, a reference, or a value -- and a *string* that happens to
    // spell a number is none of them, so the engine reports it as carried through as written.
    // That is right for a document (`10u` lives in that state) and wrong for a readout, which
    // is why `ParamExpressionInput` asks about `parseCommit(draft)`: the number the box would
    // store, not the characters in it.
    expect(resolveWrittenValue(engine, "1000", {})).toBeNull();
    expect(resolveWrittenValue(engine, 1000, {})).toBe(1000);
  });

  it("shows nothing for an expression that does not resolve", () => {
    expect(resolveWrittenValue(engine, "{Rmissing * 2}", { Rload: 1000 })).toBeNull();
    expect(resolveWrittenValue(engine, "{obj.attr}", {})).toBeNull();
  });
});

describe("the table the panels show beside their fields", () => {
  it("resolves a chain in any order, and leaves out what has no number", () => {
    const resolved = resolveSheetParams(engine, [
      // Declared before what it depends on, which is the case the old iterate-until-stable
      // loop existed for.
      { name: "Rhalf", value: "{Rload / 2}" },
      { name: "Rload", value: 1000 },
      { name: "Alias", value: "Rload" },
      // A structured constant is a legitimate value that no readout can print, and a broken
      // declaration is not a value at all. Both are absent rather than null, because every
      // caller treats a missing key as "nothing to show" already.
      { name: "Matrix", value: [[0, 1]] },
      { name: "Broken", value: "{3 + }" },
    ]);

    expect(resolved).toEqual({ Rload: 1000, Rhalf: 500, Alias: 1000 });
  });

  it("one broken declaration does not take the others down with it", () => {
    // The whole reason the engine grew a second entry point: served from a compile, this
    // returned nothing at all.
    const resolved = resolveSheetParams(engine, [
      { name: "Broken", value: "{nope * 2}" },
      { name: "Fine", value: 42 },
    ]);

    expect(resolved).toEqual({ Fine: 42 });
  });
});
