/**
 * Running `general-simulator` and reporting what it said.
 *
 * This replaced `simulator/solvers/` -- 794 lines of Python whose whole job was
 * to find a binary, start it, read what it printed, and time it out. The
 * extension already does exactly that for a child process elsewhere, one level
 * up, so doing it here costs a module rather than an interpreter. That package
 * is deleted (#162).
 *
 * ## stdout and stderr stay apart
 *
 * The sidecar merged them, so a solver diagnostic arrived interleaved with
 * whatever else was on the wire and the Output panel could not label it. They
 * are separate channels here, which is what #139 asked for and is free once
 * the spawn is local.
 *
 * ## Why `--format samples`
 *
 * The solver writes the result container directly, so nothing in this process
 * ever holds a sample. A ten-gigabyte run is a path handed to the viewer, not
 * a payload crossing an IPC boundary. It is also why there is no CSV parser
 * here: the old path went solver -> CSV -> Python -> HDF5, and two of those
 * three steps existed only to move numbers between formats.
 */

import type { ChildProcess } from "node:child_process";

/** A line the solver printed, and which stream it came from. */
export interface SolverLine {
  stream: "stdout" | "stderr";
  text: string;
}

export interface TransientRequest {
  /** The netlist, already compiled. This module does not compile anything. */
  netlistPath: string;
  /** Where the solver should write its `.gsim_samples` container. */
  samplesPath: string;
  /**
   * Where the solver should write its rule-event stream, read back by
   * `event-log.ts`.
   *
   * Asked for explicitly because without `--events` the engine writes the file
   * into a temporary directory that is deleted with the run, so every finding
   * of every run was discarded (#68). A run with no rules declared writes no
   * file at all, which is an empty log rather than an error.
   */
  eventsPath?: string;
  /**
   * Which analysis to ask the engine for.
   *
   * `transient` runs the timestep loop and needs a window; `dc` solves a single
   * operating point and takes neither `--tfinal` nor `--dt`. Passing them to
   * `dc` is not harmless noise -- it is a command line that says one thing and
   * means another, and the first person to read a failed run's log would have
   * to know to ignore them.
   */
  mode: "transient" | "dc";
  /** The transient window, in seconds. Required by `transient`, unused by `dc`. */
  tEnd?: number;
  /** The fixed step, in seconds. Required by `transient`, unused by `dc`. */
  tStep?: number;
  /**
   * Where to write the run's checkpoint, and how often in seconds of simulated time (#498).
   *
   * Both or neither: the engine refuses `--checkpoint-every` without `--checkpoint-out`, so a
   * path with no interval would write one checkpoint at the end and an interval with no path is
   * a usage error. `transientArgs` sends them together or not at all.
   */
  checkpointPath?: string;
  /** @see {@link TransientRequest.checkpointPath} */
  checkpointEvery?: number;
  /**
   * A checkpoint to continue from (#498). The run goes on from the state in it, bit-identically,
   * to this request's own `tEnd`.
   */
  resumeFrom?: string;
  /** Abandon the run after this long. `undefined` waits indefinitely. */
  timeoutMs?: number;
  /**
   * Ask for `--progress` records in the event stream (#525), so the host can say how far the run
   * has got. Only under `transient` with a stream: the engine refuses it otherwise.
   */
  progress?: boolean;
}

export type SolverOutcome =
  | { kind: "completed"; samplesPath: string }
  | { kind: "failed"; code: number | null; signal: NodeJS.Signals | null }
  | { kind: "timed-out"; afterMs: number }
  | { kind: "could-not-start"; reason: string };

/**
 * The command line for a transient run.
 *
 * Separate from running it so the arguments can be asserted without a binary
 * and shown to the user verbatim -- a run that fails is much easier to
 * explain when the exact command is in the Output panel.
 */
export function transientArgs(request: TransientRequest): string[] {
  const args = [request.netlistPath, "--mode", request.mode];
  if (request.mode === "transient") {
    // Only under `transient`: `--mode dc` rejects neither, it simply solves one
    // point, so a window here would be a line that reads like it did something.
    args.push("--tfinal", String(request.tEnd), "--dt", String(request.tStep));
  }
  if (request.mode === "transient") {
    // Checkpoints, under `transient` only, for the same reason `--tfinal` is: the engine refuses
    // all three checkpoint flags under `--mode dc`, because a checkpoint is the state of a
    // stepping run and `dc` solves one point. It refuses them with a usage error rather than
    // ignoring them, so sending one here would turn a run into a failure to start.
    //
    // The pair goes out together: `--checkpoint-every` without `--checkpoint-out` is a usage
    // error too, and a path with no interval writes a checkpoint only at the end, which is not
    // what a run asking to be resumable wants.
    if (request.checkpointPath !== undefined && request.checkpointEvery !== undefined) {
      args.push("--checkpoint-out", request.checkpointPath);
      args.push("--checkpoint-every", String(request.checkpointEvery));
    }
    // Last of the transient flags, and never with `dc`: resuming continues a stepping run.
    if (request.resumeFrom !== undefined) {
      args.push("--resume", request.resumeFrom);
    }
  }
  args.push("--format", "samples", "--out", request.samplesPath);
  if (request.eventsPath !== undefined) {
    args.push("--events", request.eventsPath);
    if (request.progress && request.mode === "transient") {
      args.push("--progress");
    }
  }
  return args;
}

export interface RunOptions {
  binary: string;
  request: TransientRequest;
  onLine: (line: SolverLine) => void;
  /** Injected so the whole module is testable without a solver. */
  spawn: (binary: string, args: string[]) => ChildProcess;
}

/**
 * Runs the solver to completion, a timeout, or a failure to start.
 *
 * Never rejects: every way a run can end is a value, because all four are
 * things the user needs told rather than exceptions to propagate. A rejected
 * promise here would just be caught and turned back into one of these.
 */
export function runTransient(options: RunOptions): Promise<SolverOutcome> {
  const { binary, request, onLine, spawn } = options;
  const args = transientArgs(request);

  return new Promise<SolverOutcome>((resolve) => {
    let child: ChildProcess;
    try {
      child = spawn(binary, args);
    } catch (error) {
      resolve({
        kind: "could-not-start",
        reason: error instanceof Error ? error.message : String(error),
      });
      return;
    }

    let settled = false;
    const settle = (outcome: SolverOutcome) => {
      if (settled) {
        return;
      }
      settled = true;
      if (timer !== undefined) {
        clearTimeout(timer);
      }
      resolve(outcome);
    };

    let timer: ReturnType<typeof setTimeout> | undefined;
    if (request.timeoutMs !== undefined) {
      timer = setTimeout(() => {
        // SIGTERM rather than SIGKILL: the solver writes its container's
        // footer last, so a run killed politely still leaves a file whose
        // trailing magic is missing, which the reader reports as truncated
        // rather than as rubbish.
        child.kill("SIGTERM");
        settle({ kind: "timed-out", afterMs: request.timeoutMs as number });
      }, request.timeoutMs);
    }

    const pump = (stream: "stdout" | "stderr") => {
      const source = stream === "stdout" ? child.stdout : child.stderr;
      if (!source) {
        return;
      }
      let pending = "";
      source.setEncoding("utf8");
      source.on("data", (chunk: string) => {
        pending += chunk;
        // Split on newlines and keep the remainder: a chunk boundary falls
        // wherever the pipe buffer happened to fill, which is never where a
        // line ends, and a half-line in the Output panel reads as corruption.
        const lines = pending.split("\n");
        pending = lines.pop() ?? "";
        for (const text of lines) {
          onLine({ stream, text });
        }
      });
      source.on("end", () => {
        if (pending.length > 0) {
          onLine({ stream, text: pending });
          pending = "";
        }
      });
    };
    pump("stdout");
    pump("stderr");

    child.on("error", (error) => {
      settle({ kind: "could-not-start", reason: error.message });
    });

    child.on("close", (code, signal) => {
      if (code === 0) {
        settle({ kind: "completed", samplesPath: request.samplesPath });
      } else {
        settle({ kind: "failed", code, signal });
      }
    });
  });
}

/**
 * The signals a crash in native code dies of: a bad pointer, a misaligned access, an integer
 * divided by zero. Any of them, in a run that loaded a C block, most likely came from that block.
 */
const NATIVE_CRASH_SIGNALS: ReadonlySet<string> = new Set(["SIGSEGV", "SIGBUS", "SIGFPE"]);

/**
 * What to show a user for an outcome, without the Output panel's detail.
 *
 * `cBlocks` are the ids of the C blocks the run loaded. A process killed by a signal writes
 * nothing about it, so "See the Output panel" sent the user to a channel holding only the build
 * lines (#495). A crash signal in a run with C blocks now says native code crashed, names the
 * blocks, and says how to rebuild them to find where; any other signal says only what it was.
 */
export function describeOutcome(outcome: SolverOutcome, cBlocks: readonly string[] = []): string {
  switch (outcome.kind) {
    case "completed":
      return "Simulation finished.";
    case "failed":
      if (!outcome.signal) {
        return `The solver exited with status ${outcome.code}. See the Output panel.`;
      }
      if (NATIVE_CRASH_SIGNALS.has(outcome.signal) && cBlocks.length > 0) {
        const named = cBlocks.map((id) => `'${id}'`).join(", ");
        const which =
          cBlocks.length === 1 ? `the C block ${named}` : `one of the C blocks ${named}`;
        return (
          `The solver crashed with ${outcome.signal} in native code, most likely in ${which} it ` +
          "had loaded. Rebuild with -g -fsanitize=address (the block's build flags) and run " +
          "again to see the line."
        );
      }
      return `The solver was killed by ${outcome.signal}. It prints nothing when that happens.`;
    case "timed-out":
      return `The solver was still running after ${outcome.afterMs} ms and was stopped.`;
    case "could-not-start":
      return `The solver could not be started: ${outcome.reason}`;
  }
}
