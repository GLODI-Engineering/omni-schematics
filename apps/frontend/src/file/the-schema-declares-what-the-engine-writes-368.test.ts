/**
 * #368 — the schema declares every field the engine writes, so a sheet carrying one opens.
 *
 * `gsim-core` writes four fields `gsim_sch.schema.json` did not declare: `model.bus_types`
 * (gsim-core#89, merged as #166), and a block's `ratings`, `comment_before` and `comment_after`.
 * `Model` and `Block` are `additionalProperties: false`, so the editor's own validator refused a
 * sheet carrying any of them with `must NOT have additional properties`. All four are omitted by
 * the engine when empty, which is the only reason no committed example tripped it.
 *
 * Since #272 the schema's declared property order *is* the canonical key order, so declaring a
 * field also places it: `ratings` beside `params` and `ic` (it is their sibling, gsim-core's
 * `Block::ratings`), the two comment slots after `label`, and `bus_types` after `subckt_defs`,
 * the other document-level declaration.
 */

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { deserialize } from "./deserializer";
import { serialize } from "./serializer";

const HERE = dirname(fileURLToPath(import.meta.url));
const EXAMPLE = resolve(HERE, "../../../..", "examples", "buck_converter.gsim_sch");

type Json = Record<string, unknown>;

/** The buck example, with the four fields written the way the engine writes them. */
function sheetWithEveryEngineField(): Json {
  const doc = JSON.parse(readFileSync(EXAMPLE, "utf8")) as Json;
  const model = doc.model as Json;
  model.bus_types = [{ name: "abc", members: ["a", "b", "c"] }];
  const blocks = model.blocks as Json[];
  const inductor = blocks.find((b) => b.id === "l1");
  if (!inductor) throw new Error("the buck example has no l1");
  inductor.ratings = { i_max: 12, on_violation: "warn" };
  inductor.label = "L1";
  inductor.comment_before = ["output filter", "retuned after the step test"];
  inductor.comment_after = ["end of filter"];
  return doc;
}

describe("the schema declares what the engine writes (#368)", () => {
  it("opens a sheet carrying all four fields", () => {
    expect(() => deserialize(JSON.stringify(sheetWithEveryEngineField()))).not.toThrow();
  });

  it.each([
    ["model", "bus_types", [{ name: "x", members: ["p"] }]],
    ["block", "ratings", { v_max: 400 }],
    ["block", "comment_before", ["a"]],
    ["block", "comment_after", ["a"]],
  ] as const)("opens a sheet whose %s carries only %s", (on, field, value) => {
    const doc = JSON.parse(readFileSync(EXAMPLE, "utf8")) as Json;
    const model = doc.model as Json;
    const target = on === "model" ? model : (model.blocks as Json[])[0];
    target[field] = value;
    expect(() => deserialize(JSON.stringify(doc))).not.toThrow();
  });

  it("accepts a comment written as one string, the spelling every binding finds natural", () => {
    const doc = sheetWithEveryEngineField();
    const inductor = ((doc.model as Json).blocks as Json[]).find((b) => b.id === "l1") as Json;
    inductor.comment_before = "output filter\nretuned after the step test";
    expect(() => deserialize(JSON.stringify(doc))).not.toThrow();
  });

  it("refuses a bus type whose members repeat, because the order is selected by name", () => {
    const doc = sheetWithEveryEngineField();
    (doc.model as Json).bus_types = [{ name: "abc", members: ["a", "a"] }];
    expect(() => deserialize(JSON.stringify(doc))).toThrow();
  });

  it("still refuses a field nobody declares", () => {
    const doc = sheetWithEveryEngineField();
    (doc.model as Json).not_a_field = 1;
    expect(() => deserialize(JSON.stringify(doc))).toThrow(/additional properties/);
  });

  it("writes each field where the schema declares it, and a second save is stable", () => {
    const saved = serialize(deserialize(JSON.stringify(sheetWithEveryEngineField())));
    const reread = JSON.parse(saved) as Json;
    const model = reread.model as Json;
    const modelKeys = Object.keys(model);
    expect(modelKeys.indexOf("bus_types")).toBe(modelKeys.indexOf("subckt_defs") + 1);

    const inductor = (model.blocks as Json[]).find((b) => b.id === "l1") as Json;
    expect(Object.keys(inductor).slice(-6)).toEqual([
      "params",
      "ic",
      "ratings",
      "label",
      "comment_before",
      "comment_after",
    ]);

    expect(serialize(deserialize(saved))).toBe(saved);
  });
});
