/**
 * #501: a document written before the Label tool named the node carries the name only in
 * `wire.label`. Opening it carries the name into `wire.net`, which the compiler reads.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { deserialize } from "./deserializer";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURE = resolve(__dirname, "../../../../tests/fixtures/gsim_sch/buck_converter.gsim_sch");

describe("opening a label-only wire (#501)", () => {
  it("names its node", () => {
    const doc = JSON.parse(readFileSync(FIXTURE, "utf-8"));
    const wire = doc.model.wires.find(
      (candidate: { kind: string; net: string | null }) =>
        candidate.kind === "physical-electrical" && candidate.net === null,
    );
    expect(wire, "the fixture needs an unnamed electrical wire").toBeTruthy();
    wire.label = "vsw";
    const opened = deserialize(JSON.stringify(doc));
    expect(opened.model.wires.find((candidate) => candidate.id === wire.id)?.net).toBe("vsw");
  });
});
