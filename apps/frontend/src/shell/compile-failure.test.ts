/**
 * What the webview does with a compile refusal, now that the engine sends a record (#356).
 *
 * This file replaces `compile-failure-blocks.test.ts`, which tested a regex over the compiler's
 * English sentence — `/define '([^']+)'/`, in a module whose own docstring admitted it was a
 * guess. Both the regex and its tests are deleted; these are the tests of what reads the record
 * instead.
 *
 * Three things are pinned here, in rising order of how much they prove:
 *
 *  1. `readDiagnostic` against **the contract's own recorded bytes**
 *     (`tests/fixtures/l4-diagnostics/`, copied from `gsim-core`'s `docs/contract/fixtures/`),
 *     including rule 4's unknown code and rule 3's absences.
 *  2. The refusal path's own behaviour: what reaches the host, and what reaches it when the
 *     refusal carries no record at all.
 *  3. The committed WebAssembly bundle, instantiated, refusing a real document — so that the
 *     claim "the record is reachable from this repository" is a test and not a reading of
 *     someone else's changelog.
 */

import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { describeDiagnostic, diagnosticBlocks, readDiagnostic } from "@gensim/webview-protocol";

import type { Engine } from "@gensim/gsim-wasm/compile";
import { compileSchematic, initEngine, resetEngineForTests } from "../engine/engine";
import { setVsCodeApi } from "../ipc/vscode-host";
import { reportCompileFailure } from "./run-output";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const FIXTURES = join(REPO_ROOT, "tests", "fixtures", "l4-diagnostics");
const WASM = join(REPO_ROOT, "packages", "gsim-wasm", "pkg", "gsim_wasm_bg.wasm");
const EXAMPLE = join(REPO_ROOT, "examples", "buck_converter.gsim_sch");
const GROUPED = join(REPO_ROOT, "tests", "fixtures", "gsim_sch", "grouped_subsystem.gsim_sch");

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), "utf8"));
}

// `UPSTREAM.json` pins where the copy came from (#371); it is this repository's, not a record.
const FIXTURE_NAMES = readdirSync(FIXTURES)
  .filter((name) => name.endsWith(".json") && name !== "UPSTREAM.json")
  .map((name) => name.replace(/\.json$/, ""));

describe("readDiagnostic, over the contract's own fixtures", () => {
  it("found every fixture, so the cases below are not vacuous", () => {
    expect(FIXTURE_NAMES).toContain("unknown-code-from-a-newer-producer");
    expect(FIXTURE_NAMES.length).toBeGreaterThanOrEqual(7);
  });

  it.each(FIXTURE_NAMES)("reads %s without inventing or dropping a field", (name) => {
    const record = fixture(name) as Record<string, unknown>;
    const read = readDiagnostic(record);

    expect(read).not.toBeNull();
    // The whole record, as recorded. An equality rather than a field-by-field check: it is the
    // only assertion that fails when the reader starts adding a default somewhere.
    expect(read).toEqual(record);
  });

  it("reads the record off a thrown Error's `diagnostic`, which is how it arrives", () => {
    // gsim-core#156: `js_refusal` attaches the record to a real JS `Error`, leaving `message`
    // byte for byte what it threw before the record existed.
    const record = fixture("compile-retired-param") as { message: string };
    const error = Object.assign(new Error(record.message), { diagnostic: record });

    expect(readDiagnostic(error)).toEqual(record);
    expect(diagnosticBlocks(readDiagnostic(error))).toEqual(["pid1"]);
  });
});

/**
 * Rule 4 is the rule that decides whether the contract is an asset or a coupling, so it gets
 * its own block: a code from a producer newer than this editor renders, with its message and
 * with the fields this editor does not understand, and carries on.
 */
describe("rule 4 — an unknown code renders rather than crashing", () => {
  const record = fixture("unknown-code-from-a-newer-producer") as {
    code: string;
    message: string;
    hint: string;
  };

  it("is read, not rejected for having a code this consumer has never heard of", () => {
    const read = readDiagnostic(record);
    expect(read?.code).toBe("a-code-this-consumer-has-never-heard-of");
    expect(read?.severity).toBe("warning");
  });

  it("renders the message, the place, the time and every field it cannot interpret", () => {
    const text = describeDiagnostic(readDiagnostic(record) as never);

    expect(text).toContain("a producer newer than this consumer reported something");
    expect(text).toContain(record.hint);
    expect(text).toContain("element X9");
    expect(text).toContain("step 1000");
    // `fields` is a free map and this consumer understands neither key. Both are shown, the
    // nested one with its JSON shape intact, because "display what you recognise" cannot mean
    // "drop what you do not".
    expect(text).toContain("anything: at all");
    expect(text).toContain('nested: {"is":"fine"}');
  });

  it("marks nothing on the canvas, because the record names no block", () => {
    // Rule 3. The record knows an `element`, which is a netlist name and not something the
    // user drew; nothing is outlined rather than something being guessed from it.
    expect(diagnosticBlocks(readDiagnostic(record))).toEqual([]);
  });

  it("does not need a stage it knows either", () => {
    const read = readDiagnostic({ ...record, stage: "a-stage-from-the-future" });
    expect(read?.stage).toBe("a-stage-from-the-future");
  });

  it("reports a severity it does not recognise as an error rather than dropping it", () => {
    // Louder, not quieter: a third level from a newer producer must not make a refusal
    // invisible, and the contract has only the two.
    expect(readDiagnostic({ ...record, severity: "catastrophe" })?.severity).toBe("error");
  });
});

describe("rule 3 — absence means the producer does not know", () => {
  it("keeps a minimal record minimal: no `fields`, no `blocks`, no invented default", () => {
    const read = readDiagnostic(fixture("parse-minimal"));

    expect(read?.where).toEqual({ netlist_line: 7 });
    expect(read?.fields).toBeUndefined();
    expect(read?.when).toBeUndefined();
    expect(read?.hint).toBeUndefined();
    expect(diagnosticBlocks(read)).toEqual([]);
  });

  it("drops a `where` that says nothing, rather than carrying an empty object", () => {
    // An empty object claims the producer looked and found nothing. It did not look.
    const read = readDiagnostic({
      record: "diagnostic",
      stage: "compile",
      code: "underivable-define",
      severity: "error",
      where: {},
      message: "cannot derive define 'L_F'",
    });
    expect(read?.where).toBeUndefined();
  });

  it("renders a record with nothing but a message as that message alone", () => {
    const read = readDiagnostic({
      record: "diagnostic",
      stage: "io",
      code: "io",
      severity: "error",
      message: "the file went away",
    });
    expect(describeDiagnostic(read as never)).toBe("the file went away");
  });
});

describe("rule 5 — a malformed diagnostic cannot take down its reader", () => {
  it.each([
    ["nothing at all", undefined],
    ["null", null],
    ["a bare string", "define 'L_F' is built from model parameter 'L_f'"],
    ["an Error with no record", new Error("missing field `paradigm` at line 1 column 115")],
    ["an array", [{ record: "diagnostic" }]],
    ["a record that is not one", { record: "event", code: "lcp", message: "no" }],
    ["a record with no code", { record: "diagnostic", stage: "solve", message: "no" }],
    ["a record with no message", { record: "diagnostic", stage: "solve", code: "lcp" }],
    ["a record whose code is empty", { record: "diagnostic", stage: "s", code: "", message: "m" }],
  ])("answers null for %s rather than throwing", (_label, value) => {
    expect(() => readDiagnostic(value)).not.toThrow();
    expect(readDiagnostic(value)).toBeNull();
  });

  it("renders a field it cannot serialise rather than failing the whole entry", () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    const read = readDiagnostic({
      record: "diagnostic",
      stage: "solve",
      code: "lcp",
      severity: "error",
      message: "no solution",
      fields: { loop: cyclic },
    });

    expect(() => describeDiagnostic(read as never)).not.toThrow();
    expect(describeDiagnostic(read as never)).toContain("loop: (unreadable)");
  });
});

describe("what the host is told about a refusal", () => {
  const posted: unknown[] = [];

  beforeEach(() => {
    posted.length = 0;
    setVsCodeApi({
      postMessage: (message: unknown) => {
        posted.push(message);
      },
      getState: () => null,
      setState: (state: unknown) => state,
    });
  });

  afterEach(() => {
    setVsCodeApi(null);
  });

  it("sends the record, so the host reads `code`/`where`/`fields` and not the sentence", () => {
    const record = fixture("compile-underivable-define") as { message: string };
    reportCompileFailure(record.message, readDiagnostic(record), "file:///w/sheet.gsim_sch");

    expect(posted).toEqual([
      {
        type: "gsim/compileFailed",
        message: record.message,
        diagnostic: record,
        source: "file:///w/sheet.gsim_sch",
      },
    ]);
  });

  it("sends the message and no record when the refusal carried none", () => {
    // `loadDocument`'s serde errors are about the *call*, not about anything drawn, and the
    // engine throws them as a plain message by design. No `diagnostic` key at all -- the host
    // then has a message and no place, which is true.
    reportCompileFailure("missing field `paradigm` at line 1 column 115", null, "file:///w/s");

    expect(posted).toEqual([
      {
        type: "gsim/compileFailed",
        message: "missing field `paradigm` at line 1 column 115",
        source: "file:///w/s",
      },
    ]);
  });

  it("is inert outside a VS Code host rather than throwing", () => {
    setVsCodeApi(null);
    expect(() => reportCompileFailure("no", null)).not.toThrow();
    expect(posted).toEqual([]);
  });
});

/**
 * The end of the chain, and the reason #356 became actionable: the record is not merely
 * specified, it comes out of the WebAssembly bundle committed to this repository.
 */
describe("the committed engine bundle, refusing a real document", () => {
  let engine: Engine;

  beforeAll(async () => {
    resetEngineForTests();
    engine = await initEngine(new Uint8Array(readFileSync(WASM)));
  }, 30_000);

  afterEach(() => {
    resetEngineForTests();
  });

  function refusalOf(mutate: (model: Record<string, never>) => void): unknown {
    const document = JSON.parse(readFileSync(EXAMPLE, "utf8"));
    mutate(document.model);
    try {
      compileSchematic(engine, document);
    } catch (error) {
      return error;
    }
    throw new Error("the document compiled; the case under test needs one that does not");
  }

  it("names the block in `where.blocks` — what the deleted regex was reconstructing", () => {
    const thrown = refusalOf((model) => {
      (model as { blocks: { type: string }[] }).blocks[0].type = "source.voltage.quantum";
    });
    const read = readDiagnostic(thrown);

    expect(read?.code).toBe("unknown-type");
    expect(read?.stage).toBe("compile");
    // The block id, as data, from the compiler that refused -- not matched out of the English.
    expect(diagnosticBlocks(read)).toEqual(["vin"]);
    // gsim-core#253 added the engine's nearest names as a field, for its hint template.
    expect(read?.fields).toMatchObject({ type: "source.voltage.quantum" });
    expect(Array.isArray((read?.fields as { closest?: unknown })?.closest)).toBe(true);
  });

  it("names the port too, when the refusal is about one port", () => {
    const thrown = refusalOf((model) => {
      const m = model as unknown as { wires: unknown[] };
      m.wires = m.wires.slice(1);
    });
    const read = readDiagnostic(thrown);

    expect(read?.code).toBe("floating-port");
    expect(read?.where?.port).toBe("p");
    expect(describeDiagnostic(read as never)).toContain("block vin (port p)");
  });

  it("throws the record's message, then its hint, as the Error's one string", () => {
    // gsim-core#219 (#162): the advice moved out of `message` into `hint`. An `Error` has room
    // for one string, so it carries the message, then the hint, and the record keeps them apart.
    const thrown = refusalOf((model) => {
      (model as { blocks: { type: string }[] }).blocks[0].type = "source.voltage.quantum";
    });
    const read = readDiagnostic(thrown);

    expect(read?.hint).toBeTruthy();
    expect(read?.message).not.toContain(read?.hint as string);
    expect((thrown as Error).message).toBe(`${read?.message}. ${read?.hint}`);
    expect((thrown as Error).message).toContain("source.voltage.quantum");
    // Both halves reach the user, the message first.
    const text = describeDiagnostic(read as never);
    expect(text.split("\n")[0]).toBe(read?.message);
    expect(text).toContain(read?.hint as string);
  });

  it("carries no record for a document the schema itself rejects", () => {
    // `loadDocument` runs before `compile`, and its serde failure is not an L4 diagnostic. The
    // caller falls back to the message, which is what it always showed.
    let thrown: unknown;
    try {
      compileSchematic(engine, { id: "m", name: "m", blocks: [{ id: "b1" }] });
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(Error);
    expect(readDiagnostic(thrown)).toBeNull();
    expect(diagnosticBlocks(readDiagnostic(thrown))).toEqual([]);
  });
});

/**
 * #371. The subsystem refusals gsim-core#191/#192 added have no recorded fixture upstream, so the
 * record is taken from the committed bundle itself, refusing a grouped sheet, and held to the
 * code vocabulary copied beside the fixtures (`registry/codes.json`).
 */
describe("the committed engine bundle, refusing a grouped sheet", () => {
  let engine: Engine;
  const compileCodes = (
    JSON.parse(readFileSync(join(FIXTURES, "registry", "codes.json"), "utf8")) as {
      stages: { compile: { codes: string[] } };
    }
  ).stages.compile.codes;

  beforeAll(async () => {
    resetEngineForTests();
    engine = await initEngine(new Uint8Array(readFileSync(WASM)));
  }, 30_000);

  afterEach(() => {
    resetEngineForTests();
  });

  type Model = {
    blocks: { id: string; subsystem?: { blocks: unknown[] } | null }[];
    wires: unknown[];
  };

  function refusalOf(mutate: (model: Model) => void): unknown {
    const document = JSON.parse(readFileSync(GROUPED, "utf8"));
    mutate(document.model);
    try {
      compileSchematic(engine, document);
    } catch (error) {
      return error;
    }
    throw new Error("the document compiled; the case under test needs one that does not");
  }

  const body = (model: Model) => {
    const inner = model.blocks.find((block) => block.id === "rc_filter")?.subsystem;
    if (!inner) throw new Error("grouped_subsystem.gsim_sch has no rc_filter body");
    return inner;
  };

  it("refuses an id used at two levels with a declared code, as an error that renders", () => {
    const thrown = refusalOf((model) => {
      const twin = JSON.parse(JSON.stringify(body(model).blocks[0]));
      twin.id = "V1";
      body(model).blocks.push(twin);
    });
    const read = readDiagnostic(thrown);

    expect(read?.code).toBe("subsystem-duplicate-id");
    expect(compileCodes).toContain(read?.code);
    expect(read?.stage).toBe("compile");
    expect(read?.severity).toBe("error");
    // The thrown text is the record's message followed by its hint, which every code carries
    // since gsim-core#253; the rendering leads with the same message and shows the hint below.
    const rendered = describeDiagnostic(read as never);
    expect((thrown as Error).message.startsWith(rendered.split("\n")[0] as string)).toBe(true);
    expect(read?.hint).toBeTruthy();
    expect(rendered).toContain(read?.hint as string);
  });

  it("refuses a wire to a port the subsystem does not declare, with a declared code", () => {
    const thrown = refusalOf((model) => {
      model.wires.push({
        id: "w_nope",
        from: { block: "V1", port: "n" },
        to: { block: "rc_filter", port: "nope" },
        waypoints: [],
        pinned: false,
        net: null,
        kind: "physical-electrical",
      });
    });
    const read = readDiagnostic(thrown);

    expect(read?.code).toBe("subsystem-unknown-port");
    expect(compileCodes).toContain(read?.code);
    expect(read?.severity).toBe("error");
  });
});

/**
 * gsim-core#217 (#163). A duplicate that is not a block has its own code and carries its name in
 * `fields`, not in `where.blocks`: a definition, a sheet parameter, a bus type or a wire is not
 * something to outline on the canvas. Each record is taken from the committed bundle, refusing
 * the second declaration through the call the editor makes.
 */
describe("the committed engine bundle, refusing a duplicate that is not a block", () => {
  let engine: Engine;
  const buildCodes = (
    JSON.parse(readFileSync(join(FIXTURES, "registry", "codes.json"), "utf8")) as {
      stages: { build: { codes: string[] } };
    }
  ).stages.build.codes;

  beforeAll(async () => {
    resetEngineForTests();
    engine = await initEngine(new Uint8Array(readFileSync(WASM)));
  }, 30_000);

  afterEach(() => {
    resetEngineForTests();
  });

  const modelOf = (response: string): string => JSON.stringify(JSON.parse(response).model);
  const thrownBy = (call: () => unknown): unknown => {
    try {
      call();
    } catch (error) {
      return error;
    }
    throw new Error("the call succeeded; the case under test needs a refusal");
  };
  const block = (id: string, type: string) =>
    JSON.stringify({
      type,
      paradigm: "physical-network",
      domain: "physical-electrical",
      position: [0, 0],
      rotation: 0,
      id,
      params: {},
    });

  const cases: Array<[string, () => unknown, string, string]> = [
    [
      "duplicate-subckt-def",
      () => {
        const def = JSON.stringify({
          id: "leaf",
          name: "LEAF",
          ports: [{ id: "a", kind: "physical-electrical" }],
        });
        const model = modelOf(engine.addSubcktDef(engine.newModel("m", "M", 10n), def));
        return thrownBy(() => engine.addSubcktDef(model, def));
      },
      "id",
      "leaf",
    ],
    [
      "duplicate-param",
      () => {
        const model = engine.addModelParam(engine.newModel("m", "M", 10n), "Rload", "10");
        return thrownBy(() => engine.addModelParam(model, "Rload", "20"));
      },
      "name",
      "Rload",
    ],
    [
      "duplicate-bus-type",
      () => {
        const model = engine.declareBusType(engine.newModel("m", "M", 10n), "Meas", '["v","i"]');
        return thrownBy(() => engine.declareBusType(model, "Meas", '["v"]'));
      },
      "name",
      "Meas",
    ],
    [
      "duplicate-wire",
      () => {
        let model = engine.newModel("m", "M", 10n);
        model = modelOf(engine.addBlock(model, block("r1", "passive.resistor")));
        model = modelOf(engine.addBlock(model, block("c1", "passive.capacitor")));
        const from = JSON.stringify({ block: "r1", port: "p" });
        const to = JSON.stringify({ block: "c1", port: "n" });
        const opts = JSON.stringify({ id: "w1" });
        model = modelOf(engine.connect(model, from, to, "physical-electrical", opts));
        return thrownBy(() => engine.connect(model, from, to, "physical-electrical", opts));
      },
      "id",
      "w1",
    ],
  ];

  it.each(cases)(
    "refuses with %s, naming it in fields and marking no block",
    (code, refuse, key, name) => {
      const read = readDiagnostic(refuse());

      expect(read?.code).toBe(code);
      expect(read?.stage).toBe("build");
      expect(buildCodes).toContain(code);
      expect(read?.fields?.[key]).toBe(name);
      expect(diagnosticBlocks(read)).toEqual([]);
      const text = describeDiagnostic(read as never);
      expect(text.split("\n")[0]).toBe(read?.message);
      expect(text).toContain(`${key}: ${name}`);
      if (read?.hint !== undefined) expect(text).toContain(read.hint);
    },
  );
});
