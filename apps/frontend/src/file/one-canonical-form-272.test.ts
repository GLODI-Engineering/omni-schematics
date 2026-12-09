/**
 * #272 — one canonical form of a `.gsim_sch`, in all three of its writers.
 *
 * ## What was wrong
 *
 * The format has three writers: this editor, `examples/_builder.py`, and `gsim-core`'s
 * `save_document`. After #268 they agreed about the *form* of every number — `48.0` stays a real
 * for a Python reader — and about nothing else. Measured against the five committed examples: the
 * first byte difference was at **byte 5** of every one of them, because this writer sorted keys
 * alphabetically and the other two did not, and 72 numbers differed in nothing but how their
 * exponent was spelled.
 *
 * That matters because `scripts/check-bundled-examples.mjs` compares the `.vsix` copies to
 * `examples/` byte for byte, and a user who opened a shipped example, changed nothing and saved
 * got a diff. #201 and #268 each set out to remove that diff and each removed part of it.
 *
 * ## What this file holds
 *
 * The owner settled it on 2026-12-09: schema-declared key order, the ECMAScript
 * `Number::toString` number rule, and shared test vectors. The vectors live in
 * `docs/contract/gsim-sch-canonical-form/` because this repository owns the format; `gsim-core`
 * copies them byte for byte (gsim-core#168) and `_builder.py` reads the same files. This is the
 * editor's side of that, and the last test in it is the property the whole exercise is for:
 * **open a committed example, save it, get the same bytes.**
 */

import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { CANONICAL_OBJECTS, ROOT_DEFINITION } from "../generated/canonical-form";
import { deserialize } from "./deserializer";
import { writeJson } from "./json-writer";
import { lexicographic, orderedKeys } from "./key-order";
import { serialize } from "./serializer";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "../../../..");
const CONTRACT = join(REPO, "docs", "contract", "gsim-sch-canonical-form");
const EXAMPLES = join(REPO, "examples");

interface NumberVector {
  json: number;
  text: string;
  real_text: string;
  why: string;
}

const numbers = JSON.parse(readFileSync(join(CONTRACT, "numbers.json"), "utf8")) as {
  vectors: NumberVector[];
};

const keyOrder = JSON.parse(readFileSync(join(CONTRACT, "key-order.json"), "utf8")) as {
  objects: Record<string, { keys: string[]; children: Record<string, string> }>;
  rule: { root: string };
};

const examples = readdirSync(EXAMPLES)
  .filter((name) => name.endsWith(".gsim_sch"))
  .sort();

/** The text `writeJson` gives one number, at a site declared `form`. */
function written(value: number, form: "real" | "integer" | undefined): string {
  const text = writeJson({ n: value }, () => form);
  const match = /^\{\n {2}"n": (.*)\n\}$/.exec(text);
  if (!match) throw new Error(`unexpected writer output: ${JSON.stringify(text)}`);
  return match[1];
}

describe("the number text is ECMAScript's, and the vectors are what says so", () => {
  it("reads the contract at all", () => {
    // A fixture file that moved would otherwise make every assertion below vacuous.
    expect(numbers.vectors.length).toBeGreaterThanOrEqual(20);
    for (const vector of numbers.vectors) {
      expect(typeof vector.json, vector.why).toBe("number");
      expect(vector.why.length, `${vector.text} says why it is here`).toBeGreaterThan(10);
    }
  });

  it.each(numbers.vectors)("$text — $why", (vector) => {
    // `String` *is* `Number::toString`, which is why this writer needed no change for the number
    // rule. Asserted rather than assumed: that is the whole difference between a shared contract
    // and a coincidence.
    expect(String(vector.json)).toBe(vector.text);
  });

  it.each(numbers.vectors)("$text — written at an undeclared site", (vector) => {
    expect(written(vector.json, undefined)).toBe(vector.text);
  });

  it.each(numbers.vectors)("$real_text — written at a site declared real (#268)", (vector) => {
    expect(written(vector.json, "real")).toBe(vector.real_text);
  });

  it("refuses nothing it should write and writes nothing it cannot", () => {
    // The contract says a `.gsim_sch` carries no NaN and no infinity. `JSON.stringify` writes
    // `null` for both and so does this writer; recorded here because it is the one place the
    // contract and the writer part company, and `null` at least parses.
    expect(written(Number.NaN, "real")).toBe("null");
    expect(written(Number.POSITIVE_INFINITY, undefined)).toBe("null");
  });

  it("is not the netlist number grammar", () => {
    // `.param`/netlist text is where `M` is milli and mega is `MEG`, with its own parity test
    // against the engine's parser. Nothing in this contract reads or writes a SPICE suffix: a
    // JSON number is digits, a dot and an `e`, and `1MEG` is not one.
    expect(() => JSON.parse('{"R": 1MEG}')).toThrow();
    expect(String(1e6)).toBe("1000000");
  });
});

describe("the key order is the schema's, read from the generated table", () => {
  it("the generated module is the contract file", () => {
    // Two artefacts, one source. `gen-canonical-form.mjs --check` is wired into `pretest`, so
    // this assertion is about the pair agreeing rather than about either being current.
    expect(CANONICAL_OBJECTS).toEqual(keyOrder.objects);
    expect(ROOT_DEFINITION).toBe(keyOrder.rule.root);
  });

  it("declares the root, the model, a block and a wire in the order §17.4 lists", () => {
    // Spelled out rather than read from the table, because a table that drifted from the spec
    // would otherwise agree with itself. These four lists are §17.4's own.
    expect(CANONICAL_OBJECTS[ROOT_DEFINITION].keys).toEqual(["schema_version", "model"]);
    expect(CANONICAL_OBJECTS.Model.keys.slice(0, 11)).toEqual([
      "id",
      "name",
      "role",
      "grid",
      "params",
      "blocks",
      "wires",
      "lines",
      "nets",
      "simulation",
      "metadata",
    ]);
    expect(CANONICAL_OBJECTS.Block.keys.slice(0, 10)).toEqual([
      "id",
      "type",
      "paradigm",
      "domain",
      "fidelity",
      "position",
      "rotation",
      "mirror",
      "params",
      "ic",
    ]);
    expect(CANONICAL_OBJECTS.Wire.keys).toEqual([
      "id",
      "from",
      "to",
      "waypoints",
      "pinned",
      "net",
      "kind",
      "label",
    ]);
  });

  it("puts an undeclared key after every declared one, in lexicographic order", () => {
    // A key the schema says nothing about -- a parameter name, a `metadata` entry, a field from
    // a format version this editor has not heard of. Sorting them is the only order three
    // writers in three languages can agree on, and it is what §17.4 already asked for.
    expect(orderedKeys(["zz", "id", "aa", "name"], "Endpoint")).toEqual(["aa", "id", "name", "zz"]);
    expect(orderedKeys(["port", "block", "aa", "Z"], "Endpoint")).toEqual([
      "block",
      "port",
      "Z",
      "aa",
    ]);
    expect(orderedKeys(["R", "C", "L"], undefined)).toEqual(["C", "L", "R"]);
    // Code-unit order, not `localeCompare`'s: the comparison a saved file's bytes depend on must
    // not depend on the machine that saved it.
    expect(lexicographic("Z", "a")).toBeLessThan(0);
  });

  it("writes schema_version first however the document arrived", () => {
    const scrambled = {
      model: {
        metadata: {},
        simulation: {},
        nets: [],
        lines: [],
        wires: [],
        blocks: [],
        params: [],
        grid: 20,
        name: "m",
        id: "m",
      },
      schema_version: 2,
    } as unknown as Parameters<typeof serialize>[0];
    const text = serialize(scrambled);
    expect(text.startsWith('{\n  "schema_version": 2,\n  "model": {\n    "id": "m",')).toBe(true);
  });

  it("orders a block's parameter names lexicographically, not the order they arrived", () => {
    const text = serialize({
      schema_version: 2,
      model: {
        id: "m",
        name: "m",
        grid: 20,
        params: [],
        blocks: [
          {
            id: "sw",
            type: "ideal.switch",
            paradigm: "physical-network",
            domain: "physical-electrical",
            fidelity: "ideal",
            position: [0, 0],
            rotation: 0,
            mirror: "none",
            params: { v_gs_th: 0.5, r_on: 0.01, body_v_f: 0.6 },
            ic: {},
          },
        ],
        wires: [],
        lines: [],
        nets: [],
        simulation: {},
        metadata: {},
      },
    } as unknown as Parameters<typeof serialize>[0]);
    const names = [...text.matchAll(/^ {10}"(\w+)":/gm)].map((match) => match[1]);
    expect(names).toEqual(["body_v_f", "r_on", "v_gs_th"]);
  });

  it("orders an analysis entry by the variant union's merged order", () => {
    // `simulation.analyses[]` is a `oneOf`, and the contract merges the variants into one order
    // so that a TRAN and an AC entry are each written in their own declared sequence.
    const text = serialize({
      schema_version: 2,
      model: {
        id: "m",
        name: "m",
        grid: 20,
        params: [],
        blocks: [],
        wires: [],
        lines: [],
        nets: [],
        simulation: {
          analyses: [{ t_step: 1e-7, type: "TRAN", t_end: 0.005, id: "tran", t_start: 0.0 }],
          default_analysis: "tran",
        },
        metadata: {},
      },
    } as unknown as Parameters<typeof serialize>[0]);
    const simulation = text.slice(text.indexOf('"simulation"'));
    const keys = [...simulation.matchAll(/"(\w+)":/g)].map((match) => match[1]);
    expect(keys.slice(0, 8)).toEqual([
      "simulation",
      "default_analysis",
      "analyses",
      "id",
      "type",
      "t_start",
      "t_end",
      "t_step",
    ]);
  });
});

describe("open a shipped example, save it, and the bytes do not move", () => {
  it("finds the examples at all", () => {
    expect(examples.length).toBe(5);
  });

  it.each(examples)("%s is byte-identical after a round trip", (name) => {
    // The property #201, #268 and #272 were each about, stated once. `check-bundled-examples.mjs`
    // compares the `.vsix` copies to `examples/` byte for byte; this is the same comparison for
    // the one step in between, the user's save.
    const committed = readFileSync(join(EXAMPLES, name), "utf8");
    expect(serialize(deserialize(committed))).toBe(committed);
  });

  it.each(examples)("%s is stable on a second save", (name) => {
    // A save is not a one-shot: the host writes, hands the text back, and the document is read
    // again. A round trip that moved the file a little each time would walk it somewhere else
    // one save at a time, and the assertion above alone would not notice.
    const once = serialize(deserialize(readFileSync(join(EXAMPLES, name), "utf8")));
    expect(serialize(deserialize(once))).toBe(once);
  });
});
