/**
 * One run, from a netlist to a `.gsim_sim_result` — the step that takes Python
 * out of running a simulation (#159).
 *
 * Everything here was already in this directory as a tested piece with no
 * caller: `solver-path.ts` finds the binary, `solver-run.ts` runs it,
 * `event-log.ts` reads what it found, `result-manifest.ts` writes the document.
 * This is the order they go in, and it is deliberately the only module that
 * knows that order.
 *
 * ## Why it takes its world as arguments
 *
 * Nothing here imports `vscode`. The host passes in a directory, a spawn, a
 * resolve and a sink for output, so the whole sequence runs under vitest
 * against the real solver binary and the real file system — which is the only
 * test of this that means anything. `host.ts` is the adapter: settings in,
 * `vscode.Uri` out.
 *
 * ## What it does not do
 *
 * It does not compile. The netlist arrives already compiled, as a string, and
 * that is the decision recorded on #175: the engine runs where it is already
 * loaded, in the webview, because `vsce package --no-dependencies` ships no
 * `node_modules` for a second copy to be imported from.
 *
 * It does not read a sample, either. `--format samples` has the solver write
 * the container itself, this reads only its footer for the names a manifest
 * needs, and the viewer reads windows out of it (#163). A ten-gigabyte run is
 * a path handed on, never a payload.
 */

import type { ChildProcess } from "node:child_process";
import * as cp from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import type {
  RunEventSummary,
  RunMeasurementResult,
  RunOutputLine,
  RunRequest,
  RunResult,
} from "@gensim/webview-protocol";
import { indexProvenance, originFieldsOf } from "@gensim/webview-protocol";

import { type StaleAction, checkCodeBlockFreshness } from "./code-block-staleness";
import { type BuildIo, runCodeBuild } from "./code-build";
import { type Diagnostic, describeDiagnostic } from "./diagnostic";
import { type EventLog, emptyEventLog, parseEventLogText, worstSeverity } from "./event-log";
import { type BesideIo, writeBesideSheet } from "./result-beside-sheet";
import { buildManifest, serializeManifest } from "./result-manifest";
import { type SignalContext, readMeasurements } from "./run-measurements";
import { type ProgressPoint, tailProgress } from "./run-progress";
import { workingDirectoryFor } from "./run-working-directory";
import { type SamplesIndex, readSamplesIndex } from "./samples-index";
import { liftRecordsToBlocks } from "./solve-records";
import { type ResolvedSolver, SolverNotFound } from "./solver-path";
import { type SolverOutcome, describeOutcome, runTransient, transientArgs } from "./solver-run";
import {
  type CompilerReport,
  type EngineCapabilities,
  type ProbeIo,
  chooseCompiler,
  cscriptIncludeDirectory,
  languagesNeeded,
  preflight,
  probeCompiler,
  readEngineCapabilities,
} from "./toolchain-probe";

/** The files one run owns, all inside its own directory. */
export const NETLIST_FILE = "netlist.cir";
export const SAMPLES_FILE = "run.gsim_samples";
export const EVENTS_FILE = "events.jsonl";
export const RESULT_FILE = "result.gsim_sim_result";
/**
 * The run's checkpoint, in the run's own directory (#498).
 *
 * Beside the samples rather than beside the sheet: a checkpoint belongs to one run of one deck --
 * the engine stamps it with a hash of the deck and refuses to load it into a different one -- so
 * the directory that already holds that run's netlist, samples and events is where it belongs.
 * It is also what makes a resume findable: the run directory is derived from the sheet, so the
 * checkpoint of the last run is where the next resume looks.
 */
export const CHECKPOINT_FILE = "run.gsim_checkpoint";

/**
 * Events sent to the webview per run.
 *
 * A rule on a switching converter can fire on every cycle, so a long run's log
 * is tens of thousands of records. They cross a structured-clone boundary and
 * land in a list a human reads, and neither survives that many. The cap is on
 * what travels; `eventsTotal` always carries the real number, so a truncated
 * list is never presented as complete.
 */
export const MAX_EVENTS_REPORTED = 200;

/**
 * Exit statuses that mean a rule fired, not that the run failed.
 *
 * From the solver's own `--fail-on` documentation: `2` is "a rule reached the
 * severity that makes this process exit non-zero" and `3` is "a rule ended the
 * run". Both leave a complete container and a complete event log, and both are
 * results the user wants to see — being told only "the solver exited with
 * status 2" would hide the finding that caused it. Anything else is a failure,
 * including `4` (a non-finite state), where the numbers are not to be trusted.
 */
const RULE_EXIT_CODES = new Set([2, 3]);

export interface RunDependencies {
  /** Where this run's four files go. Created if it does not exist. */
  runDirectory: string;
  /**
   * The folder holding the `.gsim_sch`, and so the directory the solver is spawned in.
   *
   * Every relative path a netlist carries -- a code block's `lib=`/`path=` above all -- is
   * written relative to the sheet, and the solver used to be spawned in `.gsim/runs/<id>/`
   * instead, where none of them resolved (#234). `undefined` for a sheet that has never been
   * saved; see `run-working-directory.ts` for what then happens.
   */
  schematicFolder?: string;
  /**
   * The sheet's own file, when its result is also to be left beside it as
   * `<sheet>.gsim_sim_result` (#534). Absent: only the run's directory is written.
   */
  besideSheet?: string;
  /** The file system calls of the beside-the-sheet write, for a test to refuse. */
  besideIo?: BesideIo;
  /**
   * What to do about a `cscript` block whose library is older than its source (#235).
   *
   * `"refuse"` by default, because a stale library is the one failure on this path that produces
   * a plausible wrong answer and calls it a success. From `omniSchematics.staleCodeBlock`;
   * `undefined` here means `"refuse"`.
   */
  staleCodeBlock?: StaleAction;
  /**
   * The compiler the user named, from `omniSchematics.compilerPath`.
   *
   * `undefined` means they named none, and the preflight discovers one. A named compiler is
   * tried alone -- see `chooseCompiler` -- so this is not a hint that discovery may override.
   */
  compilerPath?: string;
  /**
   * The outside world the toolchain preflight probes (#238). Injected only so the preflight's
   * own branches are testable; defaults to real spawns and a real temporary directory.
   */
  probeIo?: ProbeIo;
  /** The binary, or a throw carrying everywhere it was looked for. */
  resolve: () => ResolvedSolver;
  /**
   * How the solver is started. The host bakes the settings' environment in.
   *
   * `cwd` is decided here rather than by the caller, because it is a property of the run -- see
   * `workingDirectoryFor` -- and deciding it at the call site is what made #234 invisible: the
   * host passed the run directory, which is where the run's *output* goes, and nobody noticed
   * it was also where the netlist's *inputs* were being looked for.
   */
  spawn: (binary: string, args: string[], cwd: string) => ChildProcess;
  /** Lines for the Output panel, as they arrive. */
  onOutput: (lines: RunOutputLine[]) => void;
  /**
   * The run's L4 records, once the event stream has been read (#390) -- on a completed run and
   * on one that failed, which is the case that most needs them. Not called when the solver never
   * ran or was killed, since then there is no stream to read.
   */
  onDiagnostics?: (records: readonly Diagnostic[]) => void;
  /** Called once with the child, so Stop can signal it. */
  onChild?: (child: ChildProcess) => void;
  /**
   * How far a transient has got, from the solver's `--progress` records (#525), as they land.
   * When given, the run asks for them; a `dc` run reports none.
   */
  onProgress?: (point: ProgressPoint) => void;
  /**
   * Whether this binary takes `--progress`. An engine older than the flag refuses an unknown
   * argument and exits 1, so a run with an old solver must not ask for it. Absent means yes.
   */
  takesProgress?: (binary: string) => boolean;
  /** Abandon the run after this long. `undefined` waits indefinitely. */
  timeoutMs?: number;
  /**
   * The outside world the build runs in (#261). Injected only so the builder's own branches are
   * testable; defaults to real files and real spawns.
   */
  buildIo?: BuildIo;
  /** Injected in tests; defaults to the real container reader. */
  readIndex?: (file: string) => SamplesIndex;
  /** Injected in tests, so a whole document can be asserted. */
  now?: () => Date;
}

/**
 * The real world, for the toolchain preflight.
 *
 * Built lazily rather than held as a module constant so that a run which needs no probe creates
 * no temporary directory. Spawned as an argv with no shell throughout: this project's own paths
 * contain a space and an accent, and both survive exactly as long as nothing re-splits the
 * command.
 */
function nodeProbeIo(): ProbeIo {
  return {
    platform: process.platform,
    run: (program, args, cwd) => {
      const result = cp.spawnSync(program, args, { cwd, encoding: "utf8" });
      return {
        started: result.error === undefined,
        code: result.status,
        stderr: result.stderr ?? "",
        stdout: result.stdout ?? "",
      };
    },
    scratch: () => fs.mkdtempSync(path.join(os.tmpdir(), "omni-toolchain-probe-")),
    discard: (directory) => {
      try {
        fs.rmSync(directory, { recursive: true, force: true });
      } catch {
        // A probe that cannot tidy up must not fail the run it was checking.
      }
    },
    write: (directory, name, contents) => fs.writeFileSync(path.join(directory, name), contents),
    produced: (directory, name) => fs.existsSync(path.join(directory, name)),
  };
}

const line = (
  severity: RunOutputLine["severity"],
  text: string,
  source: RunOutputLine["source"] = "solver",
): RunOutputLine => ({ source, severity, text });

/**
 * Everything the solver printed, labelled by the stream it came from.
 *
 * stdout is `info` and stderr is `warning`, which is the only honest mapping
 * available: the two are separate pipes and that is all this process knows
 * about them. Telling a `cscript` compiler diagnostic apart from a solver
 * complaint by *content* is #139 step 4 and needs the diagnostics parsed into
 * a `DiagnosticCollection`; guessing from the text here would be worse than
 * being visibly unfinished. What #139 step 3 asked for — that the two streams
 * stop arriving interleaved as one opaque blob, as the sidecar merged them —
 * is what this gives, and it came free with the local spawn.
 */
const forStream = (stream: "stdout" | "stderr", text: string): RunOutputLine =>
  line(stream === "stderr" ? "warning" : "info", text);

/** A rule event as the Problems panel shows it. */
/**
 * The real world for the build, kept beside `nodeProbeIo` and for the same reason: every
 * branch of `code-build.ts` is testable without a disk or a compiler.
 *
 * Spawned as an argv with no shell throughout — this project's own path has a space and an
 * accent in it, and both survive exactly as long as nothing re-splits the command.
 */
function nodeBuildIo(): BuildIo {
  return {
    exists: (absolute) => fs.existsSync(absolute),
    modifiedAt: (absolute) => {
      try {
        return fs.statSync(absolute).mtimeMs;
      } catch {
        return null;
      }
    },
    readText: (absolute) => {
      try {
        return fs.readFileSync(absolute, "utf8");
      } catch {
        return null;
      }
    },
    writeText: (absolute, text) => fs.writeFileSync(absolute, text),
    mkdirp: (absolute) => fs.mkdirSync(absolute, { recursive: true }),
    run: (program, args, cwd) => {
      const result = cp.spawnSync(program, args, { cwd, encoding: "utf8" });
      return {
        started: result.error === undefined,
        code: result.status,
        stdout: result.stdout ?? "",
        stderr: result.stderr ?? "",
      };
    },
    now: () => new Date(),
  };
}

export function summariseEvent(event: {
  rule: string;
  target: string;
  severity: string;
  time: number;
  value: number;
  limit: number;
  unit: string;
  detail: string;
  kind?: string;
  step?: number;
  stepTime?: number;
  duration?: number | null;
}): RunEventSummary {
  return {
    rule: event.rule,
    target: event.target,
    severity: event.severity,
    time: event.time,
    value: event.value,
    limit: event.limit,
    unit: event.unit,
    detail: event.detail,
    // #357: an edge is half of a violation, and a seek goes to a step rather
    // than to an interpolated crossing. Both were parsed out of `events.jsonl`
    // and then dropped here, so a viewer had a time and no way to know whether
    // it bounded anything. Optional because a record may carry neither, and a
    // reader must be able to tell an absent field from a zero.
    ...(event.kind !== undefined ? { kind: event.kind } : {}),
    ...(event.step !== undefined ? { step: event.step } : {}),
    ...(event.stepTime !== undefined ? { stepTime: event.stepTime } : {}),
    ...(event.duration !== undefined ? { duration: event.duration } : {}),
  };
}

/** One readable line for an event, for the Output channel. */
export function describeEvent(event: RunEventSummary): string {
  const unit = event.unit ? ` ${event.unit}` : "";
  const where = event.target ? ` on ${event.target}` : "";
  const why = event.detail ? ` (${event.detail})` : "";
  return (
    `${event.rule}${where}: ${event.value}${unit} against a limit of ` +
    `${event.limit}${unit} at t=${event.time} s${why}`
  );
}

/**
 * Read the event log the run was told to write, if it wrote one.
 *
 * An absent file is an empty log, not an error: the solver writes it "only for
 * a netlist that declares rules", so every deck without rules would otherwise
 * fail at the last step of a successful run. A file that is there and
 * unreadable *is* reported, as a warning, because a diagnostic channel must
 * not be able to fail a run that otherwise succeeded.
 */
export function readEventLog(file: string, onOutput: (lines: RunOutputLine[]) => void): EventLog {
  if (!fs.existsSync(file)) {
    return emptyEventLog();
  }
  try {
    return parseEventLogText(fs.readFileSync(file, "utf8"), {
      source: path.basename(file),
      onWarning: (message) => onOutput([line("warning", message)]),
    });
  } catch (error) {
    onOutput([
      line(
        "warning",
        `could not read the event log at ${file}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      ),
    ]);
    return emptyEventLog();
  }
}

/**
 * Say each of the run's L4 records in Output and hand them to whoever publishes Problems (#390).
 *
 * The record's own severity, never promoted: a warning on a run that completed is a run whose
 * results are there to be read, and showing it as an error says the opposite (#371). The code
 * leads the line because the Output channel, unlike the Problems panel, has no field for it.
 *
 * Each record's `where.element` is lifted to the drawn block first, through the compile's map
 * (#399), so Output, the Problems entry and the canvas mark all name the same block.
 *
 * Returns the lifted records: a completed run carries them back to the webview (#404), and a
 * failed run's first error-severity record is the one it wrote about its failure.
 */
function reportDiagnostics(
  log: EventLog,
  deps: Pick<RunDependencies, "onOutput" | "onDiagnostics">,
  provenance: RunRequest["provenance"],
): Diagnostic[] {
  const records = liftRecordsToBlocks(log.diagnostics, provenance);
  for (const diagnostic of records) {
    deps.onOutput([
      line(diagnostic.severity, `${diagnostic.code}: ${describeDiagnostic(diagnostic)}`),
    ]);
  }
  deps.onDiagnostics?.(records);
  return records;
}

/**
 * Run one analysis and write its result document.
 *
 * Returns an outcome and never rejects, for the reason `solver-run.ts` gives
 * for its own four values: all of them are things the user needs told, and a
 * rejection here would only be caught and turned back into one of them. The
 * one thing this guarantees is that it answers.
 */
export async function runSimulation(
  request: RunRequest,
  deps: RunDependencies,
): Promise<RunResult> {
  const { runDirectory, onOutput } = deps;

  let solver: ResolvedSolver;
  try {
    solver = deps.resolve();
  } catch (error) {
    if (error instanceof SolverNotFound) {
      // Every line of it, into the panel. The message is a list of the five
      // places it looked and the `cargo` line that builds a binary, and it is
      // the whole value of the error: flattened to "not found" it tells the
      // user nothing they did not already know.
      onOutput(error.message.split("\n").map((text) => line("error", text, "editor")));
      return {
        ok: false,
        kind: "solver-not-found",
        summary: "Cannot find the general-simulator binary",
        detail: error.message,
      };
    }
    const detail = error instanceof Error ? error.message : String(error);
    onOutput([line("error", `could not resolve the solver: ${detail}`, "editor")]);
    return { ok: false, kind: "could-not-start", summary: "Could not resolve the solver", detail };
  }

  // Before the directory is created or anything is spawned: a sheet that cannot resolve its own
  // code block's path has no run to make, and saying so costs nothing.
  const workingDirectory = workingDirectoryFor({
    netlist: request.netlist,
    schematicFolder: deps.schematicFolder,
    runDirectory,
  });
  if (!workingDirectory.ok) {
    onOutput([
      line("error", workingDirectory.summary, "editor"),
      line("error", workingDirectory.detail, "editor"),
    ]);
    return {
      ok: false,
      kind: "could-not-start",
      summary: workingDirectory.summary,
      detail: workingDirectory.detail,
    };
  }

  // `resume` is a flag on the request and a path here: the webview asks to continue, the host
  // knows where the checkpoint is (#498). Refused before the directory is touched when there is
  // nothing to continue from -- a run that silently started from zero instead would look like a
  // resume that worked and would quietly throw away the hours the checkpoint stood for.
  let resumeFrom: string | undefined;
  if (request.resume) {
    const existing = path.join(runDirectory, CHECKPOINT_FILE);
    if (!fs.existsSync(existing)) {
      const summary = "There is no checkpoint to resume from";
      const detail =
        `Nothing at ${existing}. A run writes one only when its analysis declares ` +
        "`checkpoint_every`, so declare it and run once; that run's checkpoint is what a " +
        "resume continues from.";
      onOutput([line("error", summary, "editor"), line("error", detail, "editor")]);
      return { ok: false, kind: "could-not-start", summary, detail };
    }
    resumeFrom = existing;
  }

  const netlistPath = path.join(runDirectory, NETLIST_FILE);
  const samplesPath = path.join(runDirectory, SAMPLES_FILE);
  const eventsPath = path.join(runDirectory, EVENTS_FILE);
  const manifestPath = path.join(runDirectory, RESULT_FILE);
  const checkpointPath = path.join(runDirectory, CHECKPOINT_FILE);

  try {
    fs.mkdirSync(runDirectory, { recursive: true });
    // Written to a file rather than piped to stdin: the solver takes its deck
    // as a positional path, the file is what makes a failed run reproducible
    // by hand, and `--events-text` and `kind=measure`'s `.log` are named after
    // this file's stem, so they land in this directory too.
    fs.writeFileSync(
      netlistPath,
      request.netlist.endsWith("\n") ? request.netlist : `${request.netlist}\n`,
    );
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    onOutput([
      line("error", `could not write the run directory ${runDirectory}: ${detail}`, "editor"),
    ]);
    return {
      ok: false,
      kind: "could-not-start",
      summary: "Could not write this run's files",
      detail,
    };
  }

  // Before the solver, because a run against a library built from code the user has since
  // changed produces a complete, plausible, wrong answer -- the one failure on this path that
  // reports success (#235). Nothing here builds anything; see `code-block-staleness.ts` for why
  // the check and the build are deliberately separate changes.
  const freshness = checkCodeBlockFreshness(
    request.codeBlocks ?? [],
    {
      modifiedAt: (absolute) => {
        try {
          return fs.statSync(absolute).mtimeMs;
        } catch {
          return null;
        }
      },
      // Relative to the directory the solver itself runs in, which is the schematic's own
      // folder -- the same base every relative path in the netlist resolves against (#234).
      resolve: (relative) => path.resolve(workingDirectory.cwd, relative),
    },
    deps.staleCodeBlock ?? "refuse",
  );
  for (const finding of freshness.advisory) {
    onOutput([line("warning", finding.message, "editor")]);
  }
  if (freshness.blocking.length > 0) {
    for (const finding of freshness.blocking) {
      onOutput([line("error", finding.message, "editor")]);
    }
    const summary =
      freshness.blocking.length === 1
        ? "A code block's library is older than its source"
        : `${freshness.blocking.length} code blocks' libraries are older than their sources`;
    return {
      ok: false,
      kind: "could-not-start",
      summary,
      detail: freshness.blocking.map((finding) => finding.message).join("\n"),
    };
  }

  // What this machine cannot do for this sheet, before the run that needs it (#238). Only the
  // languages the sheet actually uses are checked, and the C compiler only when something needs
  // building -- every probe is a process spawn, and a sheet of resistors should pay nothing.
  //
  // A C block whose library is missing or stale is what "needs building" means, and that is the
  // verdict just computed: a sheet whose libraries are all newer than their sources needs no
  // compiler, and refusing it would be a regression on every machine without a toolchain.
  const needsBuilding = [...freshness.blocking, ...freshness.advisory].some(
    (finding) => finding.kind === "stale" || finding.kind === "no-artifact",
  );
  const probeIo = deps.probeIo ?? nodeProbeIo();
  // The sheet's own build, as the same `compile()` that produced the netlist resolved it
  // (#261). Empty for an imported deck and for every sheet written before decision 0009.
  const buildSteps = request.codeBuild?.steps ?? [];
  // Memoised, because the preflight and the build need the *same* answer: a library built by
  // one compiler and checked against another is a library whose provenance nothing records,
  // and probing twice could legitimately give two answers on a machine mid-install.
  let compilerReport: CompilerReport | undefined;
  const compilerOnce = (): CompilerReport => {
    if (compilerReport === undefined) {
      compilerReport = probeCompiler(probeIo, chooseCompiler({ setting: deps.compilerPath }));
    }
    return compilerReport;
  };
  // The engine's own answer, memoised for the same reason the compiler's is: the preflight and
  // the build must agree about which engine they are talking about, and `--capabilities` is a
  // process spawn, not a lookup.
  let engineCapabilities: EngineCapabilities | undefined;
  const engineOnce = (): EngineCapabilities => {
    if (engineCapabilities === undefined) {
      try {
        engineCapabilities = readEngineCapabilities(probeIo, solver.binary);
      } catch {
        // A probe that cannot even be spawned is not a reason to fail a run that was otherwise
        // ready to go: what it buys is an extra `-I` and a Python warning, and a sheet whose
        // blocks only compute needs neither. Reported as "too old to ask", which makes the
        // #304 advisory fire -- so a block that *does* need the header is told why it could
        // not be found, rather than left with the compiler's "No such file or directory".
        engineCapabilities = { tooOldToAsk: true };
      }
    }
    return engineCapabilities;
  };
  const shortfalls = preflight({
    languages: languagesNeeded(request.codeBlocks),
    // A sheet that carries a build plan is a sheet that says it is built from source, so it
    // needs a compiler even when every artifact happens to be current: the build record's
    // comparison is against *this* machine's compiler, and there is no honest answer to
    // "is this artifact the right one" without knowing what would have built it.
    cNeedsBuilding: needsBuilding || buildSteps.length > 0,
    // The user's choice, not just a probe: `omniSchematics.compilerPath` was contributed and
    // read by nothing, so the setting existed in the manifest and changed no run.
    compiler: compilerOnce,
    engine: engineOnce,
    octave: () => {
      // Spawned rather than looked for on `PATH`: a name on `PATH` that cannot execute is the
      // same failure as one that is not there, and the engine will spawn it too.
      const probe = probeIo.run("octave-cli", ["--version"], ".");
      return probe.started && probe.code === 0
        ? { started: true }
        : {
            started: false,
            ...(probe.stderr.trim() === ""
              ? {}
              : { detail: probe.stderr.trim().split("\n")[0] as string }),
          };
    },
  });
  for (const shortfall of shortfalls.filter((finding) => !finding.blocking)) {
    for (const text of shortfall.message.split("\n")) {
      onOutput([line("warning", text, "editor")]);
    }
  }
  const blockingShortfalls = shortfalls.filter((finding) => finding.blocking);
  if (blockingShortfalls.length > 0) {
    for (const shortfall of blockingShortfalls) {
      for (const text of shortfall.message.split("\n")) {
        onOutput([line("error", text)]);
      }
    }
    const languages = blockingShortfalls.map((finding) => finding.language).join(" and ");
    return {
      ok: false,
      kind: "could-not-start",
      summary: `This machine cannot run this sheet's ${languages} block${
        blockingShortfalls.length === 1 ? "" : "s"
      }`,
      detail: blockingShortfalls.map((finding) => finding.message).join("\n\n"),
    };
  }

  // The build, after the preflight that proved a compiler exists and before the solver that
  // loads what it produces (#261). Nothing here decides *what* to build: every source, include,
  // define and library came from the same `compile()` call as the netlist, which is the whole
  // claim of decision 0009 -- a `-D` and a netlist card carry the same number because one pass
  // produced both.
  if (buildSteps.length > 0) {
    const report = compilerOnce();
    if (report.usable === undefined) {
      // The preflight above refuses this case; reaching it means the two disagreed, and
      // starting a solver against libraries nobody built is the one outcome worse than saying
      // so.
      const detail = "no compiler is usable, so this sheet's code blocks cannot be built";
      onOutput([line("error", detail)]);
      return {
        ok: false,
        kind: "could-not-start",
        summary: "Cannot build this sheet's code blocks",
        detail,
      };
    }
    const outcome = runCodeBuild(
      buildSteps,
      deps.buildIo ?? nodeBuildIo(),
      {
        // The schematic's own folder: every path a step carries is relative to the sheet, and
        // it is also where the solver runs, so an artifact lands exactly where `lib=` resolves.
        cwd: workingDirectory.cwd,
        compiler: { program: report.usable, source: report.source },
        platform: process.platform,
        // Where the engine keeps `gsim_cscript.h` (#304). Without it a block that calls
        // `gsim_watch` or `gsim_event` cannot compile at all, because the header ships beside
        // the solver and a sheet is not allowed to name an absolute path.
        // An engine with the header embedded (`cargo install`) has no directory to name; the
        // header it prints is written into this run's directory instead (#499).
        ...(() => {
          const directory = cscriptIncludeDirectory(
            probeIo,
            solver.binary,
            engineOnce(),
            path.join(runDirectory, "cscript-include"),
            (file, text) => {
              fs.mkdirSync(path.dirname(file), { recursive: true });
              fs.writeFileSync(file, text);
            },
          );
          return directory === undefined ? {} : { engineInclude: directory };
        })(),
      },
      // Labelled `build`, not `solver`. The channel prints `[<source>]` before every line, and
      // the whole reason that field exists is that a compiler's complaint and a solver's are
      // different things to whoever has to fix them -- a `-Wunused-variable` attributed to the
      // solver sends a user to read the wrong program.
      (severity, text) => onOutput([line(severity, text, "build")]),
    );
    if (!outcome.ok) {
      const detail = outcome.steps
        .map((step) => ("detail" in step ? step.detail : `${step.step}: ok`))
        .join("\n");
      return {
        ok: false,
        kind: "could-not-start",
        summary: outcome.summary ?? "A code block did not build",
        detail,
      };
    }
  }

  const transient = {
    netlistPath,
    samplesPath,
    eventsPath,
    mode: request.mode,
    tEnd: request.tEnd,
    tStep: request.tStep,
    // The pair, or neither (#498). A sheet that asks for checkpoints gets the path too; a sheet
    // that does not is run exactly as it was before this existed, with no file written.
    ...(request.checkpointEvery === undefined
      ? {}
      : { checkpointPath, checkpointEvery: request.checkpointEvery }),
    ...(resumeFrom === undefined ? {} : { resumeFrom }),
    timeoutMs: deps.timeoutMs,
    progress:
      deps.onProgress !== undefined &&
      request.mode === "transient" &&
      (deps.takesProgress?.(solver.binary) ?? true),
  };
  // The exact command, verbatim, before it runs. A run that fails is far
  // easier to explain when the user can paste the line into a terminal, and it
  // is the reason `transientArgs` is a separate function at all.
  //
  // The directory is logged beside it, because the command is only reproducible *from* it: every
  // path in the arguments is absolute, but a relative `lib=`/`path=` inside the netlist is not,
  // and that is the whole subject of #234.
  onOutput([
    line("info", `found at ${solver.binary} (from ${solver.source})`),
    line("info", workingDirectory.note),
    line("info", [solver.binary, ...transientArgs(transient)].join(" ")),
  ]);

  const tail =
    transient.progress && deps.onProgress ? tailProgress(eventsPath, deps.onProgress) : undefined;
  const outcome: SolverOutcome = await runTransient({
    binary: solver.binary,
    request: transient,
    onLine: ({ stream, text }) => onOutput([forStream(stream, text)]),
    spawn: (binary, args) => {
      const child = deps.spawn(binary, args, workingDirectory.cwd);
      deps.onChild?.(child);
      return child;
    },
  }).finally(() => tail?.stop());

  const ruleExit =
    outcome.kind === "failed" && outcome.code !== null && RULE_EXIT_CODES.has(outcome.code);
  if (outcome.kind !== "completed" && !ruleExit) {
    const summary = describeOutcome(
      outcome,
      (request.codeBlocks ?? [])
        .filter((block) => block.language === "c")
        .map((block) => block.blockId),
    );
    onOutput([line("error", summary)]);
    // A process that exited on its own wrote its failure's record before it did (#390). Read it
    // here, before returning, or the one record that explains the failure is never seen: its
    // `code`, its element and its instant would stay in a file nobody opens.
    const failed = outcome.kind === "failed" && !outcome.signal;
    const record = failed
      ? reportDiagnostics(readEventLog(eventsPath, onOutput), deps, request.provenance).find(
          (diagnostic) => diagnostic.severity === "error",
        )
      : undefined;
    return {
      ok: false,
      // The three remaining outcomes are the three failure kinds by the same
      // names, so this is a widening rather than a translation.
      kind: outcome.kind,
      summary,
      // The record's text, which is the stderr sentence plus what stderr cannot carry.
      detail:
        record !== undefined
          ? describeDiagnostic(record)
          : outcome.kind === "failed" && outcome.signal
            ? `killed by ${outcome.signal}`
            : undefined,
    };
  }
  if (ruleExit && outcome.kind === "failed") {
    // Said, not swallowed: the run produced a result and a rule is why it
    // exited non-zero, and the user should see both facts.
    onOutput([
      line(
        "warning",
        `the solver exited with status ${outcome.code}, which is a rule firing — ` +
          "the result below is complete",
      ),
    ]);
  }

  let index: SamplesIndex;
  try {
    index = (deps.readIndex ?? readSamplesIndex)(samplesPath);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    onOutput([line("error", `the solver exited cleanly but its result cannot be read: ${detail}`)]);
    return {
      ok: false,
      kind: "no-result",
      summary: "The solver produced no readable result",
      detail,
    };
  }

  const log = readEventLog(eventsPath, onOutput);
  const events = log.events.map(summariseEvent);
  for (const event of events.slice(0, MAX_EVENTS_REPORTED)) {
    onOutput([
      line(
        event.severity === "error" || event.severity === "fatal"
          ? "error"
          : event.severity === "warning"
            ? "warning"
            : "info",
        describeEvent(event),
      ),
    ]);
  }
  const records = reportDiagnostics(log, deps, request.provenance);
  // Which file each code block's `lib=` loaded (#391): for a bare stem the engine chose among
  // candidates, and this is the only place that choice is written down for the user.
  for (const library of log.libraries) {
    onOutput([
      line(
        "info",
        `loaded ${library.declared} from ${library.resolved}${
          library.buildRecord === undefined ? " (no build record beside it)" : ""
        }`,
      ),
    ]);
  }
  if (log.unreadableLines > 0) {
    onOutput([line("warning", `${log.unreadableLines} event record(s) could not be read`)]);
  }

  // #492: the engine writes every `kind=measure` result to `<netlist stem>.log`. Read here, once,
  // so the numbers reach the Output channel, the result document and the waveform panel.
  const measurements = readRunMeasurements(netlistPath, onOutput, {
    units: new Map(
      index.signals
        .filter((signal) => signal.unit !== "")
        .map((signal) => [signal.name.toLowerCase(), signal.unit]),
    ),
    ...(request.signalLabels === undefined ? {} : { labels: request.signalLabels }),
  });

  const origins = indexProvenance(request.provenance);
  const manifest = buildManifest({
    runId: path.basename(runDirectory),
    analysis: request.analysis,
    source: request.source,
    samplesPath,
    manifestPath,
    // What the samples in this result actually are: a resumed run's first state was computed by
    // an earlier run, and the reader is told which file it came out of (#498).
    ...(resumeFrom === undefined ? {} : { resumedFrom: { checkpoint: resumeFrom } }),
    // `s` and `time` are not a guess: a transient run's sweep is simulated
    // seconds, which is the mode this process asked for. The signals' units
    // are whatever the container says, which is "" — a netlist carries none,
    // so the solver writes none, and inventing volts from a `V(` prefix would
    // be a guess about a name the engine chose.
    sweep: { name: index.sweep.name || "t", unit: index.sweep.unit || "s", domain: "time" },
    // Which drawn block each signal came from, by the same rules the viewer uses on a fresh run
    // (#360), so a result opened from the Explorer tomorrow resolves as this one does today.
    // Only the unambiguous case is written: the document has one `block`/`port` per signal.
    signals: index.signals.map((signal) => {
      const { block, port } = originFieldsOf(origins, signal.name);
      const label = request.signalLabels?.[signal.name.toLowerCase()];
      return {
        name: signal.name,
        ...(label ? { label } : {}),
        unit: signal.unit,
        ...(signal.quantity ? { quantity: signal.quantity } : {}),
        ...(block ? { block, ...(port ? { port } : {}) } : {}),
      };
    }),
    created: (deps.now ?? (() => new Date()))().toISOString(),
    ...(measurements.length === 0 ? {} : { measurements }),
  });

  try {
    fs.writeFileSync(manifestPath, serializeManifest(manifest));
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    onOutput([line("error", `could not write ${manifestPath}: ${detail}`)]);
    return {
      ok: false,
      kind: "no-result",
      summary: "The run finished but its result document could not be written",
      detail,
    };
  }

  const samplesBytes = fs.statSync(samplesPath).size;
  onOutput([
    line(
      "info",
      `wrote ${manifestPath} — ${index.signals.length} signal(s), ${index.rows} samples each, ` +
        `${samplesBytes} bytes of container`,
    ),
  ]);

  // #534: and beside the sheet, where a user looks for it. A folder that refuses the write (read
  // only, or a sheet opened from somewhere else) costs a warning, not the run: the result above
  // is complete.
  let besideResultPath: string | undefined;
  if (deps.besideSheet !== undefined) {
    const beside = writeBesideSheet(
      { sheetPath: deps.besideSheet, runSamplesPath: samplesPath, manifest },
      deps.besideIo,
    );
    if (beside.ok) {
      besideResultPath = beside.resultPath;
      onOutput([line("info", `wrote ${beside.resultPath} beside the sheet`, "editor")]);
    } else {
      onOutput([
        line(
          "warning",
          `could not write the result beside the sheet in ${path.dirname(deps.besideSheet)}: ` +
            `${beside.detail}; this run's result is in ${manifestPath}`,
          "editor",
        ),
      ]);
    }
  }

  return {
    ok: true,
    resultPath: manifestPath,
    ...(besideResultPath === undefined ? {} : { besideResultPath }),
    samplesPath,
    samplesBytes,
    rows: index.rows,
    signals: index.signals.map((signal) => signal.name),
    worstSeverity: worstSeverity(log),
    events: events.slice(0, MAX_EVENTS_REPORTED),
    eventsTotal: events.length,
    // Handed straight back, unread (#70). The map belongs to the compile, which happened in the
    // schematic webview; the webview that draws the result is a different one with its own
    // store, and `gsim/runResult` is the only message that reaches it — and that the host
    // replays to a panel opened afterwards. So carrying it is the host's whole part in this.
    ...(request.provenance === undefined ? {} : { provenance: request.provenance }),
    ...(request.signalLabels === undefined ? {} : { signalLabels: request.signalLabels }),
    // So the webview's own Problems tab lists what VS Code's does (#404); it reads no event
    // stream of its own.
    ...(records.length === 0 ? {} : { diagnostics: records }),
    ...(measurements.length === 0 ? {} : { measurements }),
  };
}

/**
 * The run's `.log`, read against the deck it ran (#492). No `.log` is the common case — a sheet
 * with no measurements — and is not reported; an unreadable one is.
 */
function readRunMeasurements(
  netlistPath: string,
  onOutput: (lines: RunOutputLine[]) => void,
  context: SignalContext,
): RunMeasurementResult[] {
  const logPath = path.join(
    path.dirname(netlistPath),
    `${path.basename(netlistPath, path.extname(netlistPath))}.log`,
  );
  if (!fs.existsSync(logPath)) return [];
  let measurements: RunMeasurementResult[];
  try {
    measurements = readMeasurements(
      fs.readFileSync(netlistPath, "utf8"),
      fs.readFileSync(logPath, "utf8"),
      context,
    );
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    onOutput([line("warning", `could not read the measurement results in ${logPath}: ${detail}`)]);
    return [];
  }
  for (const m of measurements) {
    onOutput([
      line(
        "info",
        `measure ${m.name} = ${m.value}${m.unit ? ` ${m.unit}` : ""} (${m.window || "no card"})`,
      ),
    ]);
  }
  return measurements;
}
