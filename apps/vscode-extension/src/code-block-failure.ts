/**
 * Reading a code block's failure out of what the solver printed (#237).
 *
 * ## Why anything has to be parsed at all
 *
 * The engine is a separate process and its errors arrive as text on stderr. Three of the five
 * engine issues behind #239 were about making that text *say* where a failure happened
 * (`general-simulator#121`, `#122`, `#123`); this is the other half — turning what it now says
 * into `(file, line, column, message)` so a `Diagnostic` can be put on the line and clicked.
 *
 * Pure, and importing no `vscode`, so every grammar below is asserted against real engine and
 * real compiler output without an editor. `code-diagnostics.ts` is the thin half that owns the
 * `DiagnosticCollection`.
 *
 * ## The five shapes, and which of them carry a location
 *
 * | source | example | location |
 * | --- | --- | --- |
 * | Python traceback | `  File "./ctrl.py", line 10, in output` | **file, line, frame** |
 * | Python `SyntaxError` | `  File "./ctrl.py", line 1` | **file, line** |
 * | Octave | `Octave raised in /…/dbl.m: … near line 3, column 13` | **file, line, column** |
 * | `cc`/`clang` | `ctrl.c:7:14: error: use of undeclared identifier 'k'` | **file, line, column** |
 * | MSVC | `ctrl.c(7,14): error C2065: 'k': undeclared identifier` | **file, line, column** |
 * | C at run time | nothing | **none, by construction** |
 *
 * A C block's *runtime* failure has no location and will not get one: `cscript_output` returns
 * `void`, so there is no channel for a block to report a failure through, let alone a position
 * (`cscript-ffi`'s module doc says so, and `general-simulator`'s `DaeError::code_location`
 * returns `None` for every C-block failure deliberately). A C block's *build* failure does have
 * one, and it is the compiler's — which is the fourth and fifth rows above.
 *
 * ## Why the innermost Python frame
 *
 * A traceback's frames run outermost first, and the last one is where the exception was raised.
 * The engine execs the block's source with the user's real path as the code object's filename,
 * so every frame names a file the user can open — but only the last one is the line they need.
 *
 * ## What a failure with no location is for
 *
 * The commonest class of code-block failure has no file and line at all: a missing library, a
 * missing `output` function, an arity disagreement. Those are facts about **the document**, so
 * they are returned with no location and the caller attaches them to the `.gsim_sch` rather
 * than dropping them. A diagnostic on the sheet is clickable too, and "never nothing" is the
 * rule #237 asks for.
 */

/** Where a failure happened, when that is knowable. */
export interface FailureLocation {
  /** As the engine or compiler printed it: relative to the directory the run was spawned in. */
  file: string;
  /** 1-based, as every tool here reports it. */
  line: number;
  /** 1-based, when the tool gives one. */
  column?: number;
}

export interface CodeBlockFailure {
  /**
   * The engine's or compiler's own sentence — one line, for the Problems panel entry.
   *
   * A trailing `Traceback (most recent call last):` is trimmed off, because it is a heading for
   * the lines in `detail` and reads as a truncated message when shown alone.
   */
  message: string;
  /**
   * The lines that followed it — a Python traceback, a compiler's source echo and caret.
   *
   * Kept apart from `message` rather than folded into it because the two have different
   * readers: a Problems entry wants one line, and whoever opens it wants the frames. The
   * caller shows both.
   */
  detail?: string;
  /** Absent when the failure has no position — see the module doc. */
  location?: FailureLocation;
  /**
   * Which stream of diagnosis this came from. The caller shows both, and a reader needs to know
   * whether to fix a compile or a run.
   */
  origin: "solver" | "compiler";
  /** The block's netlist name, when the engine named one. */
  block?: string;
  /**
   * The severity a run's L4 record stated, once the record is joined to this failure (#390).
   * Absent for a failure read out of a transcript alone.
   */
  severity?: "error" | "warning";
}

/**
 * `File "./ctrl.py", line 10, in output` — and `, in output` is optional.
 *
 * **Not anchored at the start of the line**, deliberately. A runtime traceback puts its frames
 * on their own lines, but a `SyntaxError` arrives inside the engine's own sentence:
 *
 * ```text
 * error: PyBlock(Load): failed to load Python block ./ctrl_syn.py:   File "./ctrl_syn.py", line 1
 * ```
 *
 * so an anchored pattern would find the runtime case and miss the load case — which is exactly
 * the half that already worked before `general-simulator#122`, and so exactly the half a test
 * written from one example would have covered.
 */
const PYTHON_FRAME = /File "(?<file>[^"]+)", line (?<line>\d+)(?:, in (?<frame>\S+))?/;

/**
 * `Octave raised in /…/dbl.m: … near line 3, column 13`
 *
 * Lazy up to the first `": "`, which is right on both platforms: a Windows path's colon
 * (`C:\proj\x.m`) is never followed by a space, so it cannot end the match early.
 */
const OCTAVE_FILE = /Octave raised in (?<file>.+?): /;
const OCTAVE_POSITION = /near line (?<line>\d+)(?:, column (?<column>\d+))?/;

/**
 * `… syntax error near line 3, column 10 in file /…/dbl2.m`
 *
 * The other word order, and the one that matters most (#311). Octave writes `raised in <path>:`
 * when a *running* function fails and `in file <path>` when the file does not **parse** — and a
 * file that does not parse makes `octave-cli` exit, so the failure arrives as
 * `Octave(ProcessExited)` with Octave's own stderr quoted inside it. `OCTAVE_FILE` matches
 * neither the order nor the phrase, so the commonest mistake anyone makes while writing Octave
 * handed over a complete position and had all of it dropped.
 *
 * Anchored to the end, because the path is the last thing Octave writes on that line. Applied
 * only to an `Octave(...)` variant, so that `in file` occurring in some other engine error's
 * prose can never be read as a path.
 */
const OCTAVE_FILE_SUFFIX = /\bin file (?<file>.+)$/;

/** `ctrl.c:7:14: error: …` and `ctrl.c:7: error: …` — gcc and clang. */
const GCC_DIAGNOSTIC =
  /^(?<file>[^\s:][^:]*):(?<line>\d+)(?::(?<column>\d+))?:\s*(?:fatal\s+)?(?<severity>error|warning|note):\s*(?<message>.*)$/;

/** `ctrl.c(7,14): error C2065: …` and `ctrl.c(7): error C2065: …` — MSVC. */
const MSVC_DIAGNOSTIC =
  /^(?<file>[^\s(][^(]*)\((?<line>\d+)(?:,(?<column>\d+))?\)\s*:\s*(?<severity>error|warning)\s+\w+\s*:\s*(?<message>.*)$/;

/** `error: CScriptArityMismatch: block `G1` …` — the engine's variant-name prefix. */
const ENGINE_ERROR = /^error:\s*(?<variant>[A-Za-z0-9_]+(?:\([A-Za-z0-9_]+\))?):\s*(?<rest>.*)$/;

/**
 * `Traceback (most recent call last):`, at the end of the engine's own sentence.
 *
 * It is a heading for the lines that follow, so a one-line Problems entry ending in it reads as
 * a message that was cut off. Trimmed from `message`; the lines themselves are in `detail`.
 */
const TRAILING_TRACEBACK_HEADING = /:?\s*Traceback \(most recent call last\):\s*$/;

/** A block name the engine quoted with backticks: ``block `G1` …``. */
const QUOTED_BLOCK = /block `(?<block>[^`]+)`/;

/**
 * A fatal signal raised inside a C-script library, which the engine names before it dies (#582).
 *
 * It does not match `ENGINE_ERROR`, and cannot be made to: that grammar wants
 * `error: <variant>: <sentence>`, and this line is a sentence straight after `error:` with no
 * variant word to put in front of it. There is no variant to give it, either -- the line is not
 * raised by a stage of the solve, it is written by a signal handler on its way out of the
 * process.
 *
 * Deliberately anchored on both halves of what the engine writes, the block and the signal:
 * `crashed with` alone would also match a sentence about a crash the engine only heard about,
 * and the block name alone matches every ordinary code-block error. The engine's own CLI tests
 * (`cscript_crash_cli.rs`) pin the wording this reads, by raising real faults.
 */
const CSCRIPT_CRASH =
  /^error:\s+the C-script block `(?<block>[^`]+)`.*\bcrashed with (?<signal>SIG[A-Z]+)\b/;

/**
 * The engine's sentence as a failure's `message`: without the `error: ` the CLI prints before it,
 * and without a trailing traceback heading, which belongs to the lines after it.
 *
 * Also the key that joins a run's L4 record to its stderr line (#390, `solve-records.ts`): the
 * record's `message` is the same sentence with no prefix, so reading both through this one
 * function is what makes the two compare equal.
 */
export function solverSentence(line: string): string {
  return line.replace(/^error:\s*/, "").replace(TRAILING_TRACEBACK_HEADING, "");
}

/**
 * Every code-block failure in a run's output.
 *
 * `lines` is what the solver printed, in order, stdout and stderr alike — the caller has them
 * separated and the distinction does not matter here: a traceback spans several lines and only
 * their order is load-bearing.
 *
 * One failure per `error:` line, with its location taken from whatever accompanies it. A
 * traceback's frames belong to the `error:` line they follow, which is why this is a scan with
 * state rather than a `filter`/`map`.
 */
export function readSolverFailures(lines: readonly string[]): CodeBlockFailure[] {
  const failures: CodeBlockFailure[] = [];
  let current: CodeBlockFailure | undefined;

  for (const raw of lines) {
    // Before the engine grammar, because this line begins `error: ` too and that grammar would
    // have to be loosened to reach it -- loosening it would let every `error:` line through.
    const crash = CSCRIPT_CRASH.exec(raw);
    if (crash?.groups?.block !== undefined) {
      // No location, and there will never be one: `cscript_output` returns `void`, so a C block
      // has no channel to report a position through, and a signal handler has less. The block is
      // the whole answer -- which is the question #256 says a user asks first.
      current = {
        message: solverSentence(raw),
        origin: "solver",
        block: crash.groups.block,
      };
      failures.push(current);
      continue;
    }

    const engine = ENGINE_ERROR.exec(raw);
    if (engine?.groups) {
      const message = solverSentence(raw);
      current = {
        message,
        origin: "solver",
        ...(QUOTED_BLOCK.exec(message)?.groups?.block === undefined
          ? {}
          : { block: QUOTED_BLOCK.exec(message)?.groups?.block as string }),
      };
      // Octave puts everything on the one line: the file after `raised in`, the position in
      // the sentence Octave itself wrote.
      const isOctave = (engine.groups.variant ?? "").startsWith("Octave");
      const octaveFile =
        OCTAVE_FILE.exec(message)?.groups?.file ??
        (isOctave ? OCTAVE_FILE_SUFFIX.exec(message)?.groups?.file?.trim() : undefined);
      const octavePosition = OCTAVE_POSITION.exec(message)?.groups;
      if (octaveFile !== undefined && octavePosition?.line !== undefined) {
        current.location = {
          file: octaveFile,
          line: Number(octavePosition.line),
          ...(octavePosition.column === undefined ? {} : { column: Number(octavePosition.column) }),
        };
      }
      // A Python `SyntaxError` is inside this same line; a runtime traceback is on the lines
      // after it, and the loop below fills that in.
      const inlineFrame = PYTHON_FRAME.exec(message)?.groups;
      if (inlineFrame?.file !== undefined && inlineFrame.line !== undefined) {
        current.location = { file: inlineFrame.file, line: Number(inlineFrame.line) };
      }
      failures.push(current);
      continue;
    }

    if (current === undefined) {
      continue;
    }

    const frame = PYTHON_FRAME.exec(raw);
    if (frame?.groups?.file !== undefined && frame.groups.line !== undefined) {
      // Overwrites deliberately: a traceback's frames run outermost first, and the last one is
      // where the exception was raised. That is the line the user needs.
      current.location = { file: frame.groups.file, line: Number(frame.groups.line) };
    }
    // Everything after the `error:` line belongs to it. A Problems entry showing only
    // `… raised in `output`: Traceback (most recent call last):` names no exception at all, and
    // the exception is the whole point: it is on the *last* line of the traceback.
    if (raw.trim() !== "") {
      current.detail = current.detail === undefined ? raw : `${current.detail}\n${raw}`;
    }
  }

  return failures;
}

/**
 * Every diagnostic in a compiler's output.
 *
 * Both grammars are tried on every line, because a build can be driven by a user's own command
 * and nothing says which compiler ran it. The two cannot both match the same line: gcc's form
 * puts the position after a colon and MSVC's inside parentheses.
 *
 * `note:` lines are dropped. They are continuations of the diagnostic above — "in expansion of
 * macro", "candidate function not viable" — and one Problems entry per note turns a single
 * mistake into five, which is how a Problems panel stops being read.
 */
export function readCompilerDiagnostics(lines: readonly string[]): CodeBlockFailure[] {
  const found: CodeBlockFailure[] = [];
  for (const raw of lines) {
    const line = raw.trimEnd();
    if (UNPLACED_BUILD_FAILURE.test(line)) {
      // #500: no file and line, so it lands on the `.gsim_sch`; the block, when the step has
      // one, is marked on the canvas.
      const block = QUOTED_BLOCK.exec(line)?.groups?.block;
      found.push({ message: line, origin: "compiler", ...(block === undefined ? {} : { block }) });
      continue;
    }
    const match = GCC_DIAGNOSTIC.exec(line) ?? MSVC_DIAGNOSTIC.exec(line);
    if (!match?.groups) {
      continue;
    }
    const { file, severity, message } = match.groups;
    if (severity === "note") {
      continue;
    }
    found.push({
      message: `${severity}: ${message ?? ""}`.trim(),
      origin: "compiler",
      location: {
        file: file as string,
        line: Number(match.groups.line),
        ...(match.groups.column === undefined ? {} : { column: Number(match.groups.column) }),
      },
    });
  }
  return found;
}

/**
 * The part of a build step that a no-location compiler error can be blamed on (#500).
 *
 * Structural, so that this module still imports nothing from `code-build.ts`.
 */
export interface BuildPlanStep {
  id: string;
  blocks: readonly string[];
  flags: readonly string[];
  includes: readonly string[];
  libs: readonly string[];
}

/** `build step `ctl` for block `CTRL` failed: …`, the line `unplacedBuildFailureLine` writes. */
const UNPLACED_BUILD_FAILURE = /^build step `[^`]+`(?: for block `[^`]+`)? failed: /;

/** The line a compiler's complaint is most likely on, when it names no file and line. */
const FIRST_ERROR =
  /\berror\b|cannot find|undefined reference|unresolved external|not found|no such file|fatal/i;

/** Words a compiler quotes or a flag-shaped token: `'-Wbogus-flag'`, `-lfoo`. */
const QUOTED_OR_FLAG = /['‘"`]([^'’"`]+)['’"`]|(?:^|\s)(-[^\s'’"`:]+)/g;

const LIBRARY_ERROR =
  /cannot find -l|library not found|undefined reference|unresolved external|LNK1181|LNK2019/i;
const FLAG_ERROR =
  /unrecognized (command[- ]line )?option|unknown (command[- ]line )?(argument|option)|invalid (argument|option)|D8021|D9002/i;
const INCLUDE_ERROR = /missing include|include (directory|path)/i;

/**
 * Which field of the build plan a no-location compiler error most likely came from: a token the
 * error quotes that is one of the step's flags, include directories or libraries, else what the
 * error's wording says. `undefined` when neither tells.
 */
export function likelyBuildField(
  step: Pick<BuildPlanStep, "flags" | "includes" | "libs">,
  error: string,
): "flags" | "include directories" | "libraries" | undefined {
  for (const match of error.matchAll(QUOTED_OR_FLAG)) {
    const token = (match[1] ?? match[2] ?? "").trim();
    if (token === "") continue;
    if (step.flags.includes(token)) return "flags";
    if (step.libs.some((lib) => token === lib || token === `-l${lib}` || token === `${lib}.lib`)) {
      return "libraries";
    }
    if (
      step.includes.some((dir) => token === dir || token === `-I${dir}` || token === `/I${dir}`)
    ) {
      return "include directories";
    }
  }
  // `cc1: error: vendor/inc: No such file or directory`: a directory named bare, before a colon.
  if (step.includes.some((dir) => error.includes(`${dir}:`))) return "include directories";
  if (LIBRARY_ERROR.test(error)) return "libraries";
  if (FLAG_ERROR.test(error)) return "flags";
  if (INCLUDE_ERROR.test(error)) return "include directories";
  return undefined;
}

/**
 * The one line that puts a failed build step on the Problems panel when the compiler's output
 * has no `file:line` error to put there (#500): a flag it rejects, a library the linker cannot
 * find. `null` when the output already has such an error, which `readCompilerDiagnostics`
 * publishes on its own line.
 *
 * Written into the run's output by `code-build.ts` and read back by `readCompilerDiagnostics`,
 * both through this module, so the sentence and its grammar cannot drift apart.
 */
export function unplacedBuildFailureLine(step: BuildPlanStep, output: string): string | null {
  const lines = output.split("\n").map((line) => line.trimEnd());
  const placed = readCompilerDiagnostics(lines).some((failure) =>
    failure.message.startsWith("error"),
  );
  if (placed) return null;
  const said = lines.filter((line) => line.trim() !== "");
  const error = said.find((line) => FIRST_ERROR.test(line)) ?? said[0];
  const field = error === undefined ? undefined : likelyBuildField(step, error);
  const block = step.blocks.length === 1 ? ` for block \`${step.blocks[0]}\`` : "";
  return [
    `build step \`${step.id}\`${block} failed: `,
    error === undefined ? "the compiler printed nothing" : error.trim(),
    field === undefined ? "" : ` (most likely from the build plan's ${field})`,
  ].join("");
}
