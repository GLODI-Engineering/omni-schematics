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

// `UPSTREAM.json` pins where the copy came from (#371); it is this repository's, not a record.
const NAMES = readdirSync(FIXTURES)
  .filter((name) => name.endsWith(".json") && name !== "UPSTREAM.json")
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

  it("reads netlist terms, and the step it happened at, when that is all the producer knows", () => {
    // This asserted on `solve-lcp-ray-termination` until #371, whose `where`/`when` were invented
    // (gsim-core#165): `LcpError` is fieldless. The expectation is real, so it moved to a record
    // the engine does produce with an element and a step.
    const text = describeDiagnostic(
      readDiagnostic(fixture("solve-non-finite-block-output")) as never,
    );
    expect(text).toContain("Affects element BAD.");
    expect(text).toContain("At t = 0.0005000000000000056 s, step 499.");
  });

  it("renders a record that is only a code, a reason and a sentence as just that", () => {
    // What the engine really emits for a ray termination today: no place and no time, so the
    // entry claims neither (rule 3).
    const text = describeDiagnostic(readDiagnostic(fixture("solve-lcp-ray-termination")) as never);
    expect(text).toBe(
      "the complementarity problem has no solution from this switch configuration\n\n" +
        "reason: ray-termination",
    );
  });
});

/**
 * #371. The records upstream added while this copy was stale. Named one by one, so a re-copy that
 * loses one fails here rather than shrinking the `it.each` above without a word.
 */
describe("the records the copy was missing", () => {
  const WARNINGS = [
    "solve-sample-period-below-step",
    "solve-duty-out-of-range",
    "solve-table-input-out-of-range",
  ];
  const ERRORS = [
    "solve-non-finite-block-output",
    "solve-wave-capture-too-short",
    "compile-pid-integral-time-zero",
    "compile-unknown-bus-member",
  ];

  it.each(WARNINGS)("keeps %s a warning, because the run it describes completed", (name) => {
    const record = fixture(name);
    expect(record.severity).toBe("warning");
    expect(readDiagnostic(record)?.severity).toBe("warning");
  });

  it.each(ERRORS)("keeps %s an error", (name) => {
    expect(readDiagnostic(fixture(name))?.severity).toBe("error");
  });

  it.each([...WARNINGS, ...ERRORS])(
    "renders %s as its message first, then its place, time and fields",
    (name) => {
      const record = fixture(name) as {
        code: string;
        message: string;
        where?: Record<string, unknown>;
        when?: { step?: number };
        fields?: Record<string, unknown>;
        hint?: string;
      };
      const text = describeDiagnostic(readDiagnostic(record) as never);
      expect(text.split("\n")[0]).toBe(record.message);
      if (typeof record.where?.element === "string") {
        expect(text).toContain(`element ${record.where.element}`);
      }
      if (Array.isArray(record.where?.blocks)) {
        expect(text).toContain(`${record.where.blocks.join(", ")}`);
      }
      if (record.when?.step !== undefined) expect(text).toContain(`step ${record.when.step}`);
      for (const field of Object.keys(record.fields ?? {})) expect(text).toContain(`${field}: `);
      // gsim-core#219: the advice is the record's `hint`, shown after the message.
      if (typeof record.hint === "string") expect(text).toContain(record.hint);
    },
  );

  it("no longer carries the fixture upstream renamed, nor its invented warning severity", () => {
    // `WaveCaptureTooShort` is an `Err` whenever the capture is short; `after=` has no `warn`.
    expect(NAMES).not.toContain("solve-warning-wave-capture-too-short");
  });
});

/**
 * The code registries, copied beside the fixtures (#371). Each producer publishes the codes it
 * raises, generated from its own code: `gsim-core`'s `codes.json` holds its build and compile
 * codes, and `general-simulator`'s `solve-codes.json` its solve, parse and io codes
 * (gsim-core#207). The vocabulary is their union, and no code is in two files.
 *
 * Nothing here branches on a code (rule 4), so what is tested is that every declared code --
 * including those no fixture records yet, such as `non-finite-state` and the subsystem refusals --
 * becomes an entry with its own severity, and that the copied records and the copied vocabulary
 * agree.
 */
describe("every code the producers declare", () => {
  const REGISTRY = join(FIXTURES, "registry");
  const registry = (file: string) =>
    JSON.parse(readFileSync(join(REGISTRY, file), "utf8")) as {
      stages: Record<string, { codes: string[] }>;
    };
  const producers = {
    "codes.json": registry("codes.json"),
    "solve-codes.json": registry("solve-codes.json"),
  };
  const declaredBy = Object.entries(producers).flatMap(([file, { stages }]) =>
    Object.entries(stages).flatMap(([stage, { codes }]) =>
      codes.map((code) => ({ file, stage, code })),
    ),
  );
  const declared = declaredBy.map(({ stage, code }) => [stage, code] as const);
  const codesOf = (stage: string) =>
    declaredBy.filter((entry) => entry.stage === stage).map((entry) => entry.code);

  it("includes the codes added since the copy was stale", () => {
    const codes = declared.map(([, code]) => code);
    expect(codes).toEqual(
      expect.arrayContaining([
        "sample-period-below-step",
        "non-finite-block-output",
        "duty-out-of-range",
        "table-input-out-of-range",
        "pid-integral-time-zero",
        "non-finite-state",
        "non-finite-matrix",
        "subsystem-duplicate-id",
        "subsystem-unknown-port",
        "subsystem-boundary-missing",
        "subsystem-unsupported-content",
        "subsystem-wire-crosses-boundary",
        "subsystem-param-clash",
        "subsystem-bad-param",
        "subsystem-subckt-def-clash",
        "subsystem-code-build-clash",
        "subsystem-bus-type-clash",
        "unknown-port",
        "duplicate-subckt-def",
        "duplicate-param",
        "duplicate-bus-type",
        "duplicate-wire",
      ]),
    );
  });

  it("no code is declared by two producers", () => {
    // One producer may list a code under two of its stages (`unknown-subckt-def` is a build and
    // a compile refusal in gsim-core); two producers may not both claim it.
    const files = new Map<string, Set<string>>();
    for (const { file, code } of declaredBy) {
      files.set(code, (files.get(code) ?? new Set()).add(file));
    }
    const claimedTwice = [...files].filter(([, owners]) => owners.size > 1).map(([code]) => code);
    expect(claimedTwice).toEqual([]);
  });

  it("covers every recorded fixture's code, except rule 4's deliberately unknown one", () => {
    for (const name of NAMES) {
      const record = fixture(name) as { stage: string; code: string };
      if (name === "unknown-code-from-a-newer-producer") {
        expect(declared.map(([, code]) => code)).not.toContain(record.code);
      } else {
        expect(codesOf(record.stage), name).toContain(record.code);
      }
    }
  });

  it.each(
    declared.flatMap(([stage, code]) => [
      [stage, code, "warning"] as const,
      [stage, code, "error"] as const,
    ]),
  )("%s/%s as a %s keeps that severity and is not repeated in the text", (stage, code, sev) => {
    const read = readDiagnostic({
      record: "diagnostic",
      stage,
      code,
      severity: sev,
      message: "m",
    });
    expect(read?.severity).toBe(sev);
    expect(read?.code).toBe(code);
    expect(describeDiagnostic(read as never)).toBe("m");
  });
});
