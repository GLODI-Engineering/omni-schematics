/**
 * A sheet declares its measurements in `simulation.measurements`, and the
 * editor keeps them (#492, gsim-core#264).
 *
 * gsim-core#264 compiles each entry to one `kind=measure` card after the
 * circuit. Until the format's schema listed the key, `SimulationDirective`'s
 * `additionalProperties: false` refused any sheet that carried one, so a
 * measurement written by a script could not be opened. These tests hold the
 * three steps a declared measurement goes through in the editor: the schema
 * accepts it, a load and save keep it unchanged, and the committed engine
 * writes its card.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import Ajv from "ajv/dist/2020";
import { beforeAll, describe, expect, it } from "vitest";

import type { Engine } from "@gensim/gsim-wasm/compile";
import { compileSchematic, initEngine, resetEngineForTests } from "../engine/engine";
import { deserialize } from "./deserializer";
import { serialize } from "./serializer";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const WASM = join(REPO_ROOT, "packages", "gsim-wasm", "pkg", "gsim_wasm_bg.wasm");
const SCHEMA = join(
  REPO_ROOT,
  "packages",
  "schemas",
  "definitions",
  "model",
  "gsim_sch.schema.json",
);
const EXAMPLE = join(REPO_ROOT, "examples", "signal_controlled_source.gsim_sch");

const validate = new Ajv({ strict: false, allErrors: true }).compile(
  JSON.parse(readFileSync(SCHEMA, "utf8")),
);

const MEASUREMENTS = [
  { name: "Vload_rms", type: "rms", out: "V(n_rload_p)", from: 0.02, to: 0.04 },
  { name: "Vload_pp", type: "pp", out: "V(n_rload_p)" },
  { name: "Vload_four", type: "four", out: "V(n_rload_p)", fundamental: 50, harmonics: 5 },
];

function sheetWith(measurements: unknown): Record<string, unknown> {
  const doc = JSON.parse(readFileSync(EXAMPLE, "utf8"));
  doc.model.simulation.measurements = measurements;
  return doc;
}

let engine: Engine;

beforeAll(async () => {
  resetEngineForTests();
  engine = await initEngine(new Uint8Array(readFileSync(WASM)));
}, 30_000);

describe("a sheet declares its measurements", () => {
  it("the schema accepts simulation.measurements", () => {
    const ok = validate(sheetWith(MEASUREMENTS));
    expect(validate.errors ?? []).toEqual([]);
    expect(ok).toBe(true);
  });

  it("the schema refuses an entry with no type, or a name that is not one token", () => {
    expect(validate(sheetWith([{ name: "Vload_rms", out: "V(n_rload_p)" }]))).toBe(false);
    expect(validate(sheetWith([{ name: "Vload rms", type: "rms", out: "V(n)" }]))).toBe(false);
    expect(validate(sheetWith([{ name: "x", type: "thd", out: "V(n)" }]))).toBe(false);
  });

  it("a load and a save keep the entries as written", () => {
    const text = JSON.stringify(sheetWith(MEASUREMENTS), null, 2);
    const saved = JSON.parse(serialize(deserialize(text)));
    expect(saved.model.simulation.measurements).toEqual(MEASUREMENTS);
  });

  it("the committed engine writes one kind=measure card per entry, in order", () => {
    const { netlist } = compileSchematic(engine, sheetWith(MEASUREMENTS));
    const cards = netlist.split("\n").filter((line) => line.includes("kind=measure"));
    expect(cards).toEqual([
      "Vload_rms kind=measure type=rms out=V(n_rload_p) from=0.02 to=0.04",
      "Vload_pp kind=measure type=pp out=V(n_rload_p)",
      "Vload_four kind=measure type=four out=V(n_rload_p) fundamental=50 harmonics=5",
    ]);
  });
});
