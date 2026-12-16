/**
 * #500: a compiler error with no file and line reaches the Problems panel.
 *
 * `gcc: error: unrecognized command-line option '-Wbogus-flag'` has no `file:line:`, so
 * `readCompilerDiagnostics` made nothing of it and the user saw only
 * `ctrl: the compiler exited 1` in the Output channel. The failed step now writes one more
 * line, which the reader turns into one entry on the `.gsim_sch`: the step, the compiler's
 * first error line, and the build-plan field it most likely came from.
 */
import { describe, expect, it } from "vitest";

import {
  likelyBuildField,
  readCompilerDiagnostics,
  unplacedBuildFailureLine,
} from "./code-block-failure";
import { type BuildIo, type CodeBuildStep, runCodeBuild } from "./code-build";
import { publishFailures } from "./code-diagnostics";

function step(overrides: Partial<CodeBuildStep> = {}): CodeBuildStep {
  return {
    id: "ctrl",
    kind: "shared-library",
    lang: "c",
    sources: ["code/ctrl.c"],
    includes: ["code"],
    defines: [],
    omitted_defines: [],
    flags: ["-O2", "-Wbogus-flag"],
    libs: ["m", "fastmath"],
    needs: [],
    artifact: "runs/ctrl",
    blocks: ["CTRL"],
    ...overrides,
  };
}

/** A compiler that exits 1 with `stderr`, and writes nothing. */
function failingIo(stderr: string): BuildIo {
  return {
    exists: () => false,
    modifiedAt: () => null,
    readText: () => null,
    writeText: () => {},
    mkdirp: () => {},
    run: () => ({ started: true, code: 1, stdout: "", stderr }),
    now: () => new Date("2026-12-17T00:00:00Z"),
  };
}

/** What the run's transcript holds after building `stepToBuild` with a failing compiler. */
function transcriptOf(stepToBuild: CodeBuildStep, stderr: string): string[] {
  const lines: string[] = [];
  runCodeBuild(
    [stepToBuild],
    failingIo(stderr),
    { cwd: "/sheet", compiler: { program: "gcc", source: "discovered" }, platform: "linux" },
    (_severity, text) => lines.push(text),
  );
  return lines;
}

describe("a build error with no file and line (#500)", () => {
  it("a rejected flag becomes one Problems entry naming the step, the error and the flags", () => {
    const transcript = transcriptOf(
      step(),
      "gcc: error: unrecognized command-line option '-Wbogus-flag'",
    );
    const failures = readCompilerDiagnostics(transcript);
    expect(failures).toHaveLength(1);
    const [failure] = failures;
    expect(failure?.location).toBeUndefined();
    expect(failure?.block).toBe("CTRL");
    expect(failure?.message).toBe(
      "build step `ctrl` for block `CTRL` failed: gcc: error: unrecognized command-line option '-Wbogus-flag' (most likely from the build plan's flags)",
    );
  });

  it("lands on the .gsim_sch, the place for a failure with no file of its own", () => {
    const failures = readCompilerDiagnostics(
      transcriptOf(step(), "gcc: error: unrecognized command-line option '-Wbogus-flag'"),
    );
    const published = publishFailures(
      { set: () => {}, delete: () => {}, clear: () => {}, dispose: () => {} },
      { resolve: (file) => file, schematic: "/sheet/buck.gsim_sch", key: (uri) => uri },
      failures,
    );
    expect([...published.keys()]).toEqual(["/sheet/buck.gsim_sch"]);
  });

  it("a library the linker cannot find is blamed on the libraries", () => {
    const transcript = transcriptOf(
      step(),
      [
        "/usr/bin/ld: cannot find -lfastmath: No such file or directory",
        "collect2: error: ld returned 1 exit status",
      ].join("\n"),
    );
    const [failure] = readCompilerDiagnostics(transcript);
    expect(failure?.message).toContain("cannot find -lfastmath");
    expect(failure?.message).toContain("(most likely from the build plan's libraries)");
  });

  it("adds nothing when the compiler already said file and line", () => {
    const transcript = transcriptOf(step(), "code/ctrl.c:3:1: error: expected ';'");
    const failures = readCompilerDiagnostics(transcript);
    expect(failures).toHaveLength(1);
    expect(failures[0]?.location).toEqual({ file: "code/ctrl.c", line: 3, column: 1 });
  });

  it("still makes an entry when the compiler printed nothing", () => {
    const [failure] = readCompilerDiagnostics(transcriptOf(step({ blocks: ["A", "B"] }), ""));
    expect(failure?.message).toBe("build step `ctrl` failed: the compiler printed nothing");
    expect(failure?.block).toBeUndefined();
  });
});

describe("likelyBuildField (#500)", () => {
  const plan = { flags: ["-Wbogus-flag"], includes: ["vendor/inc"], libs: ["fastmath"] };

  it("names the field whose token the error quotes", () => {
    expect(
      likelyBuildField(plan, "gcc: error: unrecognized command-line option '-Wbogus-flag'"),
    ).toBe("flags");
    expect(likelyBuildField(plan, "ld: library not found for -lfastmath")).toBe("libraries");
    expect(likelyBuildField(plan, "cc1: error: vendor/inc: No such file or directory")).toBe(
      "include directories",
    );
    expect(likelyBuildField(plan, "cc1: error: 'vendor/inc': No such file or directory")).toBe(
      "include directories",
    );
  });

  it("falls back to the error's wording, and says nothing when that does not tell either", () => {
    expect(
      likelyBuildField(plan, "LINK : fatal error LNK1181: cannot open input file 'x.lib'"),
    ).toBe("libraries");
    expect(likelyBuildField(plan, "cl : Command line error D8021 : invalid numeric argument")).toBe(
      "flags",
    );
    expect(likelyBuildField(plan, "gcc: internal compiler error: Segmentation fault")).toBe(
      undefined,
    );
  });

  it("the sentence is null when a placed error is already there", () => {
    expect(unplacedBuildFailureLine(step(), "a.c:1:1: error: x")).toBeNull();
  });
});
