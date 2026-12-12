/**
 * A sheet declares its run-time rules in `simulation.rules`, and the editor
 * keeps them (gsim-core#280).
 *
 * gsim-core#280 compiles each entry to one `kind=rule` card after the circuit
 * and the measurements. `SimulationDirective` is `additionalProperties: false`,
 * so until the schema listed `rules`, a sheet carrying one could not be opened.
 * These hold the same three steps as the measurements test: the schema accepts
 * it and refuses what the compiler would, a load and save keep it, and the
 * committed engine writes its card.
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

const RULES = [
  {
    name: "vload_high",
    type: "above",
    target: "V(n_rload_p)",
    max: 12,
    severity: "error",
    action: "stop",
  },
  { name: "vload_low", type: "below", target: "V(n_rload_p)", min: -12, hold: 0.001 },
];

function sheetWith(rules: unknown): Record<string, unknown> {
  const doc = JSON.parse(readFileSync(EXAMPLE, "utf8"));
  doc.model.simulation.rules = rules;
  return doc;
}

let engine: Engine;

beforeAll(async () => {
  resetEngineForTests();
  engine = await initEngine(new Uint8Array(readFileSync(WASM)));
}, 30_000);

describe("a sheet declares its rules", () => {
  it("the schema accepts simulation.rules", () => {
    const ok = validate(sheetWith(RULES));
    expect(validate.errors ?? []).toEqual([]);
    expect(ok).toBe(true);
  });

  it("the schema accepts a list value and a flag", () => {
    const rule = { name: "dead", type: "forbidden_state", switches: ["S1", "S2"], latch: true };
    expect(validate(sheetWith([rule]))).toBe(true);
  });

  it("the schema refuses what the compiler would: no type, an unknown type, a kind key, a spaced value", () => {
    expect(validate(sheetWith([{ name: "r", target: "V(a)" }]))).toBe(false);
    expect(validate(sheetWith([{ name: "r", type: "watch", target: "V(a)" }]))).toBe(false);
    expect(validate(sheetWith([{ name: "r", type: "above", kind: "rule" }]))).toBe(false);
    expect(validate(sheetWith([{ name: "r", type: "above", target: "V(a) V(b)" }]))).toBe(false);
    expect(validate(sheetWith([{ name: "r", type: "above", Target: "V(a)" }]))).toBe(false);
  });

  it("a load and a save keep the entries as written", () => {
    const text = JSON.stringify(sheetWith(RULES), null, 2);
    const saved = JSON.parse(serialize(deserialize(text)));
    expect(saved.model.simulation.rules).toEqual(RULES);
  });

  it("the committed engine writes one kind=rule card per entry, after the circuit", () => {
    const { netlist } = compileSchematic(engine, sheetWith(RULES));
    const lines = netlist.split("\n");
    const cards = lines.filter((line) => line.includes("kind=rule"));
    expect(cards).toHaveLength(2);
    expect(cards[0]).toMatch(/^vload_high kind=rule type=above /);
    expect(cards[0]).toContain("target=V(n_rload_p)");
    expect(cards[0]).toContain("max=12");
    expect(cards[0]).toContain("action=stop");
    expect(cards[1]).toMatch(/^vload_low kind=rule type=below /);
    expect(lines.indexOf(cards[0])).toBeGreaterThan(lines.findIndex((l) => l.startsWith("rload ")));
  });
});
