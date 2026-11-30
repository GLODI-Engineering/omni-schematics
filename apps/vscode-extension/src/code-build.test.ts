/**
 * Building a sheet's code blocks before the run that needs them (#261).
 *
 * The failure under test is **not** "the compiler was not called". It is the one this
 * repository family keeps finding and #235 measured: a library whose constants disagree with
 * the circuit it is wired into runs, exits 0, writes a complete result and reports a confident
 * wrong answer. A failed build costs a minute; a wrong constant survives a study.
 *
 * So the tests that matter here are the ones about *not* building, and about building again:
 * an artifact that is newer than its sources and was built for a different circuit is the case
 * timestamps cannot see and the build record exists for.
 */
import { describe, expect, it } from "vitest";

import {
  type BuildCompiler,
  type BuildIo,
  type CodeBuildStep,
  artifactFile,
  compileArgv,
  disagreement,
  isMsvc,
  rebuildReason,
  recordFile,
  recordFor,
  runCodeBuild,
} from "./code-build";

const COMPILER: BuildCompiler = { program: "clang", source: "discovered" };

function step(overrides: Partial<CodeBuildStep> = {}): CodeBuildStep {
  return {
    id: "ctrl",
    kind: "shared-library",
    lang: "c",
    sources: ["code/cscript_ctrl.c", "code/control_law.c"],
    includes: ["code"],
    defines: ["L_F=2.8e-6", "F_SW=250000"],
    omitted_defines: [],
    flags: [],
    libs: ["m"],
    needs: [],
    artifact: "runs/case3/ctrl",
    blocks: ["CTRL"],
    ...overrides,
  };
}

/** An in-memory world: files with modification times, and a compiler that writes its output. */
function world(options: { files?: Record<string, number>; compilerExits?: number } = {}) {
  const files = new Map<string, number>(Object.entries(options.files ?? {}));
  const text = new Map<string, string>();
  const spawns: { program: string; args: string[]; cwd: string }[] = [];
  let clock = 1_000;
  const io: BuildIo = {
    exists: (absolute) => files.has(absolute) || text.has(absolute),
    modifiedAt: (absolute) => files.get(absolute) ?? (text.has(absolute) ? 1 : null),
    readText: (absolute) => text.get(absolute) ?? null,
    writeText: (absolute, value) => {
      text.set(absolute, value);
      clock += 1;
      files.set(absolute, clock);
    },
    mkdirp: () => {},
    run: (program, args, cwd) => {
      spawns.push({ program, args, cwd });
      const code = options.compilerExits ?? 0;
      if (code === 0) {
        // A real compiler writes its `-o`, which is what makes the artifact exist afterwards.
        const output = args[args.indexOf("-o") + 1] ?? "";
        clock += 1;
        files.set(`/sheet/${output}`, clock);
      }
      return {
        started: true,
        code,
        stdout: "",
        stderr: code === 0 ? "" : "ctrl.c:3:1: error: oops",
      };
    },
    now: () => new Date("2026-11-29T10:00:00Z"),
  };
  return { io, files, text, spawns };
}

const OPTIONS = { cwd: "/sheet", compiler: COMPILER, platform: "linux" as NodeJS.Platform };
const lines: { severity: string; text: string }[] = [];
const collect = (severity: "info" | "warning" | "error", text: string) => {
  lines.push({ severity, text });
};

// ---------------------------------------------------------------------------------------------
// The artifact is the file the solver will actually open
// ---------------------------------------------------------------------------------------------

describe("the artifact's name", () => {
  it("writes the first candidate the engine looks for, per platform", () => {
    // `cscript_ffi::library_candidates` resolves a stem to `libctrl.so` then `ctrl.so` on Unix,
    // `libctrl.dylib` then `ctrl.dylib` on macOS, and `ctrl.dll` then `libctrl.dll` on Windows.
    // Writing anything but the first leaves the loader finding a different file the day one
    // exists -- which is a wrong library with no error at all.
    expect(artifactFile("runs/case3/ctrl", "linux")).toBe("runs/case3/libctrl.so");
    expect(artifactFile("runs/case3/ctrl", "darwin")).toBe("runs/case3/libctrl.dylib");
    expect(artifactFile("runs/case3/ctrl", "win32")).toBe("runs/case3/ctrl.dll");
  });

  it("leaves a name that already carries a library suffix exactly as written", () => {
    // The engine treats such a `lib=` as one candidate: itself. Renaming it here would build a
    // file nothing loads.
    expect(artifactFile("runs/ctrl.so", "linux")).toBe("runs/ctrl.so");
    expect(artifactFile("runs/ctrl.dll", "linux")).toBe("runs/ctrl.dll");
  });

  it("does not mistake a dotted stem for a suffix", () => {
    expect(artifactFile("runs/ctrl.v2", "linux")).toBe("runs/libctrl.v2.so");
  });

  it("puts the record beside the artifact", () => {
    expect(recordFile("runs/case3/libctrl.so")).toBe("runs/case3/libctrl.so.gsim-build.json");
  });
});

// ---------------------------------------------------------------------------------------------
// The command line
// ---------------------------------------------------------------------------------------------

describe("the command line", () => {
  it("carries the sheet's sources, includes, defines and libraries", () => {
    const { args } = compileArgv(step(), OPTIONS);
    expect(args).toEqual([
      "-shared",
      "-fPIC",
      "-O2",
      "-Icode",
      "-DL_F=2.8e-6",
      "-DF_SW=250000",
      "code/cscript_ctrl.c",
      "code/control_law.c",
      "-o",
      "runs/case3/libctrl.so",
      "-lm",
    ]);
  });

  it("forces the generated header onto the line rather than expecting a source to include it", () => {
    // The header is a build *output*: the user's own file knows nothing about it, and a run
    // that required them to add an `#include` would be a run that silently works until someone
    // writes a block without one.
    const { args } = compileArgv(
      step({
        header: { path: "runs/case3/ctrl_gsim_constants.h", defines: ["#define LUT { 0, 1 }"] },
      }),
      OPTIONS,
    );
    expect(args).toContain("-include");
    expect(args[args.indexOf("-include") + 1]).toBe("runs/case3/ctrl_gsim_constants.h");
  });

  it("speaks MSVC when the compiler is MSVC, matched on the file name", () => {
    const { args } = compileArgv(step(), {
      ...OPTIONS,
      platform: "win32",
      compiler: { program: "C:\\Tools\\VC\\bin\\cl.exe", source: "setting" },
    });
    expect(args).toContain("/LD");
    expect(args).toContain("/Icode");
    expect(args).toContain("/DL_F=2.8e-6");
    expect(args).toContain("/Feruns/case3/ctrl.dll");
    expect(args.some((arg) => arg.startsWith("-"))).toBe(false);
  });

  it("knows a path to cl.exe is still MSVC, and clang is not", () => {
    expect(isMsvc("C:\\Program Files\\Microsoft Visual Studio\\VC\\bin\\cl.exe")).toBe(true);
    expect(isMsvc("cl")).toBe(true);
    expect(isMsvc("/usr/bin/clang")).toBe(false);
  });

  it("carries the engine's own include directory, so a block can use gsim_cscript.h", () => {
    // #304. `gsim_watch` and `gsim_event` are reachable only through that header, which ships
    // beside the solver binary -- so a sheet cannot name it (its `includes` are relative to the
    // schematic and the schema refuses an absolute path) and nothing else could add it.
    const { args } = compileArgv(step(), { ...OPTIONS, engineInclude: "/opt/gsim/include" });
    expect(args).toContain("-I/opt/gsim/include");
    // Before the sheet's own, so a sheet that ships its own copy of the header shadows the
    // engine's rather than the other way round.
    expect(args.indexOf("-I/opt/gsim/include")).toBeLessThan(args.indexOf("-Icode"));
  });

  it("adds no include when the engine reports none, rather than an empty -I", () => {
    // The control, and the thing that would actually break a build: `-I` with nothing after it
    // swallows the next argument. An engine older than the `cscript_include` key must leave
    // the line exactly as it was.
    const { args } = compileArgv(step(), OPTIONS);
    expect(args.filter((arg) => arg.startsWith("-I"))).toEqual(["-Icode"]);
    expect(args).not.toContain("-I");
  });

  it("speaks MSVC for the engine's include too", () => {
    const { args } = compileArgv(step(), {
      ...OPTIONS,
      platform: "win32",
      compiler: { program: "cl.exe", source: "setting" },
      engineInclude: "C:\\gsim\\include",
    });
    expect(args).toContain("/IC:\\gsim\\include");
    expect(args.some((arg) => arg.startsWith("-I"))).toBe(false);
  });

  it("puts the sheet's own flags after the ones it chose, so a sheet can override them", () => {
    const { args } = compileArgv(step({ flags: ["-O0", "-g"] }), OPTIONS);
    expect(args.indexOf("-O0")).toBeGreaterThan(args.indexOf("-O2"));
  });
});

// ---------------------------------------------------------------------------------------------
// When a build is needed — the half timestamps cannot see
// ---------------------------------------------------------------------------------------------

describe("deciding whether to build", () => {
  it("builds when there is no library yet", () => {
    const { io } = world({
      files: { "/sheet/code/cscript_ctrl.c": 5, "/sheet/code/control_law.c": 5 },
    });
    expect(rebuildReason(step(), io, OPTIONS)).toBe("there is no library yet");
  });

  it("builds when a source is newer than the library", () => {
    const { io } = world({
      files: {
        "/sheet/runs/case3/libctrl.so": 10,
        "/sheet/code/cscript_ctrl.c": 5,
        "/sheet/code/control_law.c": 20,
      },
    });
    expect(rebuildReason(step(), io, OPTIONS)).toBe("code/control_law.c is newer than the library");
  });

  it("builds when the library is newer than everything and was built for another circuit", () => {
    // The case this feature exists for. Every timestamp says "fresh"; the artifact was built at
    // a different operating point, and running it reports a confident wrong answer.
    const { io, text } = world({
      files: {
        "/sheet/runs/case3/libctrl.so": 99,
        "/sheet/code/cscript_ctrl.c": 5,
        "/sheet/code/control_law.c": 5,
      },
    });
    text.set(
      "/sheet/runs/case3/libctrl.so.gsim-build.json",
      JSON.stringify(
        recordFor(step({ defines: ["L_F=3.2e-6", "F_SW=250000"] }), COMPILER, "linux", new Date(0)),
      ),
    );
    const reason = rebuildReason(step(), io, OPTIONS);
    expect(reason).toContain("L_F=3.2e-6");
    expect(reason).toContain("L_F=2.8e-6");
  });

  it("builds when there is no record beside a library that is otherwise fresh", () => {
    const { io } = world({
      files: {
        "/sheet/runs/case3/libctrl.so": 99,
        "/sheet/code/cscript_ctrl.c": 5,
        "/sheet/code/control_law.c": 5,
      },
    });
    expect(rebuildReason(step(), io, OPTIONS)).toBe("there is no readable build record beside it");
  });

  it("does not build when the library is fresh and its record agrees", () => {
    const { io, text } = world({
      files: {
        "/sheet/runs/case3/libctrl.so": 99,
        "/sheet/code/cscript_ctrl.c": 5,
        "/sheet/code/control_law.c": 5,
      },
    });
    text.set(
      "/sheet/runs/case3/libctrl.so.gsim-build.json",
      JSON.stringify(recordFor(step(), COMPILER, "linux", new Date(0))),
    );
    expect(rebuildReason(step(), io, OPTIONS)).toBeNull();
  });

  it("says which source is missing rather than letting the compiler say it worse", () => {
    const { io } = world({
      files: { "/sheet/runs/case3/libctrl.so": 99, "/sheet/code/cscript_ctrl.c": 5 },
    });
    expect(rebuildReason(step(), io, OPTIONS)).toBe("its source code/control_law.c is missing");
  });
});

// ---------------------------------------------------------------------------------------------
// What the record compares, and what it says
// ---------------------------------------------------------------------------------------------

describe("the build record", () => {
  it("names the define, what it was built with and what the circuit says", () => {
    const built = recordFor(step({ defines: ["L_F=2.8e-6"] }), COMPILER, "linux", new Date(0));
    const said = disagreement(built, step({ defines: ["L_F=3.2e-6"] }), COMPILER, "linux");
    expect(said).toBe(
      "define: this artifact was built with 'L_F=2.8e-6' and the circuit now says 'L_F=3.2e-6'",
    );
  });

  it("tells a define omitted on purpose from one nobody noticed", () => {
    // 0009 §7.5: "built without DEBUG_LOG on purpose" and "built without it because nobody
    // noticed" are different values, and the equality test is what makes them different.
    const built = recordFor(
      step({ omitted_defines: ["DEBUG_LOG"] }),
      COMPILER,
      "linux",
      new Date(0),
    );
    expect(disagreement(built, step({ omitted_defines: [] }), COMPILER, "linux")).toContain(
      "DEBUG_LOG",
    );
    expect(
      disagreement(built, step({ omitted_defines: ["DEBUG_LOG"] }), COMPILER, "linux"),
    ).toBeNull();
  });

  it("compares a generated header by content, because its timestamp is always fresh", () => {
    const header = { path: "runs/h.h", defines: ["#define LUT { 0, 1 }"] };
    const built = recordFor(step({ header }), COMPILER, "linux", new Date(0));
    const changed = step({ header: { ...header, defines: ["#define LUT { 0, 2 }"] } });
    expect(disagreement(built, changed, COMPILER, "linux")).toContain("generated constant");
  });

  it("treats a different compiler as a different artifact", () => {
    const built = recordFor(step(), { program: "gcc", source: "discovered" }, "linux", new Date(0));
    expect(disagreement(built, step(), COMPILER, "linux")).toContain("gcc");
  });

  it("refuses a record it does not understand rather than trusting it", () => {
    expect(disagreement({ format: "something/9" }, step(), COMPILER, "linux")).toContain(
      "something/9",
    );
    expect(disagreement(null, step(), COMPILER, "linux")).toContain("no readable build record");
  });

  it("agrees with itself, which is what makes every test above mean something", () => {
    expect(
      disagreement(recordFor(step(), COMPILER, "linux", new Date(0)), step(), COMPILER, "linux"),
    ).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------
// Running the build
// ---------------------------------------------------------------------------------------------

describe("running the build", () => {
  it("spawns the compiler in the schematic's own folder and records what it built", () => {
    lines.length = 0;
    const { io, spawns, text } = world({
      files: { "/sheet/code/cscript_ctrl.c": 5, "/sheet/code/control_law.c": 5 },
    });
    const outcome = runCodeBuild([step()], io, OPTIONS, collect);
    expect(outcome.ok).toBe(true);
    expect(spawns).toHaveLength(1);
    expect(spawns[0]?.cwd).toBe("/sheet");
    expect(spawns[0]?.program).toBe("clang");
    const record = JSON.parse(text.get("/sheet/runs/case3/libctrl.so.gsim-build.json") ?? "{}");
    expect(record.format).toBe("gsim-build-record/1");
    expect(record.defines).toEqual(["L_F=2.8e-6", "F_SW=250000"]);
    expect(record.compiler).toEqual({ program: "clang", source: "discovered" });
    expect(record.built_at).toBe("2026-11-29T10:00:00.000Z");
  });

  it("prints the command verbatim before running it", () => {
    // For a compile with a dozen `-D` defines, that line is the most useful thing in the panel
    // and the only way a user reproduces the build by hand.
    lines.length = 0;
    const { io } = world({
      files: { "/sheet/code/cscript_ctrl.c": 5, "/sheet/code/control_law.c": 5 },
    });
    runCodeBuild([step()], io, OPTIONS, collect);
    const printed = lines.map((entry) => entry.text).join("\n");
    expect(printed).toContain("clang -shared -fPIC -O2 -Icode -DL_F=2.8e-6");
    expect(printed).toContain("-o runs/case3/libctrl.so -lm");
  });

  it("writes the generated header beside the artifact, not into the user's source folder", () => {
    lines.length = 0;
    const { io, text } = world({
      files: { "/sheet/code/cscript_ctrl.c": 5, "/sheet/code/control_law.c": 5 },
    });
    runCodeBuild(
      [
        step({
          header: { path: "runs/case3/ctrl_gsim_constants.h", defines: ["#define LUT { 0, 1 }"] },
        }),
      ],
      io,
      OPTIONS,
      collect,
    );
    const header = text.get("/sheet/runs/case3/ctrl_gsim_constants.h");
    expect(header).toContain("#define LUT { 0, 1 }");
    expect(header).toContain("rewritten on every run");
    expect(text.has("/sheet/code/ctrl_gsim_constants.h")).toBe(false);
  });

  it("stops at the first failure and keeps the compiler's own diagnostic", () => {
    lines.length = 0;
    const { io } = world({
      files: { "/sheet/code/cscript_ctrl.c": 5, "/sheet/code/control_law.c": 5 },
      compilerExits: 1,
    });
    const outcome = runCodeBuild([step(), step({ id: "second" })], io, OPTIONS, collect);
    expect(outcome.ok).toBe(false);
    expect(outcome.steps).toHaveLength(1);
    // The compiler's line reaches the output verbatim, which is what `CodeProblems` parses into
    // a clickable entry -- the diagnostic must not be summarised away here.
    expect(lines.some((entry) => entry.text.includes("ctrl.c:3:1: error: oops"))).toBe(true);
    expect(outcome.summary).toContain("CTRL");
  });

  it("refuses a step kind it cannot build rather than skipping it", () => {
    // A skipped step leaves an artifact nobody built, which is the silent failure this feature
    // exists to end (0009 §10).
    lines.length = 0;
    const { io, spawns } = world();
    const outcome = runCodeBuild([step({ kind: "run-host-program" })], io, OPTIONS, collect);
    expect(outcome.ok).toBe(false);
    expect(spawns).toHaveLength(0);
    expect(outcome.summary).toContain("run-host-program");
  });

  it("does nothing at all when every artifact is already the right one", () => {
    lines.length = 0;
    const { io, text, spawns } = world({
      files: {
        "/sheet/runs/case3/libctrl.so": 99,
        "/sheet/code/cscript_ctrl.c": 5,
        "/sheet/code/control_law.c": 5,
      },
    });
    text.set(
      "/sheet/runs/case3/libctrl.so.gsim-build.json",
      JSON.stringify(recordFor(step(), COMPILER, "linux", new Date(0))),
    );
    const outcome = runCodeBuild([step()], io, OPTIONS, collect);
    expect(outcome.ok).toBe(true);
    expect(spawns).toHaveLength(0);
    expect(outcome.steps[0]).toMatchObject({ kind: "up-to-date" });
  });

  it("builds the steps in the order the engine gave them", () => {
    // They arrive in dependency order -- a step appears after everything it `needs` -- so the
    // builder's only job is not to reorder them.
    lines.length = 0;
    const { io, spawns } = world({
      files: { "/sheet/code/cscript_ctrl.c": 5, "/sheet/code/control_law.c": 5 },
    });
    runCodeBuild(
      [step({ id: "first", artifact: "runs/a" }), step({ id: "second", artifact: "runs/b" })],
      io,
      OPTIONS,
      collect,
    );
    expect(spawns.map((spawn) => spawn.args[spawn.args.indexOf("-o") + 1])).toEqual([
      "runs/liba.so",
      "runs/libb.so",
    ]);
  });
});
