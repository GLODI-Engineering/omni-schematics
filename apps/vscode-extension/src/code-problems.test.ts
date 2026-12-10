/**
 * #237 — the half that imports `vscode`, exercised end to end against real engine output.
 *
 * `code-diagnostics.test.ts` asserts the placement decision and `code-block-failure.test.ts`
 * the grammars. This asserts that the three fit together: real solver output in, a clickable
 * entry on the right file and line out, and the lifecycle that keeps a fixed error from
 * surviving as a squiggle.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { CodeProblems } from "./code-problems";
import { readDiagnostic } from "./diagnostic";
import { liftRecordsToBlocks } from "./solve-records";
import { type Diagnostic, createRecordingDiagnosticCollection } from "./test-support/vscode-stub";

/** The two slices of `vscode` `CodeProblems` touches, recording what it was handed. */
function host() {
  const collection = createRecordingDiagnosticCollection("Omni Schematics");
  let changed:
    | ((event: { document: { uri: unknown }; contentChanges: unknown[] }) => void)
    | undefined;
  return {
    collection,
    languages: { createDiagnosticCollection: () => collection },
    workspace: {
      onDidChangeTextDocument: (listener: typeof changed) => {
        changed = listener;
        return { dispose: () => {} };
      },
    },
    edit(uri: unknown) {
      changed?.({ document: { uri }, contentChanges: [{}] });
    },
    touchWithoutChanging(uri: unknown) {
      changed?.({ document: { uri }, contentChanges: [] });
    },
  };
}

const SHEET = {
  fsPath: "/project/sheet.gsim_sch",
  toString: () => "file:///project/sheet.gsim_sch",
};

// Real output, from `general-simulator` built at the head of the branch that made these errors
// sayable. Written as the array of lines a run's output arrives as.
const PYTHON_TRACEBACK = [
  "error: PyBlock(Exception): Python block ./ctrl_bad.py raised in `output`: Traceback (most recent call last):",
  '  File "./ctrl_bad.py", line 10, in output',
  "    return 2.0 * u + undefined_name",
  "                     ^^^^^^^^^^^^^^",
  "NameError: name 'undefined_name' is not defined",
];

const OCTAVE_RUNTIME = [
  "error: Octave(Runtime): Octave raised in /project/case/dbl_bad.m: 'nosuchvariable' undefined near line 3, column 13",
];

const MISSING_LIBRARY = [
  "error: CScript(Load): failed to load C-script library ./gain.so: dlopen failed: ./gain.so: cannot open shared object file: No such file or directory",
];

describe("CodeProblems", () => {
  it("puts an Octave failure on its own file and line, clickable", () => {
    const vs = host();
    const problems = new CodeProblems(vs.languages as never, vs.workspace as never);
    const count = problems.report(
      { workingDirectory: "/project/case", schematic: SHEET as never },
      OCTAVE_RUNTIME,
    );
    expect(count).toBe(1);
    const diagnostics = vs.collection.entries.get("file:///project/case/dbl_bad.m") as
      | Diagnostic[]
      | undefined;
    expect(diagnostics).toHaveLength(1);
    // 1-based from the tool, 0-based in the editor.
    expect(diagnostics?.[0]?.range.start.line).toBe(2);
    expect(diagnostics?.[0]?.range.start.character).toBe(12);
    expect(diagnostics?.[0]?.source).toBe("Omni Schematics");
  });

  it("resolves a relative path against the directory the solver ran in", () => {
    // `./ctrl_bad.py` is relative to the schematic's own folder, which is where the solver was
    // spawned (#234) -- not to the workspace root and not to this process's cwd.
    const vs = host();
    const problems = new CodeProblems(vs.languages as never, vs.workspace as never);
    problems.report(
      { workingDirectory: "/project/case", schematic: SHEET as never },
      PYTHON_TRACEBACK,
    );
    const diagnostics = vs.collection.entries.get("file:///project/case/ctrl_bad.py") as
      | Diagnostic[]
      | undefined;
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics?.[0]?.range.start.line).toBe(9);
    // The exception, which is on the traceback's last line rather than in the engine's own
    // sentence -- and is the whole reason anyone opens the entry.
    expect(diagnostics?.[0]?.message).toContain("NameError");
  });

  it("puts a failure with no file on the schematic rather than nowhere", () => {
    const vs = host();
    const problems = new CodeProblems(vs.languages as never, vs.workspace as never);
    const count = problems.report(
      { workingDirectory: "/project/case", schematic: SHEET as never },
      MISSING_LIBRARY,
    );
    expect(count).toBe(1);
    expect(vs.collection.entries.get("file:///project/sheet.gsim_sch")).toHaveLength(1);
  });

  it("reports a compiler diagnostic and a solver error in the same collection", () => {
    const vs = host();
    const problems = new CodeProblems(vs.languages as never, vs.workspace as never);
    const count = problems.report(
      { workingDirectory: "/project/case", schematic: SHEET as never },
      ["ctrl.c:7:14: error: use of undeclared identifier 'k'", ...OCTAVE_RUNTIME],
    );
    expect(count).toBe(2);
    expect(vs.collection.entries.get("file:///project/case/ctrl.c")).toHaveLength(1);
    expect(vs.collection.entries.get("file:///project/case/dbl_bad.m")).toHaveLength(1);
  });

  it("clears on a new run, so a fixed error does not survive as a squiggle", () => {
    const vs = host();
    const problems = new CodeProblems(vs.languages as never, vs.workspace as never);
    problems.report(
      { workingDirectory: "/project/case", schematic: SHEET as never },
      OCTAVE_RUNTIME,
    );
    problems.beginRun();
    expect(vs.collection.entries.size).toBe(0);
    // And a second report with nothing wrong leaves the panel empty rather than keeping the old.
    problems.report({ workingDirectory: "/project/case", schematic: SHEET as never }, ["t,V(n1)"]);
    expect(vs.collection.entries.size).toBe(0);
  });

  it("forgets a file's diagnostics when that file is edited", () => {
    const vs = host();
    const problems = new CodeProblems(vs.languages as never, vs.workspace as never);
    problems.report(
      { workingDirectory: "/project/case", schematic: SHEET as never },
      OCTAVE_RUNTIME,
    );
    const uri = { toString: () => "file:///project/case/dbl_bad.m" };
    vs.edit(uri);
    expect(vs.collection.entries.has("file:///project/case/dbl_bad.m")).toBe(false);
  });

  it("leaves them alone for an event that changed nothing", () => {
    // `onDidChangeTextDocument` fires for a dirty-flag change too. Clearing on those would make
    // a diagnostic vanish for no reason the user can see.
    const vs = host();
    const problems = new CodeProblems(vs.languages as never, vs.workspace as never);
    problems.report(
      { workingDirectory: "/project/case", schematic: SHEET as never },
      OCTAVE_RUNTIME,
    );
    vs.touchWithoutChanging({ toString: () => "file:///project/case/dbl_bad.m" });
    expect(vs.collection.entries.has("file:///project/case/dbl_bad.m")).toBe(true);
  });

  it("drops the collection and its subscription when disposed", () => {
    const vs = host();
    const problems = new CodeProblems(vs.languages as never, vs.workspace as never);
    problems.dispose();
    expect(vs.collection.calls).toContain("dispose");
  });

  it("steals no focus, which is the half the Problems panel cannot be trusted to do", () => {
    // Asserted against the module's own source, because the failure mode is someone adding a
    // `showTextDocument` later to be helpful: the canvas must stay where the user left it.
    //
    // Comments are stripped first. The module's own doc comment *names* those calls in order to
    // say it does not make them, and a check that matched the prose would be a check that can
    // only be satisfied by deleting the explanation.
    const source = (
      require("node:fs").readFileSync(
        require("node:path").join(__dirname, "code-problems.ts"),
        "utf8",
      ) as string
    )
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/[^\n]*/g, "");
    expect(source).not.toContain("showTextDocument");
    expect(source).not.toContain("revealRange");
    expect(source).not.toContain("executeCommand");
  });
});

// ---------------------------------------------------------------------------
// A compile refusal, which produces no run and so no transcript (#260)
// ---------------------------------------------------------------------------

describe("a compile refusal", () => {
  // The engine's own sentence, from `gsim-core`'s `CompileError::UnderivableDefine`. Decision
  // 0009 makes this a refusal on purpose: a block compiled without the define would disagree
  // with the circuit it is wired into, and the run would report a confident wrong answer.
  const REFUSAL =
    "underivable-define: define 'L_F' is built from model parameter 'L_f', and that parameter is not in this sheet. " +
    "Refusing to build rather than guess: a block compiled without this define would disagree with the circuit it is " +
    "wired into, and the run would report a confident wrong answer";

  it("lands on the schematic, naming the define and the parameter it wanted", () => {
    // Both names, because a refusal that does not say which parameter it wanted is a refusal
    // the user cannot act on.
    const vs = host();
    const problems = new CodeProblems(vs.languages as never, vs.workspace as never);
    const count = problems.reportCompileFailure(
      { workingDirectory: "/project", schematic: SHEET as never },
      REFUSAL,
    );
    expect(count).toBe(1);
    const diagnostics = vs.collection.entries.get("file:///project/sheet.gsim_sch") as Diagnostic[];
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.message).toContain("L_F");
    expect(diagnostics[0]?.message).toContain("L_f");
    // `DiagnosticSeverity.Error` is 0 in VS Code's own enum, which the stub mirrors.
    expect(diagnostics[0]?.severity).toBe(0);
    expect(diagnostics[0]?.source).toBe("Omni Schematics");
  });

  it("names the blocks the engine says it affects, and carries the stable code", () => {
    // #356. These used to be a list the webview recovered by running `/define '([^']+)'/` over
    // `REFUSAL` above; they are now `where.blocks` off the engine's own record, and the entry
    // carries `code` so the panel can be searched for `underivable-define`.
    const vs = host();
    const problems = new CodeProblems(vs.languages as never, vs.workspace as never);
    problems.reportCompileFailure(
      { workingDirectory: "/project", schematic: SHEET as never },
      REFUSAL,
      {
        record: "diagnostic",
        stage: "compile",
        code: "underivable-define",
        severity: "error",
        where: { blocks: ["CTRL", "MOD"] },
        fields: { define: "L_F", param: "L_f" },
        message: REFUSAL,
      },
    );
    const diagnostics = vs.collection.entries.get("file:///project/sheet.gsim_sch") as Diagnostic[];
    expect(diagnostics[0]?.message).toContain("blocks CTRL, MOD");
    expect(diagnostics[0]?.message).toContain("define: L_F");
    expect(diagnostics[0]?.code).toBe("underivable-define");
  });

  it("carries no code and marks no block for a refusal with no record", () => {
    // Rule 3. `loadDocument`'s serde failures arrive this way, and `undefined` is how VS Code
    // spells "this entry has no code" -- a placeholder would be searchable and meaningless.
    const vs = host();
    const problems = new CodeProblems(vs.languages as never, vs.workspace as never);
    problems.reportCompileFailure(
      { workingDirectory: "/project", schematic: SHEET as never },
      "missing field `paradigm` at line 1 column 115",
    );
    const diagnostics = vs.collection.entries.get("file:///project/sheet.gsim_sch") as Diagnostic[];
    expect(diagnostics[0]?.message).toBe("missing field `paradigm` at line 1 column 115");
    expect(diagnostics[0]?.code).toBeUndefined();
  });

  it("takes the record's own severity, so a warning is not published as an error", () => {
    const vs = host();
    const problems = new CodeProblems(vs.languages as never, vs.workspace as never);
    problems.reportCompileFailure(
      { workingDirectory: "/project", schematic: SHEET as never },
      "the capture for Vcap ends at 1.5 ms but the run continues to 2 ms",
      {
        record: "diagnostic",
        stage: "solve",
        code: "wave-capture-too-short",
        severity: "warning",
        message: "the capture for Vcap ends at 1.5 ms but the run continues to 2 ms",
      },
    );
    const diagnostics = vs.collection.entries.get("file:///project/sheet.gsim_sch") as Diagnostic[];
    // `DiagnosticSeverity.Warning` is 1 in VS Code's own enum, which the stub mirrors.
    expect(diagnostics[0]?.severity).toBe(1);
  });

  it("renders a code it has never heard of, with its fields, rather than dropping it", () => {
    // Contract rule 4, from the host's side: the fixture-driven version of this is in
    // `diagnostic.test.ts`; this is the one that proves the *entry* survives it.
    const vs = host();
    const problems = new CodeProblems(vs.languages as never, vs.workspace as never);
    const count = problems.reportCompileFailure(
      { workingDirectory: "/project", schematic: SHEET as never },
      "a producer newer than this consumer reported something",
      {
        record: "diagnostic",
        stage: "a-stage-from-the-future",
        code: "a-code-this-consumer-has-never-heard-of",
        severity: "warning",
        fields: { anything: "at all" },
        message: "a producer newer than this consumer reported something",
      },
    );
    expect(count).toBe(1);
    const diagnostics = vs.collection.entries.get("file:///project/sheet.gsim_sch") as Diagnostic[];
    expect(diagnostics[0]?.code).toBe("a-code-this-consumer-has-never-heard-of");
    expect(diagnostics[0]?.message).toContain("anything: at all");
  });

  it("replaces the last run's entries rather than adding to them", () => {
    // A squiggle that survives a fix is worse than none: the user fixes the code, runs, sees
    // the same error and concludes the fix did not work.
    const vs = host();
    const problems = new CodeProblems(vs.languages as never, vs.workspace as never);
    problems.report(
      { workingDirectory: "/project/case", schematic: SHEET as never },
      OCTAVE_RUNTIME,
    );
    expect(vs.collection.entries.has("file:///project/case/dbl_bad.m")).toBe(true);

    problems.reportCompileFailure(
      { workingDirectory: "/project", schematic: SHEET as never },
      REFUSAL,
    );
    expect(vs.collection.entries.has("file:///project/case/dbl_bad.m")).toBe(false);
    expect(vs.collection.entries.has("file:///project/sheet.gsim_sch")).toBe(true);
  });

  it("is forgotten when the sheet is edited", () => {
    const vs = host();
    const problems = new CodeProblems(vs.languages as never, vs.workspace as never);
    problems.reportCompileFailure(
      { workingDirectory: "/project", schematic: SHEET as never },
      REFUSAL,
    );
    expect(vs.collection.entries.has("file:///project/sheet.gsim_sch")).toBe(true);
    vs.edit(SHEET);
    expect(vs.collection.entries.has("file:///project/sheet.gsim_sch")).toBe(false);
  });

  it("says nothing at all for a sheet that was never saved", () => {
    // Nowhere to attach it. The output channel has the message either way, and a diagnostic
    // with no file is a diagnostic nobody can click.
    const vs = host();
    const problems = new CodeProblems(vs.languages as never, vs.workspace as never);
    const count = problems.reportCompileFailure({ workingDirectory: "/project" }, REFUSAL);
    expect(count).toBe(0);
    expect(vs.collection.entries.size).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// The contract's own recorded records, as Problems entries (#371)
// ---------------------------------------------------------------------------

describe("a recorded L4 record, as a Problems entry", () => {
  const FIXTURES = join(__dirname, "..", "..", "..", "tests", "fixtures", "l4-diagnostics");
  const record = (name: string) => JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), "utf8"));

  // `DiagnosticSeverity.Error` is 0 and `.Warning` 1 in VS Code's own enum, which the stub mirrors.
  it.each([
    ["solve-sample-period-below-step", 1],
    ["solve-duty-out-of-range", 1],
    ["solve-table-input-out-of-range", 1],
    ["solve-non-finite-block-output", 0],
    ["solve-wave-capture-too-short", 0],
    ["compile-pid-integral-time-zero", 0],
    ["compile-unknown-bus-member", 0],
  ])("publishes %s at the severity it was recorded with", (name, severity) => {
    const vs = host();
    const problems = new CodeProblems(vs.languages as never, vs.workspace as never);
    const recorded = record(name);
    problems.reportCompileFailure(
      { workingDirectory: "/project", schematic: SHEET as never },
      recorded.message,
      readDiagnostic(recorded),
    );
    const diagnostics = vs.collection.entries.get("file:///project/sheet.gsim_sch") as Diagnostic[];
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.severity).toBe(severity);
    expect(diagnostics[0]?.code).toBe(recorded.code);
    expect(diagnostics[0]?.message.split("\n")[0]).toBe(recorded.message);
  });
});

// ---------------------------------------------------------------------------
// A run's own L4 records, from its event stream (#390)
// ---------------------------------------------------------------------------

describe("a run's L4 records", () => {
  const fixture = (name: string): Diagnostic => {
    const read = readDiagnostic(
      JSON.parse(
        readFileSync(
          join(__dirname, "..", "..", "..", "tests", "fixtures", "l4-diagnostics", `${name}.json`),
          "utf8",
        ),
      ),
    );
    if (read === null) throw new Error(`${name} is not a record`);
    return read as unknown as Diagnostic;
  };
  const entries = (vs: ReturnType<typeof host>) =>
    vs.collection.entries.get("file:///project/sheet.gsim_sch") as Diagnostic[];

  it("publishes a warning a completed run reported, as a warning, with its code", () => {
    // Until #390 this was a line in Output that scrolled away. The engine also prints it on
    // stderr as `warning: ...`, which the transcript reader does not take for a failure.
    const record = fixture("solve-sample-period-below-step");
    const vs = host();
    const problems = new CodeProblems(vs.languages as never, vs.workspace as never);
    const count = problems.report(
      { workingDirectory: "/project", schematic: SHEET as never },
      [`warning: ${record.message as string}`],
      [record as never],
    );
    expect(count).toBe(1);
    // `DiagnosticSeverity.Warning` is 1 in VS Code's own enum, which the stub mirrors.
    expect(entries(vs)[0]?.severity).toBe(1);
    expect(entries(vs)[0]?.code).toBe("sample-period-below-step");
    expect(entries(vs)[0]?.message).toContain("Affects element CTRL.");
  });

  it("makes a failed run's record and its stderr line one entry, coded by the record", () => {
    // The CLI prints `error: <message>` and writes the same message into the record. Two
    // entries for one failure would be wrong; one with no code is what #390 reported.
    const record = fixture("solve-non-finite-block-output");
    const vs = host();
    const problems = new CodeProblems(vs.languages as never, vs.workspace as never);
    const count = problems.report(
      { workingDirectory: "/project", schematic: SHEET as never },
      [`error: ${record.message as string}`],
      [record as never],
    );
    expect(count).toBe(1);
    expect(entries(vs)[0]?.code).toBe("non-finite-block-output");
    expect(entries(vs)[0]?.severity).toBe(0);
    expect(entries(vs)[0]?.message).toContain("At t = 0.0005000000000000056 s, step 499.");
  });

  it("joins a failed run's record to its stderr failure: the record's code, the traceback's line", () => {
    // The CLI prints `error: {message}` and writes that same message into the record. The
    // transcript keeps what only it has -- the file and line in the traceback -- and the record
    // decides the code and the severity. One failure, one entry.
    const record = {
      record: "diagnostic",
      stage: "solve",
      code: "py-block",
      severity: "error",
      where: { element: "CTRL" },
      when: { time: 2e-6, step: 2 },
      message: PYTHON_TRACEBACK.map((line) => line.replace(/^error: /, "")).join("\n"),
    };
    const vs = host();
    const problems = new CodeProblems(vs.languages as never, vs.workspace as never);
    const count = problems.report(
      { workingDirectory: "/project", schematic: SHEET as never },
      PYTHON_TRACEBACK,
      [record as never],
    );
    expect(count).toBe(1);
    const onScript = vs.collection.entries.get("file:///project/ctrl_bad.py") as Diagnostic[];
    expect(onScript).toHaveLength(1);
    expect(onScript[0]?.range.start.line).toBe(9);
    expect(onScript[0]?.code).toBe("py-block");
    expect(onScript[0]?.message).toContain("NameError");
    expect(onScript[0]?.message).toContain("At t = 0.000002 s, step 2.");
  });

  it("keeps a record that matches no stderr line as an entry of its own", () => {
    const record = fixture("solve-lcp-ray-termination");
    const vs = host();
    const problems = new CodeProblems(vs.languages as never, vs.workspace as never);
    const count = problems.report(
      { workingDirectory: "/project", schematic: SHEET as never },
      MISSING_LIBRARY,
      [record as never],
    );
    expect(count).toBe(2);
    expect(entries(vs).map((entry) => entry.code)).toEqual([undefined, "lcp"]);
  });
});

// ---------------------------------------------------------------------------
// A run's L4 record, marked on the block it is about (#399)
// ---------------------------------------------------------------------------

describe("a run's L4 record on the canvas", () => {
  const fixture = (name: string) => {
    const read = readDiagnostic(
      JSON.parse(
        readFileSync(
          join(__dirname, "..", "..", "..", "tests", "fixtures", "l4-diagnostics", `${name}.json`),
          "utf8",
        ),
      ),
    );
    if (read === null) throw new Error(`${name} is not a record`);
    return read;
  };
  const entries = (vs: ReturnType<typeof host>) =>
    vs.collection.entries.get("file:///project/sheet.gsim_sch") as Diagnostic[];
  const MAP = {
    elements: [
      { element: "CTRL", blocks: ["ctrl"] },
      { element: "BAD", blocks: ["bad"] },
      { element: "XSUB.TBL", blocks: ["XSUB", "TBL"] },
    ],
  };

  it("marks the block a warning is about, as a warning", () => {
    const record = fixture("solve-sample-period-below-step");
    const vs = host();
    const problems = new CodeProblems(vs.languages as never, vs.workspace as never);
    const lifted = liftRecordsToBlocks([record], MAP);
    expect(problems.faultsIn([`warning: ${record.message}`], [], lifted)).toEqual([
      { id: "ctrl", severity: "warning" },
    ]);
  });

  it("marks the block a failed run's record is about, as an error, joined to its stderr line", () => {
    const record = fixture("solve-non-finite-block-output");
    const vs = host();
    const problems = new CodeProblems(vs.languages as never, vs.workspace as never);
    const lifted = liftRecordsToBlocks([record], MAP);
    expect(problems.faultsIn([`error: ${record.message}`], [], lifted)).toEqual([
      { id: "bad", severity: "error" },
    ]);
    problems.report(
      { workingDirectory: "/project", schematic: SHEET as never },
      [`error: ${record.message}`],
      lifted,
    );
    expect(entries(vs)).toHaveLength(1);
    expect(entries(vs)[0]?.message).toContain("Affects block bad, element BAD.");
  });

  it("marks nothing for an element the map does not name, and still lists the record", () => {
    // An imported deck has no map at all. The entry in Problems is what says where; a mark
    // guessed from the name could land on a block that is fine.
    const record = fixture("solve-table-input-out-of-range");
    for (const provenance of [MAP, undefined]) {
      const vs = host();
      const problems = new CodeProblems(vs.languages as never, vs.workspace as never);
      const lifted = liftRecordsToBlocks([record], provenance);
      expect(problems.faultsIn([], [], lifted)).toEqual([]);
      expect(
        problems.report({ workingDirectory: "/project", schematic: SHEET as never }, [], lifted),
      ).toBe(1);
      expect(entries(vs)[0]?.message).toContain("Affects element TBL.");
      expect(entries(vs)[0]?.severity).toBe(1);
    }
  });
});
