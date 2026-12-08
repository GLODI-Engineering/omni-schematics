/**
 * The host's reading of an L4 diagnostic, and the one thing that keeps it honest (#356).
 *
 * `./diagnostic.ts` is a copy of `@gensim/webview-protocol`'s module, because this extension is
 * packaged with `vsce package --no-dependencies` and a value import from the package would
 * compile to a `require` that is not in the `.vsix`. The type system cannot catch a copy that
 * has drifted, so this does: both implementations are run over **the contract's own recorded
 * bytes** — `tests/fixtures/l4-diagnostics/`, copied from `gsim-core`'s `docs/contract/fixtures/`
 * — and must agree exactly.
 *
 * That makes this file the same kind of guard as `protocol.test.ts`, for the same reason, and
 * it also gives the host its own coverage of the two contract rules that matter most here:
 * rule 4 (an unknown code renders) and rule 3 (absence means nobody knows).
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import * as shared from "@gensim/webview-protocol";
import { describe, expect, it } from "vitest";

import {
  describeDiagnostic,
  diagnosticBlocks,
  diagnosticDetail,
  readDiagnostic,
} from "./diagnostic";

const FIXTURES = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "tests",
  "fixtures",
  "l4-diagnostics",
);

const NAMES = readdirSync(FIXTURES)
  .filter((name) => name.endsWith(".json"))
  .map((name) => name.replace(/\.json$/, ""));

function fixture(name: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), "utf8"));
}

describe("the host's local copy of the L4 reader matches the shared package", () => {
  it("found the fixtures, so the cases below are not vacuous", () => {
    expect(NAMES).toContain("unknown-code-from-a-newer-producer");
    expect(NAMES.length).toBeGreaterThanOrEqual(7);
  });

  it.each(NAMES)("reads %s the same way the package does", (name) => {
    const record = fixture(name);
    expect(readDiagnostic(record)).toEqual(shared.readDiagnostic(record));
    expect(diagnosticDetail(readDiagnostic(record) as never)).toEqual(
      shared.diagnosticDetail(shared.readDiagnostic(record) as never),
    );
    expect(describeDiagnostic(readDiagnostic(record) as never)).toBe(
      shared.describeDiagnostic(shared.readDiagnostic(record) as never),
    );
    expect(diagnosticBlocks(readDiagnostic(record))).toEqual(
      shared.diagnosticBlocks(shared.readDiagnostic(record)),
    );
  });

  it.each([
    ["nothing at all", undefined],
    ["null", null],
    ["a bare string", "define 'L_F' is built from model parameter 'L_f'"],
    ["an array", [{ record: "diagnostic" }]],
    ["an Error with no record", new Error("missing field `paradigm`")],
    ["a record that is not one", { record: "event", code: "lcp", message: "no" }],
    ["a record with no code", { record: "diagnostic", stage: "solve", message: "no" }],
    ["an unknown severity", { record: "diagnostic", stage: "s", code: "c", message: "m" }],
    [
      "an explicit null inside where",
      { record: "diagnostic", stage: "s", code: "c", message: "m", where: { port: null } },
    ],
  ])("agrees with the package on %s", (_label, value) => {
    expect(readDiagnostic(value)).toEqual(shared.readDiagnostic(value));
  });
});

describe("rule 4 — a code the host has never heard of", () => {
  const record = fixture("unknown-code-from-a-newer-producer");

  it("is read rather than rejected", () => {
    expect(readDiagnostic(record)).toEqual(record);
  });

  it("renders its message, its place, its time and every field it cannot interpret", () => {
    const text = describeDiagnostic(readDiagnostic(record) as never);
    expect(text).toContain("a producer newer than this consumer reported something");
    expect(text).toContain("element X9");
    expect(text).toContain("step 1000");
    expect(text).toContain("anything: at all");
    expect(text).toContain('nested: {"is":"fine"}');
  });
});

describe("rule 3 — absence means this producer does not know", () => {
  it("marks no block for a record that names none", () => {
    for (const name of ["parse-minimal", "solve-lcp-ray-termination"]) {
      expect(diagnosticBlocks(readDiagnostic(fixture(name)))).toEqual([]);
    }
  });

  it("marks exactly the blocks a record names, in its own order", () => {
    expect(diagnosticBlocks(readDiagnostic(fixture("build-port-kind-mismatch")))).toEqual(["sum1"]);
  });

  it("drops a `where` whose only entry is an explicit null", () => {
    // The contract's gate fails an explicit null upstream; a reader that meets one anyway must
    // not turn it into a field the producer never filled.
    const read = readDiagnostic({
      record: "diagnostic",
      stage: "compile",
      code: "floating-port",
      severity: "error",
      message: "m",
      where: { port: null, blocks: [] },
    });
    expect(read?.where).toBeUndefined();
  });
});

describe("the Problems entry's text", () => {
  it("puts the message first, because that is the line the panel list shows", () => {
    const record = fixture("build-port-kind-mismatch");
    const text = describeDiagnostic(readDiagnostic(record) as never);
    expect(text.split("\n")[0]).toBe(record.message);
  });

  it("does not repeat the code, which travels as the entry's own `code`", () => {
    const record = fixture("compile-retired-param");
    expect(describeDiagnostic(readDiagnostic(record) as never)).not.toContain("retired-param");
  });

  it("names the port with the block, so a wire fault points at an endpoint", () => {
    const text = describeDiagnostic(readDiagnostic(fixture("build-port-kind-mismatch")) as never);
    expect(text).toContain("Affects block sum1 (port in2).");
  });

  it("reads netlist terms when that is all the producer knows", () => {
    const text = describeDiagnostic(readDiagnostic(fixture("solve-lcp-ray-termination")) as never);
    expect(text).toContain("Affects element D3, net n_sw, netlist line 42.");
    expect(text).toContain("At t = 0.00049992 s, step 4999.");
  });
});
