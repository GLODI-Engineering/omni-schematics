/**
 * Which blocks a run found fault with (#256).
 *
 * Driven by the same failures the Problems panel is given, parsed from real engine and compiler
 * output rather than from hand-written strings, so that a change to either grammar is caught
 * here too.
 */
import { describe, expect, it } from "vitest";

import { readCompilerDiagnostics, readSolverFailures } from "./code-block-failure";
import { faultedBlocks } from "./code-block-faults";

/** The run's code blocks, as `RunRequest.codeBlocks` carries them. */
const BLOCKS = [
  { blockId: "GAIN", artifact: "./gain.so", sourceCandidates: ["gain.c", "src/gain.c"] },
  { blockId: "CTRL", artifact: "./ctrl.so", sourceCandidates: ["ctrl.c"] },
  { blockId: "PY1", sourceCandidates: ["./ctrl_bad.py"] },
];

describe("a failure the engine named a block for", () => {
  it("is taken as given, because nothing here knows better", () => {
    // Real output: the engine prints the block in backticks for this variant.
    const failures = readSolverFailures([
      "error: CScript(ArityMismatch): C-script block `CTRL` declares 2 inputs and the netlist wires 3",
    ]);
    expect(failures[0]?.block).toBe("CTRL");
    expect(faultedBlocks(failures, BLOCKS)).toEqual([{ id: "CTRL", severity: "error" }]);
  });

  it("is still a fault when the editor never listed that block", () => {
    const failures = readSolverFailures([
      "error: CScript(ArityMismatch): C-script block `OTHER` declares 2 inputs and the netlist wires 3",
    ]);
    expect(faultedBlocks(failures, BLOCKS)).toEqual([{ id: "OTHER", severity: "error" }]);
  });
});

describe("a failure that carries only a file", () => {
  it("is mapped back through the blocks that reference it", () => {
    const failures = readCompilerDiagnostics(["gain.c:12:5: error: expected ';' before '}' token"]);
    expect(failures[0]?.block).toBeUndefined();
    expect(faultedBlocks(failures, BLOCKS)).toEqual([{ id: "GAIN", severity: "error" }]);
  });

  it("matches across the two spellings of the same file", () => {
    // The compiler prints the path it was handed; the document holds this editor's candidates.
    // A base name is what they share.
    const failures = readCompilerDiagnostics([
      "/project/case/src/gain.c:12:5: error: expected ';' before '}' token",
    ]);
    expect(faultedBlocks(failures, BLOCKS)).toEqual([{ id: "GAIN", severity: "error" }]);
  });

  it("carries a warning through as a warning", () => {
    const failures = readCompilerDiagnostics([
      "ctrl.c:4:9: warning: unused variable 'spare' [-Wunused-variable]",
    ]);
    expect(faultedBlocks(failures, BLOCKS)).toEqual([{ id: "CTRL", severity: "warning" }]);
  });

  it("lets an error win over a warning on the same block", () => {
    const failures = readCompilerDiagnostics([
      "ctrl.c:4:9: warning: unused variable 'spare' [-Wunused-variable]",
      "ctrl.c:9:1: error: expected declaration or statement at end of input",
    ]);
    expect(faultedBlocks(failures, BLOCKS)).toEqual([{ id: "CTRL", severity: "error" }]);
  });

  it("finds the block from the library it failed to load, not only from a source", () => {
    // #256's own example: four cscript blocks and one stale library. The engine names the `.so`,
    // which is the block's `artifact` and is in none of its `sourceCandidates` -- so matching
    // sources alone would mark nothing here, which is the whole scenario unmarked.
    const failures = readSolverFailures([
      "error: CScript(Load): failed to load C-script library ./gain.so: dlopen failed: ./gain.so: cannot open shared object file: No such file or directory",
    ]);
    expect(faultedBlocks(failures, BLOCKS)).toEqual([{ id: "GAIN", severity: "error" }]);
  });

  it("finds the block from a stem that resolved to no library at all", () => {
    // Real output from `general-simulator 0.11.0`, run on this editor's own fixture: a `lib=`
    // with no suffix is resolved against the platform's library names, and the message lists
    // every candidate it tried. It names neither a block nor a file with a line -- only the
    // `lib=` as the document wrote it.
    const failures = readSolverFailures([
      "error: CScript(LoadNoCandidate): `lib=./gain` carries no library suffix, so it was taken as a stem and resolved to this platform's own library names; none of them could be loaded: [./libgain.so: dlopen failed: ./libgain.so: cannot open shared object file: No such file or directory] [./gain.so: dlopen failed: ./gain.so: cannot open shared object file: No such file or directory]",
    ]);
    expect(faultedBlocks(failures, BLOCKS)).toEqual([{ id: "GAIN", severity: "error" }]);
  });

  it("lets an error win over a warning whichever arrives first", () => {
    const warningFirst = readCompilerDiagnostics([
      "ctrl.c:4:9: warning: unused variable 'spare' [-Wunused-variable]",
      "ctrl.c:9:1: error: expected declaration or statement at end of input",
    ]);
    const errorFirst = readCompilerDiagnostics([
      "ctrl.c:9:1: error: expected declaration or statement at end of input",
      "ctrl.c:4:9: warning: unused variable 'spare' [-Wunused-variable]",
    ]);
    expect(faultedBlocks(warningFirst, BLOCKS)).toEqual([{ id: "CTRL", severity: "error" }]);
    expect(faultedBlocks(errorFirst, BLOCKS)).toEqual([{ id: "CTRL", severity: "error" }]);
  });

  it("finds the Python block from a traceback's own file", () => {
    const failures = readSolverFailures([
      "error: PyBlock(Exception): Python block ./ctrl_bad.py raised in `output`: Traceback (most recent call last):",
      '  File "./ctrl_bad.py", line 10, in output',
      "NameError: name 'undefined_name' is not defined",
    ]);
    expect(faultedBlocks(failures, BLOCKS)).toEqual([{ id: "PY1", severity: "error" }]);
  });
});

describe("what is deliberately not marked", () => {
  it("marks nothing for a failure with neither a block nor a file", () => {
    // It still reaches the Problems panel. A mark that cannot be placed is absent rather than
    // placed wrongly: a wrong mark sends a user to read code that is fine.
    const failures = readSolverFailures(["error: Solver(Singular): the matrix is singular at t=0"]);
    expect(faultedBlocks(failures, BLOCKS)).toEqual([]);
  });

  it("marks nothing when the file belongs to no block on this sheet", () => {
    const failures = readCompilerDiagnostics([
      "/usr/include/stdio.h:33:10: error: unterminated #include",
    ]);
    expect(faultedBlocks(failures, BLOCKS)).toEqual([]);
  });

  it("marks nothing when the run carried no code blocks at all", () => {
    const failures = readCompilerDiagnostics(["gain.c:12:5: error: expected ';'"]);
    expect(faultedBlocks(failures)).toEqual([]);
  });
});

describe("the list itself", () => {
  it("is in document order, so the same sheet reports the same list twice", () => {
    const failures = readCompilerDiagnostics([
      "ctrl.c:9:1: error: expected declaration or statement at end of input",
      "gain.c:12:5: error: expected ';' before '}' token",
    ]);
    expect(faultedBlocks(failures, BLOCKS).map((fault) => fault.id)).toEqual(["GAIN", "CTRL"]);
  });

  it("names a block once however many failures it has", () => {
    const failures = readCompilerDiagnostics([
      "gain.c:1:1: error: one",
      "gain.c:2:1: error: two",
      "gain.c:3:1: error: three",
    ]);
    expect(faultedBlocks(failures, BLOCKS)).toHaveLength(1);
  });
});

describe("a crash marks the block it came from (#582)", () => {
  const SEGV =
    "error: the C-script block `CTL` (./libcrash) crashed with SIGSEGV (an invalid memory access) " +
    "inside `cscript_output`, at t = 3e-6 s, step 2. The fault is in that library's code; the run " +
    "cannot continue.";

  const blocks = [
    { blockId: "CTL", sourceCandidates: ["ctrl.c"], artifact: "libcrash" },
    { blockId: "PWM", sourceCandidates: ["pwm.c"], artifact: "libpwm" },
  ];

  it("marks that block and no other, through the one reading of the transcript", () => {
    // The whole point of #582: the run dies with an empty-looking failure, and the canvas has to
    // say which of the sheet's C blocks it was. Fed through `readSolverFailures` rather than a
    // hand-made failure, so this and the Problems entry cannot disagree.
    expect(faultedBlocks(readSolverFailures([SEGV]), blocks)).toEqual([
      { id: "CTL", severity: "error" },
    ]);
  });

  it("marks it even when the sheet never listed that block", () => {
    // A `cscript` block whose library the engine refused before the editor listed it is still a
    // real fault, and the existing rule puts it last rather than dropping it.
    expect(faultedBlocks(readSolverFailures([SEGV]), [])).toEqual([
      { id: "CTL", severity: "error" },
    ]);
  });

  it("marks nothing when the run printed no crash", () => {
    expect(faultedBlocks(readSolverFailures(["t = 1e-6 s, step 1"]), blocks)).toEqual([]);
  });
});
