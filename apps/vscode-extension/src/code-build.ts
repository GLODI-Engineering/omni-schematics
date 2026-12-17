/**
 * Building a sheet's code blocks before the run that needs them (#261, part of #239).
 *
 * `gsim-core`'s decision 0009 hands this module a finished input: `CompileOutput.code_build`
 * arrives beside the netlist, from the **same** `compile()` call and the same read of the
 * parameters, with steps already in dependency order and every define already resolved to the
 * value the netlist carries for the same parameter. Nothing here re-derives any of it. What is
 * left is a statement about a *machine* — which compiler, how a flag is spelled, what a shared
 * library is called — and that is deliberately the only thing this file knows.
 *
 * ## Why a build at all
 *
 * Without one, a C block's library is whatever happens to be on disk. #235 measured what that
 * costs: a library one build behind its source runs, exits 0, writes a complete result and
 * reports the previous code's numbers. The staleness check refuses that case, which is correct
 * and is also a dead end — the user is told to rebuild and has nowhere to do it from.
 *
 * ## The two checks, and why both
 *
 * **Timestamps** catch an edited source. **The build record** catches everything they cannot:
 * an artifact built last week, on another branch, at another sweep point, is *newer* than its
 * sources and has nothing to do with this circuit. Only the record, which carries the resolved
 * defines themselves (0009 §6), can say `L_F was built as 2.8e-06 and the circuit now says
 * 3.2e-06`.
 *
 * When a step covers the artifact, a disagreement is a **reason to rebuild** rather than a
 * refusal: the tool can resolve it, and refusing would leave the user to run the compiler by
 * hand with the defines the tool just computed. When nothing covers it — an artifact built
 * outside the editor, or a machine with no compiler — the disagreement **refuses the run**,
 * naming the define and both values, which is what 0009 §6 and #261 ask for. The refusal is
 * the fallback for the case the builder cannot fix, not the first answer to a case it can.
 *
 * ## No shell, ever
 *
 * Every spawn is an argv. This project's own path has a space and an accent in it, and a
 * command line that is re-split by a shell loses both.
 */
import * as path from "node:path";

import { unplacedBuildFailureLine } from "./code-block-failure";

/** One step of the sheet's build, exactly as `gsim-core` resolved it (0009 §4). */
export interface CodeBuildStep {
  id: string;
  kind: string;
  lang: string;
  sources: string[];
  includes: string[];
  /** Flagless `NAME=VALUE` tokens in 0009 §7's canonical order. */
  defines: string[];
  /** `optional` defines whose parameter was absent — left out on purpose, and recorded as such. */
  omitted_defines: string[];
  flags: string[];
  libs: string[];
  needs: string[];
  /** The block's own `lib`, which is the one place a sheet names its artifact. */
  artifact: string;
  blocks: string[];
  /** Present exactly when a bound define resolved to a structured value `-D` carries badly. */
  header?: { path: string; defines: string[] };
}

/** The compiler this machine is using, as the record carries it. */
export interface BuildCompiler {
  program: string;
  /** `"block"`, `"setting"` or `"discovered"` — `CompilerReport.source`. */
  source: string;
}

/** What a build wrote beside its artifact, and what a later run compares against (0009 §6). */
export interface BuildRecord {
  format: "gsim-build-record/1";
  step: string;
  artifact: string;
  defines: string[];
  omitted_defines: string[];
  includes: string[];
  sources: string[];
  libs: string[];
  flags: string[];
  header?: { path: string; defines: string[] };
  compiler: BuildCompiler;
  built_at: string;
}

/** The outside world, injected so every branch below is testable without one. */
export interface BuildIo {
  exists(absolute: string): boolean;
  /** Milliseconds, or `null` when the file is not there. */
  modifiedAt(absolute: string): number | null;
  readText(absolute: string): string | null;
  writeText(absolute: string, text: string): void;
  mkdirp(absolute: string): void;
  run(
    program: string,
    args: string[],
    cwd: string,
  ): { started: boolean; code: number | null; stdout: string; stderr: string };
  now(): Date;
}

export interface BuildOptions {
  /** The schematic's own folder: every path in a step is relative to it (0009, 0005). */
  cwd: string;
  compiler: BuildCompiler;
  platform: NodeJS.Platform;
  /**
   * Where the engine keeps `gsim_cscript.h`, from its own `--capabilities` (#304).
   *
   * Every step gets it, not only the ones that look like they need it: an unused `-I` costs
   * nothing, and deciding which sources need it means parsing C to find out. Absent when the
   * engine reports none, which is an engine older than the key -- a block that only computes
   * builds either way, and one that calls `gsim_watch` or `gsim_event` cannot build without it.
   */
  engineInclude?: string;
}

export type StepOutcome =
  | { kind: "built"; step: string; command: string[]; output: string }
  | { kind: "up-to-date"; step: string; detail: string }
  | { kind: "failed"; step: string; command: string[]; output: string; detail: string }
  | { kind: "refused"; step: string; detail: string };

export interface BuildOutcome {
  ok: boolean;
  steps: StepOutcome[];
  /** The first thing that went wrong, as a sentence for the run's summary. */
  summary?: string;
}

/**
 * Whether a program wants MSVC's flags, matched on the **file name**.
 *
 * A named compiler is usually a path, and `C:\\...\\cl.exe` wants MSVC's flags exactly as much
 * as a bare `cl.exe` does. The same rule `toolchain-probe.ts` uses for its own probe.
 */
export function isMsvc(program: string): boolean {
  const name = program.replace(/\\/g, "/").split("/").pop() ?? program;
  return name === "cl.exe" || name === "cl";
}

/** The library suffixes `cscript-ffi` treats as "already named", so a stem is not one of these. */
const LIBRARY_SUFFIXES = ["so", "dylib", "dll"];

/**
 * The file a step's artifact actually is, on this platform.
 *
 * `lib=` is resolved by the engine (`cscript_ffi::library_candidates`): a path that already
 * carries a library suffix is itself, and a **stem** resolves to the platform's own library
 * names — `libctrl.so` then `ctrl.so` on Unix, `libctrl.dylib` then `ctrl.dylib` on macOS,
 * `ctrl.dll` then `libctrl.dll` on Windows. This writes the **first** candidate of the
 * platform, which is the one that platform's own toolchain produces and therefore the one the
 * loader finds first. Writing the second would work and would also leave the first shadowing
 * it forever the day someone creates one.
 */
export function artifactFile(artifact: string, platform: NodeJS.Platform): string {
  const extension = path.extname(artifact).replace(/^\./, "").toLowerCase();
  if (LIBRARY_SUFFIXES.includes(extension)) {
    return artifact;
  }
  const directory = path.dirname(artifact);
  const name = path.basename(artifact);
  const spelled =
    platform === "win32"
      ? `${name}.dll`
      : platform === "darwin"
        ? `lib${name}.dylib`
        : `lib${name}.so`;
  return directory === "." ? spelled : path.join(directory, spelled);
}

/** Where a step's build record goes: beside its artifact, named after it. */
export function recordFile(artifactFileName: string): string {
  return `${artifactFileName}.gsim-build.json`;
}

/**
 * The command line for one step, on one machine.
 *
 * The step says *what* (sources, includes, defines, libs, flags); this says *how*, and the two
 * halves are kept apart on purpose — `gsim-core` names no compiler and no flag spelling, which
 * is what lets one document build on three platforms.
 *
 * `flags` are the sheet's own and go last among the inputs, so a sheet can override an
 * optimisation level this function chose. They are opaque by design (0009), which is the reason
 * a sheet from elsewhere deserves the same trust decision as any other code it brings.
 */
export function compileArgv(
  step: CodeBuildStep,
  options: BuildOptions,
): { program: string; args: string[] } {
  const artifact = artifactFile(step.artifact, options.platform);
  const program = options.compiler.program;
  if (isMsvc(program)) {
    return {
      program,
      args: [
        "/nologo",
        "/LD",
        // The engine's own include directory first, so a sheet that declares a directory of
        // its own shadows it rather than being shadowed by it.
        ...(options.engineInclude === undefined ? [] : [`/I${options.engineInclude}`]),
        ...step.includes.map((directory) => `/I${directory}`),
        ...step.defines.map((define) => `/D${define}`),
        // Forced onto the compile line rather than `#include`d by the source: the header is a
        // build output that the user's own file knows nothing about (0009 §3).
        ...(step.header === undefined ? [] : [`/FI${step.header.path}`]),
        ...step.flags,
        ...step.sources,
        `/Fe${artifact}`,
        ...step.libs.map((lib) => `${lib}.lib`),
      ],
    };
  }
  return {
    program,
    args: [
      "-shared",
      // On every Unix: a shared library without it links on x86-64 Linux by accident and fails
      // elsewhere, which is the same class of mistake as a wrong ABI declaration.
      "-fPIC",
      "-O2",
      // See the MSVC branch above: the engine's own, first.
      ...(options.engineInclude === undefined ? [] : [`-I${options.engineInclude}`]),
      ...step.includes.map((directory) => `-I${directory}`),
      ...step.defines.map((define) => `-D${define}`),
      ...(step.header === undefined ? [] : ["-include", step.header.path]),
      ...step.flags,
      ...step.sources,
      "-o",
      artifact,
      ...step.libs.map((lib) => `-l${lib}`),
    ],
  };
}

/** The record a successful build writes (0009 §6). */
export function recordFor(
  step: CodeBuildStep,
  compiler: BuildCompiler,
  platform: NodeJS.Platform,
  now: Date,
): BuildRecord {
  return {
    format: "gsim-build-record/1",
    step: step.id,
    artifact: artifactFile(step.artifact, platform),
    defines: [...step.defines],
    omitted_defines: [...step.omitted_defines],
    includes: [...step.includes],
    sources: [...step.sources],
    libs: [...step.libs],
    flags: [...step.flags],
    ...(step.header === undefined
      ? {}
      : { header: { path: step.header.path, defines: [...step.header.defines] } }),
    compiler: { ...compiler },
    built_at: now.toISOString(),
  };
}

/** Element-wise, in order, as 0009 §6 defines the comparison. */
function firstDifference(
  name: string,
  built: readonly string[],
  now: readonly string[],
): string | null {
  const length = Math.max(built.length, now.length);
  for (let index = 0; index < length; index += 1) {
    const was = built[index];
    const is = now[index];
    if (was === is) continue;
    if (was === undefined)
      return `${name}: the circuit now has '${is}', which this artifact was not built with`;
    if (is === undefined)
      return `${name}: this artifact was built with '${was}', which the circuit no longer has`;
    return `${name}: this artifact was built with '${was}' and the circuit now says '${is}'`;
  }
  return null;
}

/**
 * What the artifact beside this record disagrees with the circuit about, or `null`.
 *
 * The record carries the resolved defines themselves rather than a digest of them, so that the
 * answer is `L_F was built as 2.8e-06 and the circuit now says 3.2e-06` rather than
 * `digest mismatch` — a sentence a user can act on versus one they cannot (0009 §6).
 */
export function disagreement(
  record: unknown,
  step: CodeBuildStep,
  compiler: BuildCompiler,
  platform: NodeJS.Platform,
): string | null {
  if (record === null || typeof record !== "object") {
    return "there is no readable build record beside it";
  }
  const found = record as Partial<BuildRecord>;
  if (found.format !== "gsim-build-record/1") {
    return `its build record is '${String(found.format)}', which this version does not understand`;
  }
  const expected = recordFor(step, compiler, platform, new Date(0));
  for (const [name, built, wanted] of [
    ["define", found.defines ?? [], expected.defines],
    ["omitted define", found.omitted_defines ?? [], expected.omitted_defines],
    ["source", found.sources ?? [], expected.sources],
    ["include directory", found.includes ?? [], expected.includes],
    ["library", found.libs ?? [], expected.libs],
    ["flag", found.flags ?? [], expected.flags],
    ["generated constant", found.header?.defines ?? [], expected.header?.defines ?? []],
  ] as const) {
    const difference = firstDifference(name, built, wanted);
    if (difference !== null) return difference;
  }
  // A library built by a compiler the user did not name, with flags they did not choose, is a
  // library whose provenance nothing records. Treated exactly like a changed define.
  if (found.compiler?.program !== compiler.program) {
    return `this artifact was built with '${String(found.compiler?.program)}' and this run uses '${compiler.program}'`;
  }
  return null;
}

/** Why this step must run, or `null` when its artifact is already the right one. */
export function rebuildReason(
  step: CodeBuildStep,
  io: BuildIo,
  options: BuildOptions,
): string | null {
  const absolute = (relative: string) => path.resolve(options.cwd, relative);
  const artifact = absolute(artifactFile(step.artifact, options.platform));
  const builtAt = io.modifiedAt(artifact);
  if (builtAt === null) {
    return "there is no library yet";
  }
  for (const source of step.sources) {
    const changedAt = io.modifiedAt(absolute(source));
    if (changedAt === null) {
      // Refused rather than treated as fresh: a source that is not there cannot have produced
      // the artifact beside it, and building would fail with a worse message than this one.
      return `its source ${source} is missing`;
    }
    if (changedAt > builtAt) {
      return `${source} is newer than the library`;
    }
  }
  const text = io.readText(absolute(recordFile(artifactFile(step.artifact, options.platform))));
  let parsed: unknown = null;
  if (text !== null) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }
  const stale = disagreement(parsed, step, options.compiler, options.platform);
  return stale === null ? null : stale;
}

/**
 * Build every step, in the order the engine gave them.
 *
 * One spawn per step, no shell. Each step's command line is reported verbatim before it runs:
 * for a compile with a dozen `-D` defines that line is the single most useful thing in the
 * Output panel, and it is what a user needs in order to reproduce the build by hand.
 */
export function runCodeBuild(
  steps: readonly CodeBuildStep[],
  io: BuildIo,
  options: BuildOptions,
  onOutput: (severity: "info" | "warning" | "error", text: string) => void,
): BuildOutcome {
  const outcomes: StepOutcome[] = [];
  const absolute = (relative: string) => path.resolve(options.cwd, relative);

  for (const step of steps) {
    if (step.kind !== "shared-library") {
      // Refused rather than skipped: a skipped step leaves an artifact nobody built, which is
      // the silent failure this whole feature exists to end (0009 §10).
      const detail = `step '${step.id}' is a '${step.kind}' step, which this editor cannot build`;
      onOutput("error", detail);
      outcomes.push({ kind: "refused", step: step.id, detail });
      return { ok: false, steps: outcomes, summary: detail };
    }

    const reason = rebuildReason(step, io, options);
    if (reason === null) {
      const detail = `${step.id}: up to date`;
      onOutput("info", detail);
      outcomes.push({ kind: "up-to-date", step: step.id, detail });
      continue;
    }

    const artifact = artifactFile(step.artifact, options.platform);
    try {
      io.mkdirp(path.dirname(absolute(artifact)));
      if (step.header !== undefined) {
        // A build output, never a source: it sits beside the artifact, is rewritten every run
        // and must not land in the user's own folder where it would look like something they
        // wrote and would be stale the moment a parameter changed (0009 §3).
        io.mkdirp(path.dirname(absolute(step.header.path)));
        io.writeText(
          absolute(step.header.path),
          [
            "/* Generated by Omni Schematics from this sheet's parameters. Do not edit:",
            " * it is rewritten on every run, and it is what makes the block's constants",
            " * and the circuit's the same numbers. */",
            ...step.header.defines,
            "",
          ].join("\n"),
        );
      }
    } catch (error) {
      const detail = `${step.id}: could not prepare the build directory: ${error instanceof Error ? error.message : String(error)}`;
      onOutput("error", detail);
      outcomes.push({ kind: "refused", step: step.id, detail });
      return { ok: false, steps: outcomes, summary: detail };
    }

    const { program, args } = compileArgv(step, options);
    onOutput("info", `building ${step.id} (${reason})`);
    onOutput("info", [program, ...args].join(" "));

    const result = io.run(program, args, options.cwd);
    const said = [result.stdout, result.stderr]
      .map((stream) => stream.trimEnd())
      .filter((stream) => stream !== "")
      .join("\n");
    for (const text of said === "" ? [] : said.split("\n")) {
      // Every line, at `error` when the build failed and `warning` when it did not: a compiler
      // that exits 0 with warnings is still saying something worth seeing, and the Problems
      // panel reads these lines whatever their severity here.
      onOutput(result.started && result.code === 0 ? "warning" : "error", text);
    }

    if (!result.started) {
      const detail = `${step.id}: could not start '${program}'${said === "" ? "" : `: ${said}`}`;
      onOutput("error", detail);
      outcomes.push({
        kind: "failed",
        step: step.id,
        command: [program, ...args],
        output: said,
        detail,
      });
      return { ok: false, steps: outcomes, summary: `Could not start the compiler '${program}'` };
    }
    if (result.code !== 0 || !io.exists(absolute(artifact))) {
      const detail =
        result.code === 0
          ? `${step.id}: the compiler exited 0 and wrote no ${artifact}`
          : `${step.id}: the compiler exited ${result.code === null ? "without a status" : String(result.code)}`;
      onOutput("error", detail);
      // #500: an error with no `file:line` (a rejected flag, a library the linker cannot find)
      // reached only this channel. This line is what puts it on the Problems panel.
      const unplaced = unplacedBuildFailureLine(step, said);
      if (unplaced !== null) {
        onOutput("error", unplaced);
      }
      outcomes.push({
        kind: "failed",
        step: step.id,
        command: [program, ...args],
        output: said,
        detail,
      });
      return {
        ok: false,
        steps: outcomes,
        summary: `Building ${step.blocks.join(", ") || step.id} failed`,
      };
    }

    try {
      io.writeText(
        absolute(recordFile(artifact)),
        `${JSON.stringify(recordFor(step, options.compiler, options.platform, io.now()), null, 2)}\n`,
      );
    } catch (error) {
      // The artifact is built and correct; the record is what makes it checkable *next* time.
      // Reported rather than fatal, and said out loud rather than swallowed, because a run that
      // silently stops recording is a run whose next staleness check is vacuous.
      onOutput(
        "warning",
        `${step.id}: built, but the build record could not be written: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    outcomes.push({ kind: "built", step: step.id, command: [program, ...args], output: said });
  }

  return { ok: true, steps: outcomes };
}
