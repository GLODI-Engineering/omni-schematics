/**
 * The one `DiagnosticCollection` this extension owns, and the editor API around it (#237).
 *
 * The thin half. `code-block-failure.ts` parses what the solver and the compiler said, and
 * `code-diagnostics.ts` decides where each failure goes; this is the part that imports `vscode`,
 * so those two can be tested without an editor and this one is almost nothing but wiring.
 *
 * Created in `activate()` and disposed with the extension, which is the whole of its lifetime.
 * Two things it does on its own:
 *
 * - **Clears a file's diagnostics when the file is edited.** The moment the source changes the
 *   line numbers are stale, and a diagnostic on the wrong line is a false accusation. One
 *   `onDidChangeTextDocument` subscription, owned here so no caller has to remember.
 * - **Never steals focus.** No `showTextDocument`, no `revealRange`. The Problems entry and the
 *   output channel are enough; the canvas stays where the user left it.
 */
import * as path from "node:path";

import * as vscode from "vscode";

import { readCompilerDiagnostics, readSolverFailures } from "./code-block-failure";
import { type BlockFault, type CodeBlockRef, faultedBlocks } from "./code-block-faults";
import {
  DIAGNOSTIC_SOURCE,
  type DiagnosticLike,
  type Failure,
  forgetFile,
  publishFailures,
} from "./code-diagnostics";
// `./diagnostic`, not `@gensim/webview-protocol`: a value import from the package would compile
// to a `require` that is not in the `.vsix` (`vsce package --no-dependencies`). See that file.
import { type Diagnostic, describeDiagnostic, diagnosticBlocks } from "./diagnostic";
import { withSolveRecords } from "./solve-records";

export const DIAGNOSTIC_COLLECTION_NAME = DIAGNOSTIC_SOURCE;

/** What a run tells the collection about itself. */
export interface RunContext {
  /** The directory the solver was spawned in, which is what a relative path is relative to. */
  workingDirectory: string;
  /** The `.gsim_sch`, for failures with no file of their own. `undefined` for an unsaved sheet. */
  schematic?: vscode.Uri;
}

export class CodeProblems implements vscode.Disposable {
  private readonly collection: vscode.DiagnosticCollection;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(
    languages: Pick<typeof vscode.languages, "createDiagnosticCollection"> = vscode.languages,
    workspace: Pick<typeof vscode.workspace, "onDidChangeTextDocument"> = vscode.workspace,
  ) {
    this.collection = languages.createDiagnosticCollection(DIAGNOSTIC_COLLECTION_NAME);
    this.disposables.push(this.collection);
    // Editing a file invalidates everything said about it: the line numbers have moved and a
    // squiggle on the wrong line accuses innocent code. Cheaper and more honest than trying to
    // shift them.
    this.disposables.push(
      workspace.onDidChangeTextDocument((event) => {
        if (event.contentChanges.length > 0) {
          forgetFile(this.asCollection(), event.document.uri);
        }
      }),
    );
  }

  /**
   * Start a run with an empty panel.
   *
   * Called before anything else a run does. A red squiggle surviving a fix is the standard
   * failure of a feature like this, and it is worse than no squiggle at all: the user fixes the
   * code, runs, sees the same error and concludes the fix did not work.
   */
  beginRun(): void {
    this.collection.clear();
  }

  /**
   * Publish whatever this run's output says went wrong, replacing the last run's.
   *
   * Both sources at once: a compiler's diagnostic and the solver's own error are different
   * failures with the same destination, and the user does not care which produced the squiggle.
   */
  report(
    context: RunContext,
    lines: readonly string[],
    records: readonly Diagnostic[] = [],
  ): number {
    const failures = this.failuresIn(lines, records);
    const published = publishFailures(
      this.asCollection(),
      {
        // Relative to the directory the solver ran in, which is the schematic's own folder
        // (#234) -- the same base the netlist's own relative paths resolve against.
        resolve: (file) =>
          vscode.Uri.file(
            path.isAbsolute(file) ? file : path.resolve(context.workingDirectory, file),
          ),
        schematic: context.schematic,
        key: (uri) => uri.toString(),
      },
      failures,
    );
    let count = 0;
    for (const diagnostics of published.values()) {
      count += diagnostics.length;
    }
    return count;
  }

  /**
   * The one reading of a run's transcript, so that nothing here can disagree with itself.
   *
   * Both the Problems entries and the canvas marks (#256) come through this. Two scans of the
   * same output eventually drift, and then a block is marked with no entry to explain it, or an
   * entry names a file no block admits to.
   */
  private failuresIn(lines: readonly string[], records: readonly Diagnostic[]): Failure[] {
    // The run's L4 records are the third reading (#390), joined to the stderr line they repeat
    // rather than listed beside it: see `solve-records.ts`.
    return withSolveRecords(
      [...readCompilerDiagnostics(lines), ...readSolverFailures(lines)],
      records,
    );
  }

  /**
   * Which blocks to mark on the canvas for this transcript (#256).
   *
   * The Problems panel answers "where is the error"; this answers "which block", which is what
   * a user asks first. Derived from the same failures `report` publishes — see `failuresIn`.
   *
   * An empty list is a real answer and the caller must send it: it is how the marks from the
   * previous run are cleared when this one is clean.
   */
  faultsIn(
    lines: readonly string[],
    codeBlocks: readonly CodeBlockRef[] = [],
    records: readonly Diagnostic[] = [],
  ): BlockFault[] {
    return faultedBlocks(this.failuresIn(lines, records), codeBlocks);
  }

  /**
   * The sheet did not compile, so there is no run and no transcript (#260).
   *
   * The third source for this collection, beside a compiler's diagnostics and the solver's own
   * errors. A compile refusal happens entirely inside the webview — `compile()` returns `Err`
   * and no `RunRequest` is ever posted — so `report` never sees it, and `readSolverFailures`
   * would not match it anyway: its grammar wants an engine error *variant*, and a refusal is a
   * sentence.
   *
   * It lands on the `.gsim_sch`, which is where a failure with no file of its own belongs, and
   * it clears whatever the last run put there first — the same lifecycle as every other entry,
   * for the same reason: a squiggle that survives a fix teaches the user the fix did not work.
   *
   * ## What the entry is made of since #356
   *
   * `diagnostic` is the engine's L4 record. The entry's text is `describeDiagnostic`'s —
   * message, hint, place, and every field the record carries — and the entry's `code` is the
   * record's stable `code`, so the panel shows and filters on `underivable-define` rather than
   * on a sentence. Nothing here branches on that code: contract rule 4 says a code this
   * extension has never heard of must render, and the way to be sure of that is to have no
   * per-code arm to forget.
   *
   * `null` is a real answer, not a missing one. A `loadDocument` serde failure carries no
   * record, and then this publishes the message alone, with no code and no block — rule 3,
   * "absence means this producer does not know". It is what the panel showed before the record
   * existed, and showing less is the point: the alternative is the deleted regex.
   */
  reportCompileFailure(
    context: RunContext,
    message: string,
    diagnostic: Diagnostic | null = null,
  ): number {
    const blocks = diagnosticBlocks(diagnostic);
    const published = publishFailures(
      this.asCollection(),
      {
        resolve: (file) =>
          vscode.Uri.file(
            path.isAbsolute(file) ? file : path.resolve(context.workingDirectory, file),
          ),
        schematic: context.schematic,
        key: (uri) => uri.toString(),
      },
      // No `location`: the refusal is about the sheet, and `publishFailures` puts a failure
      // with no file on the schematic rather than nowhere.
      [
        {
          message: diagnostic === null ? message : describeDiagnostic(diagnostic),
          origin: "compiler",
          ...(blocks[0] === undefined ? {} : { block: blocks[0] }),
          ...(diagnostic === null ? {} : { code: diagnostic.code, severity: diagnostic.severity }),
        },
      ],
    );
    let count = 0;
    for (const diagnostics of published.values()) {
      count += diagnostics.length;
    }
    return count;
  }

  /** The adapter `code-diagnostics.ts` works against, so that module imports no `vscode`. */
  private asCollection() {
    return {
      set: (uri: vscode.Uri, diagnostics: DiagnosticLike[]) => {
        this.collection.set(
          uri,
          diagnostics.map((diagnostic) => {
            const position = new vscode.Position(diagnostic.line, diagnostic.character);
            const entry = new vscode.Diagnostic(
              new vscode.Range(position, position),
              diagnostic.message,
              diagnostic.severity === "warning"
                ? vscode.DiagnosticSeverity.Warning
                : vscode.DiagnosticSeverity.Error,
            );
            entry.source = diagnostic.source;
            // The L4 code, which the Problems panel renders beside the message and filters on
            // (#356). Set only when there is one: `undefined` is how VS Code spells "this
            // entry has no code", and a placeholder would be searchable and meaningless.
            if (diagnostic.code !== undefined) {
              entry.code = diagnostic.code;
            }
            return entry;
          }),
        );
      },
      delete: (uri: vscode.Uri) => this.collection.delete(uri),
      clear: () => this.collection.clear(),
      dispose: () => this.collection.dispose(),
    };
  }

  dispose(): void {
    for (const disposable of this.disposables.splice(0)) {
      disposable.dispose();
    }
  }
}
