/**
 * Which blocks on the sheet a run found fault with (#256).
 *
 * The Problems panel answers "where is the error" and "take me to it". It cannot answer **which
 * block on the canvas**, which is the question a user asks first: a sheet with four `cscript`
 * blocks and one stale library gives an entry naming a `.c` file, and the user is left to work
 * out which drawn block points at it.
 *
 * Pure, and separate from `code-problems.ts`, for the reason that module is separate from
 * `code-diagnostics.ts`: this is the decision, and it should be testable without `vscode`.
 *
 * It is driven by the **same failures** the Problems panel is given, never by a second scan of
 * the transcript. #256 asks for that explicitly, and the reason is drift: two readers of the
 * same output eventually disagree, and then a block is marked with no entry to explain it, or
 * an entry names a file no block admits to.
 */
import type { CodeBlockFailure } from "./code-block-failure";

/** A block the run found fault with, and how loudly. */
export interface BlockFault {
  id: string;
  severity: "error" | "warning";
  /**
   * The compile's identity path, outermost first, for a fault inside a subcircuit instance
   * (#401). `id` is then its first entry, the instance drawn on the top sheet.
   */
  path?: string[];
}

/** The parts of `RunRequest.codeBlocks` this needs — structural, so the protocol is not imported. */
export interface CodeBlockRef {
  blockId: string;
  artifact?: string;
  sourceCandidates: readonly string[];
}

/**
 * `warning` only when the diagnostic said so, which is `code-diagnostics.ts`'s own rule.
 *
 * Deliberately the same expression rather than a shared helper: it reads the message's own
 * prefix, which is where `readCompilerDiagnostics` put the severity, and a second rule here
 * could mark a block red for an entry the panel shows as a warning.
 */
function severityOf(failure: CodeBlockFailure): "error" | "warning" {
  // A record's own severity when it stated one (#390), the prose test otherwise -- the same rule
  // `publishFailures` applies, so a block's mark and its Problems entry cannot disagree.
  return failure.severity ?? (failure.message.startsWith("warning") ? "warning" : "error");
}

/** The last path segment, for comparing a compiler's spelling of a file with the document's. */
function baseName(file: string): string {
  const cut = Math.max(file.lastIndexOf("/"), file.lastIndexOf("\\"));
  return cut === -1 ? file : file.slice(cut + 1);
}

/**
 * Whether this code block is the one a failure's file belongs to.
 *
 * Compared on the **base name**, because the two spellings come from different places and
 * disagree on purpose: the compiler prints the path it was handed (`./ctrl.c`, or an absolute
 * one from an MSVC diagnostic) while the document holds this editor's candidates
 * (`ctrl.c`, `src/ctrl.c`). A base name is what they share.
 *
 * The cost of that looseness is a sheet with two blocks whose sources are both named `gain.c`
 * in different directories: both get marked. That is a fair answer — the entry names one file
 * and the user can see which — and much better than the alternative, which is marking neither.
 */
function refersTo(block: CodeBlockRef, file: string): boolean {
  const wanted = baseName(file);
  if (wanted === "") {
    return false;
  }
  if (block.artifact !== undefined && baseName(block.artifact) === wanted) {
    return true;
  }
  return block.sourceCandidates.some((candidate) => baseName(candidate) === wanted);
}

/**
 * Whether a failure's own sentence names a file this block owns.
 *
 * The third route, and #256's headline scenario needs it: "four `cscript` blocks and one stale
 * library" produces
 *
 * ```
 * error: CScript(Load): failed to load C-script library ./gain.so: dlopen failed: ...
 * ```
 *
 * which has **no location** — rightly, since a `.so` has no line to point at — so the two
 * routes above mark nothing and the scenario the issue was written about stays unmarked.
 *
 * Asked the safe way round: not "what path is in this message" (which would have to guess at
 * what counts as a path) but "does this message mention a file this block already told us it
 * owns". A block can only be marked for a name the document gave, so nothing can be invented.
 */
function mentionedIn(block: CodeBlockRef, message: string): boolean {
  const names = [
    ...(block.artifact === undefined ? [] : [baseName(block.artifact)]),
    ...block.sourceCandidates.map(baseName),
  ];
  return names.some((name) => name !== "" && message.includes(name));
}

/**
 * The faults a run's failures imply, in the order the blocks are listed, one entry per block.
 *
 * Two routes in, and no third:
 *
 * 1. **The engine named the block.** `CScriptArityMismatch`, `PythonSupportNotCompiledIn`,
 *    `CScriptRequiresCloneForAdaptiveStep` and `OctaveFunctionResolvesToAnotherFile` print it in
 *    backticks and the parser already extracts it. Taken as given — nothing here knows better
 *    than the engine which block it refused.
 * 2. **The failure carries a file.** Mapped back through the code blocks the run was given,
 *    which is the list that says what each block's artifact and sources are.
 * 3. **The failure's sentence names a file a block owns.** For a failure with no location at
 *    all — a library that would not load has no line to point at — which is the scenario #256
 *    was written about.
 *
 * A failure with none of the three marks nothing. It still reaches the Problems panel, which is the point
 * of having both: a mark that cannot be placed is silently absent rather than placed wrongly,
 * because **a wrong mark sends a user to read code that is fine while the broken one sits
 * unmarked**.
 *
 * An error wins over a warning for the same block, since a block with both is a block to fix.
 */
export function faultedBlocks(
  failures: readonly CodeBlockFailure[],
  codeBlocks: readonly CodeBlockRef[] = [],
): BlockFault[] {
  const worst = new Map<string, "error" | "warning">();
  const mark = (id: string, severity: "error" | "warning"): void => {
    if (worst.get(id) !== "error") {
      worst.set(id, severity);
    }
  };

  for (const failure of failures) {
    const severity = severityOf(failure);
    if (failure.block !== undefined && failure.block !== "") {
      mark(failure.block, severity);
      continue;
    }
    const file = failure.location?.file;
    if (file !== undefined) {
      for (const block of codeBlocks) {
        if (refersTo(block, file)) {
          mark(block.blockId, severity);
        }
      }
      continue;
    }
    // No location: the failure is about a file with no line, such as a library that would not
    // load. Its name is in the sentence, so ask each block whether the sentence names a file it
    // owns.
    for (const block of codeBlocks) {
      if (mentionedIn(block, failure.message)) {
        mark(block.blockId, severity);
      }
    }
  }

  // Document order rather than the order the failures arrived in, so that the same broken sheet
  // reports the same list twice and a test can assert it.
  const listed = codeBlocks
    .filter((block) => worst.has(block.blockId))
    .map((block) => ({
      id: block.blockId,
      severity: worst.get(block.blockId) as "error" | "warning",
    }));
  // A block the engine named that is not in `codeBlocks` -- a `cscript` block whose library the
  // engine refused before this editor listed it -- is still a real fault, and goes last.
  const listedIds = new Set(listed.map((fault) => fault.id));
  for (const [id, severity] of worst) {
    if (!listedIds.has(id)) {
      listed.push({ id, severity });
    }
  }
  return listed;
}
