/**
 * Shared extension-host state: the run a webview asked for, the live webview
 * registry, and the cross-webview drag broker.
 *
 * ## Why a broker at all
 *
 * In the standalone app the block library and the schematic canvas share one
 * DOM, so `canvas/dnd.ts` could keep the dragged block in a module variable.
 * Under VS Code they are two *isolated webview iframes* (a `WebviewView` in the
 * Activity Bar and a `WebviewPanel` owned by the custom editor).
 *
 * VS Code has no webview drop-MIME API — `dropMimeTypes`/`dragMimeTypes` exist
 * only on `TreeDragAndDropController` (tree views) and `DocumentDropEditProvider`
 * (text editors); `WebviewOptions` has no such field in any shipped version of
 * `@types/vscode` (checked against 1.136). What *does* work is that Chromium
 * still routes the native drag's `dragover`/`drop` events to whichever iframe
 * the cursor is over — but `dataTransfer.getData()` for a custom MIME type is
 * not readable across that origin boundary.
 *
 * So the drag is split: the **native drag carries the pointer**, and the
 * **extension host carries the payload**. The library webview posts
 * `gsim/dragStart` on `dragstart`; the host broadcasts `gsim/dragState` to
 * every other webview; the schematic webview's drop handler falls back to that
 * value when `getData()` comes back empty (see `resolveDroppedBlock`).
 */
import { type ChildProcess, spawn as spawnChild, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import path from "node:path";

import * as vscode from "vscode";

// A local module, not `@gensim/webview-protocol`: a value import from the package would compile
// to a `require` the `.vsix` does not ship. See `./diagnostic` and `./protocol`.
import { type Diagnostic, diagnosticBlocks, readDiagnostic } from "./diagnostic";
import { openDialogAsk, pickedPath } from "./pick-capture";
import {
  type HostBoundMessage,
  type OpenBlockSourceResult,
  type PlotSignalsRequest,
  type RunRequest,
  type RunResult,
  type SamplesReadRequest,
  type SamplesReadResult,
  type WebviewBoundMessage,
  type WebviewRole,
  isHostBoundMessage,
} from "./protocol";
import { type Refusal, describeRefusal, errorLogLine, refusalText } from "./refusal";
import {
  compileLines,
  failLine,
  finishLine,
  measurementLine,
  percentOf,
  progressLine,
  readRevealOutput,
  solverLine,
  startLine,
} from "./run-narration";
import { type LevelledChannel, createRunOutputChannel, writeRunOutput } from "./run-output";
import { describePrune, runsToPrune } from "./run-retention";
import { runSimulation } from "./run-simulation";
import { SamplesReadError, readSamplesRanges } from "./samples-read";
import { instanceFaults } from "./solve-records";
import { buildSolverEnvironment } from "./solver-environment";
import { resolveSolver } from "./solver-path";
import { stopRunningSolvers } from "./stop-running-solvers";
import {
  SYMBOLS_DIR,
  SymbolLibraryError,
  loadSymbols,
  saveSymbol,
  symbolWorkspace,
} from "./symbolLibrary";
import { isIntegrationTest } from "./test-mode";

// ---------------------------------------------------------------------------
// Resolving a path a *document* supplied (#212)
// ---------------------------------------------------------------------------

/** The folder holding a document, from its URI string. */
function folderOf(documentUri?: string): vscode.Uri | undefined {
  if (!documentUri) return undefined;
  try {
    return vscode.Uri.joinPath(vscode.Uri.parse(documentUri), "..");
  } catch {
    return undefined;
  }
}

function isAbsolute(requested: string): boolean {
  return requested.startsWith("/") || /^[A-Za-z]:[\\/]/.test(requested);
}

/**
 * What a block parameter names, as a URI — absolute as written, otherwise
 * relative to the sheet it was written on.
 *
 * Says nothing about whether the path is allowed; `inWorkspace` and
 * `resolveWithin` do that.
 */
function resolveSource(requested: string, base: vscode.Uri): vscode.Uri {
  return isAbsolute(requested)
    ? vscode.Uri.file(requested)
    : vscode.Uri.joinPath(base, ...requested.split("/"));
}

/** True when the URI is inside one of this window's open folders. */
function inWorkspace(uri: vscode.Uri): boolean {
  for (const folder of vscode.workspace.workspaceFolders ?? []) {
    const root = folder.uri.fsPath.endsWith(path.sep)
      ? folder.uri.fsPath
      : `${folder.uri.fsPath}${path.sep}`;
    if (uri.fsPath === folder.uri.fsPath || uri.fsPath.startsWith(root)) return true;
  }
  return false;
}

/** True when the URI is inside this folder — the same containment test, for one directory. */
function inFolder(uri: vscode.Uri, folder: vscode.Uri): boolean {
  const root = folder.fsPath.endsWith(path.sep) ? folder.fsPath : `${folder.fsPath}${path.sep}`;
  return uri.fsPath === folder.fsPath || uri.fsPath.startsWith(root);
}

/**
 * The resolved URI, or undefined when it may not be read.
 *
 * Inside an open folder, as before. **Or**, when this window has no folder open at all, inside
 * `base` itself (#263): a user who double-clicks a `.gsim_sch` in a file manager gets exactly
 * that window, and every read was refused — including a `ctrl.c` in the same directory as the
 * sheet that names it. That directory is already where a relative `lib=` or `path=` resolves
 * and where the solver is spawned, so reading inside it is no wider a door than a run already
 * opens; `..` still cannot climb out, because the containment test is the same one.
 */
function resolveWithin(requested: string, base: vscode.Uri): vscode.Uri | undefined {
  const uri = resolveSource(requested, base);
  if (inWorkspace(uri)) return uri;
  const noFolderOpen = (vscode.workspace.workspaceFolders ?? []).length === 0;
  return noFolderOpen && inFolder(uri, base) ? uri : undefined;
}

async function fileExists(uri: vscode.Uri): Promise<boolean> {
  try {
    await vscode.workspace.fs.stat(uri);
    return true;
  } catch {
    return false;
  }
}

interface RegisteredWebview {
  role: WebviewRole;
  webview: vscode.Webview;
  /** The panel the webview is in, when it has one: where its tab sits (#529). */
  panel?: vscode.WebviewPanel;
}

/** Beside `.gsim/symbols/`, so a workspace has one directory to know about. */
export const RUNS_DIR = ".gsim/runs";

/**
 * A run's identity, and its directory's name.
 *
 * The timestamp, with the characters a file name cannot carry replaced: it
 * sorts, it says when, and it is the `run.id` of the result document, which
 * the schema describes as what "ties a result back to a log line".
 */
export function runIdFor(when: Date): string {
  return `run-${when.toISOString().replaceAll(":", "-").replace(".", "-")}`;
}

/**
 * The document a run came from, as the result schema wants it: "workspace-relative
 * path of the .gsim_sch this came from".
 *
 * The webview sends a URI, because that is what it has, and only this side
 * knows where the workspace root is. An unparseable value is dropped rather
 * than written through: `source` is optional, and a result naming garbage is
 * worse than one naming nothing.
 */
export function relativeSource(uri: string | undefined): string | undefined {
  if (!uri) {
    return undefined;
  }
  try {
    return vscode.workspace.asRelativePath(vscode.Uri.parse(uri, true), false);
  } catch {
    return undefined;
  }
}

export class GsimHost implements vscode.Disposable {
  private readonly webviews = new Set<RegisteredWebview>();
  private readonly disposables: vscode.Disposable[] = [];
  /** Whether the first schematic of this session has brought the run channel forward (#525). */
  private openedRevealDone = false;
  /** The running item in the status bar (#525), created on the first run. */
  private runStatus: vscode.StatusBarItem | undefined;
  /** `general-simulator --version` by binary path, asked once per path per session. */
  private readonly solverVersions = new Map<string, string | undefined>();
  /** Whether each binary's `--help` lists `--progress`, asked once per path per session. */
  private readonly solverTakesProgress = new Map<string, boolean>();

  /** sim id of the most recent finished simulation, for the waveform panel. */
  lastSimId: string | null = null;
  /**
   * What that run found (#357), kept for the same reason `lastRunResult` is:
   * a viewer opened after the run still has to be able to mark the findings,
   * and it reads no event stream of its own.
   */
  /**
   * The schematic panel that last finished a run or asked for its waveforms (#529). The viewer
   * opens beside that tab, in its group, rather than wherever focus happens to be.
   */
  lastSchematicPanel: vscode.WebviewPanel | null = null;

  /**
   * The last run that produced a result, kept so a waveform panel opened
   * *after* it can still plot it (#157).
   *
   * A run happens in the schematic webview; the viewer is a different webview
   * and may not exist yet when the result lands. `gsim/runResult` is
   * broadcast to every webview, so a panel that is already open plots
   * immediately — and one that opens a second later gets this on its
   * `gsim/ready`, the same way `lastSimId` is replayed just below.
   */
  lastRunResult: { requestId: string; result: RunResult } | null = null;

  /** The sheet the last successful run came from, as a URI string: where exports go (#535). */
  private lastRunSheet: string | undefined;

  /** Every export written, newest last: what the integration suite reads (#535). */
  readonly savedExports: string[] = [];

  /** Every signal forwarded to a sheet to locate, newest last: for the integration suite (#531). */
  readonly locatedSignals: string[] = [];
  /** #503: the viewer's Measure requests, as forwarded, for the integration tests. */
  readonly measureRequests: { signalName: string; choice: string }[] = [];

  /**
   * Solver processes in flight, by the request id the webview is waiting on.
   *
   * Held so Stop can signal one. Not a queue: two Run clicks start two
   * solvers, each in its own directory, and the second is not a reason to
   * refuse or to cancel the first.
   */
  private readonly runningChildren = new Map<string, ChildProcess>();

  private readonly onShowWaveformsEmitter = new vscode.EventEmitter<void>();
  readonly onShowWaveforms = this.onShowWaveformsEmitter.event;

  /** Roles whose webview has reported `gsim/ready` (i.e. React actually mounted). */
  readonly readyRoles = new Set<WebviewRole>();
  /**
   * Probe requests waiting for a viewer to be ready (#502). The first probe of a session opens
   * the viewer, and its request is handed over once the viewer says it is up.
   */
  private readonly pendingPlots: PlotSignalsRequest[] = [];

  private readonly onDidWebviewReadyEmitter = new vscode.EventEmitter<WebviewRole>();
  readonly onDidWebviewReady = this.onDidWebviewReadyEmitter.event;

  /** Every inbound webview message, for the integration harness to observe. */
  private readonly onDidReceiveEmitter = new vscode.EventEmitter<{
    role: WebviewRole;
    message: HostBoundMessage;
  }>();
  readonly onDidReceive = this.onDidReceiveEmitter.event;

  constructor(
    readonly log: vscode.OutputChannel,
    /**
     * Where a run's own output goes (#139). Injected rather than created here
     * so a test can hand in a recording channel: VS Code offers no way to read
     * a real one back.
     */
    readonly runOutput: LevelledChannel = createRunOutputChannel(vscode.window),
    /**
     * Where a code block's failure becomes a clickable Problems entry (#237).
     *
     * Optional so that every existing construction of this class -- the integration suite's
     * among them -- keeps working, and because a host with no collection is a host that writes
     * to the output channel only, which is what this did before.
     */
    private readonly problems?: {
      beginRun(): void;
      report(
        context: { workingDirectory: string; schematic?: vscode.Uri },
        lines: readonly string[],
        /** The run's L4 records (#390), joined to the transcript lines they repeat. */
        records?: readonly Diagnostic[],
      ): number;
      /** Which blocks to mark on the canvas, from the same failures (#256). */
      faultsIn(
        lines: readonly string[],
        codeBlocks?: readonly {
          blockId: string;
          artifact?: string;
          sourceCandidates: readonly string[];
        }[],
        records?: readonly Diagnostic[],
      ): { id: string; severity: "error" | "warning" }[];
      /**
       * A compile refusal, which never reaches a run transcript (#260).
       *
       * `diagnostic` is the engine's L4 record when the refusal carried one (#356). `null` is
       * a real answer: then the entry is the message alone, with no code and no block.
       */
      reportCompileFailure(
        context: { workingDirectory: string; schematic?: vscode.Uri },
        message: string,
        diagnostic?: Diagnostic | null,
      ): number;
    },
  ) {
    this.disposables.push(
      this.onShowWaveformsEmitter,
      this.onDidWebviewReadyEmitter,
      this.onDidReceiveEmitter,
    );
  }

  register(
    role: WebviewRole,
    webview: vscode.Webview,
    panel?: vscode.WebviewPanel,
  ): vscode.Disposable {
    const entry: RegisteredWebview = { role, webview, ...(panel ? { panel } : {}) };
    this.webviews.add(entry);
    return new vscode.Disposable(() => {
      this.webviews.delete(entry);
      if (panel && this.lastSchematicPanel === panel) this.lastSchematicPanel = null;
      this.readyRoles.delete(role);
    });
  }

  /**
   * #535: save an export from the viewer, which cannot download. The dialog opens in the folder
   * of the sheet the run came from, on `<sheet>-<fileName>`; under the integration harness,
   * where nobody can answer it, the file is written there directly.
   */
  private async saveExport(
    source: vscode.Webview,
    fileName: string,
    mime: string,
    base64: string,
  ): Promise<void> {
    const reply = (path: string | null, error?: string) =>
      void source.postMessage({
        type: "gsim/saveExportResult",
        path,
        ...(error === undefined ? {} : { error }),
      });
    try {
      const safe = fileName.replace(/[\\/:*?"<>|]+/g, "-");
      const sheet = this.lastRunSheet ? vscode.Uri.parse(this.lastRunSheet) : undefined;
      const folder = sheet
        ? vscode.Uri.joinPath(sheet, "..")
        : vscode.workspace.workspaceFolders?.[0]?.uri;
      const stem = sheet ? (sheet.path.split("/").pop() ?? "").replace(/\.gsim_sch$/, "") : "";
      const name = stem ? `${stem}-${safe}` : safe;
      const extension = name.includes(".") ? (name.split(".").pop() ?? "") : "";
      const target = folder ? vscode.Uri.joinPath(folder, name) : undefined;
      const uri = isIntegrationTest()
        ? target
        : await vscode.window.showSaveDialog({
            ...(target ? { defaultUri: target } : {}),
            ...(extension ? { filters: { [mime]: [extension] } } : {}),
            title: "Export",
            saveLabel: "Export",
          });
      if (!uri) {
        reply(null);
        return;
      }
      await vscode.workspace.fs.writeFile(uri, Buffer.from(base64, "base64"));
      this.savedExports.push(uri.fsPath);
      this.log.appendLine(`[export] wrote ${uri.fsPath}`);
      reply(uri.fsPath);
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      this.log.appendLine(`[export] failed: ${text}`);
      reply(null, text);
    }
  }

  /** Note which schematic panel `source` is, if it is one (#529). */
  private rememberSchematicPanel(source: vscode.Webview): void {
    for (const entry of this.webviews) {
      if (entry.webview === source && entry.role === "schematic" && entry.panel) {
        this.lastSchematicPanel = entry.panel;
        return;
      }
    }
  }

  /** First live webview for a role, if any. */
  webviewFor(role: WebviewRole): vscode.Webview | null {
    for (const entry of this.webviews) {
      if (entry.role === role) {
        return entry.webview;
      }
    }
    return null;
  }

  broadcast(
    message: WebviewBoundMessage,
    options: { exclude?: vscode.Webview; role?: WebviewRole } = {},
  ): void {
    for (const entry of this.webviews) {
      if (options.exclude && entry.webview === options.exclude) continue;
      if (options.role && entry.role !== options.role) continue;
      void entry.webview.postMessage(message);
    }
  }

  /**
   * Handles the messages that are the same for every surface. Returns true if
   * the message was consumed, so callers can fall through to their own
   * surface-specific handling (document lifecycle, etc.).
   */
  /**
   * Write an authored component to the workspace and tell every webview.
   *
   * The catalog merge in the authoring webview is optimistic — the component
   * appears in the library immediately — so this reports only the outcome,
   * and a failure has to be visible or the user believes a component is saved
   * that is not.
   */
  /**
   * Hand the webview a scripted block's source, so it can show what ports
   * the code looks like it expects.
   *
   * Confined to the workspace folder on purpose. The path comes from a
   * block parameter, which is to say from a document that may have been
   * opened from anywhere, so an unchecked read is an invitation to walk
   * out of the project with `../../..`. Resolution is done by the host
   * rather than trusted from the message.
   */
  private async readSource(
    requestId: string,
    requested: string,
    relativeTo?: string,
  ): Promise<void> {
    const reply = (payload: { text?: string; error?: string }) =>
      this.broadcast({ type: "gsim/sourceContent", requestId, ...payload });

    const workspace = symbolWorkspace();
    const beside = folderOf(relativeTo);
    if (!workspace && !beside) {
      reply({ error: "No workspace folder is open, so there is nothing to read from." });
      return;
    }

    // Beside the schematic first, which is what a block parameter means, then
    // the workspace root, which is where this resolved before #212 and is what
    // any document written against the old behaviour relies on.
    //
    // The schematic's own folder counts even with **no workspace open at all** (#263). A user
    // who double-clicks a `.gsim_sch` in a file manager gets a window with no folder, and this
    // used to refuse every read -- including a `ctrl.c` sitting in the same directory as the
    // sheet naming it. That folder is already where a relative `lib=` or `path=` resolves and
    // where the solver is spawned, so reading inside it is no wider a door than a run already
    // opens, and `resolveWithin` still refuses anything that climbs out of it.
    const bases = [beside, workspace].filter((base): base is vscode.Uri => base !== undefined);
    let lastError = "";
    for (const base of bases) {
      const target = resolveWithin(requested, base);
      if (!target) {
        lastError = "That path is outside the workspace folder.";
        this.log.appendLine(`[source] refused to read outside the workspace: ${requested}`);
        continue;
      }
      try {
        const bytes = await vscode.workspace.fs.readFile(target);
        reply({ text: new TextDecoder().decode(bytes) });
        return;
      } catch (error) {
        lastError = `Could not read ${requested}: ${String(error)}`;
      }
    }
    reply({ error: lastError || `Could not read ${requested}.` });
  }

  /**
   * Open a scripted block's source in a text editor, creating it on request.
   *
   * The whole of #212 arrives here, and the division is the one every other
   * path in this file follows: the webview knows which file a block means and
   * what an empty one should say; the host is what may read a disk, write to
   * it, and decide whether a path a *document* supplied is allowed at all.
   *
   * Confined to the workspace. A `.gsim_sch` may have been opened from
   * anywhere and its parameters are untrusted text, so a path outside the
   * open folders is opened only after the user says so, and is never written
   * to — creating a file anywhere on disk because a document asked is not a
   * thing this extension does.
   */
  private async openBlockSource(
    requestId: string,
    request: {
      blockId: string;
      candidates: string[];
      create: string;
      stub: string;
      relativeTo?: string;
    },
  ): Promise<void> {
    const reply = (result: OpenBlockSourceResult) =>
      this.broadcast({ type: "gsim/blockSourceOpened", requestId, result });

    const workspace = symbolWorkspace();
    if (!workspace) {
      reply({
        ok: false,
        reason: "No folder is open, so there is nowhere to look for the block's source.",
      });
      return;
    }
    const base = folderOf(request.relativeTo) ?? workspace;

    const show = async (uri: vscode.Uri, created: boolean) => {
      const document = await vscode.workspace.openTextDocument(uri);
      await vscode.window.showTextDocument(document, {
        // Keeps the schematic in view: reading the sheet while editing the
        // block is the point of opening it here rather than anywhere else.
        viewColumn: vscode.ViewColumn.Beside,
        preview: false,
      });
      this.log.appendLine(`[source] opened ${uri.fsPath} for ${request.blockId}`);
      reply({ ok: true, path: uri.fsPath, created });
    };

    // Inside the workspace first, in the order the webview gave.
    const outside: vscode.Uri[] = [];
    for (const candidate of request.candidates) {
      const uri = resolveSource(candidate, base);
      if (!(await fileExists(uri))) continue;
      if (inWorkspace(uri)) {
        await show(uri, false);
        return;
      }
      outside.push(uri);
    }

    // Something exists, but not in this project. Ask rather than refuse: an
    // absolute path to a shared library of blocks is a legitimate thing to
    // write, and it is also exactly what a hostile document would write.
    const strayUri = outside[0];
    if (strayUri) {
      // Under the integration harness there is nobody to answer a modal, and a
      // harness that answered "Open" would be a test asserting that a document
      // can make the extension open `/etc/passwd`. It declines, so the suite
      // exercises the refusal; the "yes" branch is a human's to take.
      const answer = isIntegrationTest()
        ? undefined
        : await vscode.window.showWarningMessage(
            `"${strayUri.fsPath}" is outside this workspace. Open it anyway?`,
            { modal: true },
            "Open",
          );
      if (answer !== "Open") {
        this.log.appendLine(`[source] not opening outside the workspace: ${strayUri.fsPath}`);
        reply({ ok: false, reason: "Left it closed: the file is outside the workspace." });
        return;
      }
      await show(strayUri, false);
      return;
    }

    // Nothing exists. Offer to write the stub — never silently, and never
    // outside the workspace.
    const target = resolveWithin(request.create, base);
    if (!target) {
      this.log.appendLine(`[source] refused to create outside the workspace: ${request.create}`);
      reply({
        ok: false,
        reason: `"${request.create}" is outside the workspace, so it was not created.`,
      });
      return;
    }

    // The one seam: a modal cannot be answered by the integration harness, and
    // leaving it unanswered would mean the whole resolve-confine-write-open
    // path — everything this method actually does — is covered by nothing.
    // Creation is confined to the workspace above, so auto-confirming it here
    // cannot reach anywhere a test is not entitled to write.
    const answer = isIntegrationTest()
      ? "Create file"
      : await vscode.window.showInformationMessage(
          `"${request.create}" does not exist yet. Create it?`,
          { modal: true, detail: "A starting file with this block's own ports already filled in." },
          "Create file",
        );
    if (answer !== "Create file") {
      reply({ ok: false, reason: "No file was created." });
      return;
    }

    try {
      await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(target, ".."));
      await vscode.workspace.fs.writeFile(target, new TextEncoder().encode(request.stub));
    } catch (error) {
      reply({ ok: false, reason: `Could not create ${request.create}: ${String(error)}` });
      return;
    }
    await show(target, true);
  }

  private async persistSymbol(name: string, metadata: unknown): Promise<void> {
    const workspace = symbolWorkspace();
    if (!workspace) {
      const reason =
        "no workspace folder is open, so there is nowhere to save it. " +
        "Open the folder your design lives in and save again.";
      this.log.appendLine(`[symbols] refused to save ${name}: ${reason}`);
      this.broadcast({ type: "gsim/symbolSaveFailed", name, reason });
      void vscode.window.showErrorMessage(`Could not save component "${name}": ${reason}`);
      return;
    }

    try {
      const file = await saveSymbol(workspace, name, metadata);
      this.log.appendLine(`[symbols] saved ${name} -> ${file.fsPath}`);
      this.broadcast({ type: "gsim/symbolSaved", name, path: file.fsPath });
      await this.publishSymbols();
    } catch (error) {
      const reason =
        error instanceof SymbolLibraryError || error instanceof Error
          ? error.message
          : String(error);
      this.log.appendLine(`[symbols] failed to save ${name}: ${reason}`);
      this.broadcast({ type: "gsim/symbolSaveFailed", name, reason });
      void vscode.window.showErrorMessage(`Could not save component "${name}": ${reason}`);
    }
  }

  /**
   * Hand the webview byte ranges of a sample container (#157).
   *
   * The whole of the host's half of plotting a completed run. The webview's
   * WebAssembly worked out which bytes a window needs — from the stripe
   * directory, with no sample value taking part — and this reads them. It does
   * no arithmetic of its own, deliberately: the layout is known in one place
   * and that place is `crates/waveform-store`, which is the same reason
   * `samples-read.ts` exists as a plain positioned read.
   *
   * Confined to this window's workspace folders, the fallback run directory
   * and the directory of the result that named the container. A path arrives
   * from a document and a document may have been opened from anywhere, so the
   * host adjudicates it rather than trusting it — the same rule `readSource`
   * follows above, for the same reason.
   */
  private readSamples(requestId: string, request: SamplesReadRequest): void {
    const reply = (result: SamplesReadResult) =>
      this.broadcast({ type: "gsim/samplesBytes", requestId, result });

    const roots = [
      ...(vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath),
      // Where `runDirectory` puts a run when no folder is open. Such a run is
      // a scratch experiment and still has to be plottable.
      path.join(os.tmpdir(), "omni-schematics-runs"),
    ];

    try {
      const { size, chunks } = readSamplesRanges(request, { roots });
      reply({
        ok: true,
        size,
        chunks: chunks.map((chunk) => ({
          offset: chunk.offset,
          base64: chunk.bytes.toString("base64"),
        })),
      });
    } catch (error) {
      const summary =
        error instanceof SamplesReadError || error instanceof Error ? error.message : String(error);
      this.log.appendLine(`[samples] refused ${request.path}: ${summary}`);
      reply({ ok: false, summary });
    }
  }

  /**
   * Ask the user for a file, for a parameter the catalogue types `path` (#107).
   *
   * Unconfined, and that is the point: the dialog *is* the permission. Nothing
   * here resolves a path a document handed it, the way `readSource` must --
   * the path travels the other way, from a person who chose it to a document
   * that did not previously name it. A user who keeps captures on another
   * volume is not doing anything this editor should refuse, and a confinement
   * check here would refuse it while the text box beside the button accepted
   * the same path typed by hand.
   *
   * The decisions are in `pick-capture.ts`, which is testable; what is left
   * here is the call VS Code has to make.
   */
  private async pickFile(requestId: string, label: string, relativeTo?: string): Promise<void> {
    const reply = (picked: string | null) =>
      this.broadcast({ type: "gsim/filePicked", requestId, path: picked });

    const ask = openDialogAsk(label, folderOf(relativeTo)?.fsPath);
    try {
      const chosen = await vscode.window.showOpenDialog({
        canSelectMany: ask.canSelectMany,
        canSelectFolders: ask.canSelectFolders,
        canSelectFiles: ask.canSelectFiles,
        openLabel: ask.openLabel,
        title: ask.title,
        ...(ask.defaultUri !== undefined ? { defaultUri: vscode.Uri.file(ask.defaultUri) } : {}),
      });
      reply(pickedPath(chosen));
    } catch (error) {
      // A dialog that will not open is not a reason to leave the webview
      // waiting on a reply that never comes: the button would stay busy until
      // its timeout with nothing said.
      this.log.appendLine(`[pick] the file dialog failed: ${String(error)}`);
      reply(null);
    }
  }

  /**
   * Keep the newest `omniSchematics.keepRuns` runs, and say what went.
   *
   * Never throws: a workspace whose `.gsim/runs/` cannot be read, or a directory that will not
   * delete because something has it open, is not a reason to fail a run that has already
   * succeeded. The result the user asked for is already on disk.
   */
  private pruneOldRuns(runsRoot: string): void {
    const keep = vscode.workspace.getConfiguration("omniSchematics").get<number>("keepRuns", 20);
    if (keep <= 0) return;
    let entries: string[];
    try {
      entries = fs.readdirSync(runsRoot);
    } catch {
      return;
    }
    const decision = runsToPrune(entries, keep);
    const removed: string[] = [];
    for (const name of decision.remove) {
      try {
        fs.rmSync(path.join(runsRoot, name), { recursive: true, force: true });
        removed.push(name);
      } catch {
        // Leave it; the next successful run tries again.
      }
    }
    const said = describePrune({ remove: removed, keep: decision.keep }, keep);
    if (said !== undefined) {
      writeRunOutput(this.runOutput, [{ source: "editor", severity: "info", text: said }]);
    }
  }

  /**
   * Bring the Omni Schematics channel forward, without taking the cursor (#525).
   *
   * Under the default `always`: every Run (`run`), so a run is never something that happens out
   * of sight, and the first schematic of a session (`open`), so the place runs are told is on
   * screen before the first one. `error` is a failed run, which opens it under every setting
   * but `never`, as #159 always did.
   */
  revealRunOutput(why: "open" | "run" | "error"): void {
    const setting = readRevealOutput(
      vscode.workspace.getConfiguration("omniSchematics").get("run.revealOutput"),
    );
    if (setting === "never") return;
    if (why !== "error" && setting !== "always") return;
    if (why === "open") {
      if (this.openedRevealDone) return;
      this.openedRevealDone = true;
      // Once more shortly after. When the window starts with the schematic already open, its
      // ready arrives while the workbench is still restoring the layout, and the reveal is lost
      // to the restore without a word; a second ask after it lands.
      const retry = setTimeout(() => this.runOutput.show?.(true), 2000);
      this.disposables.push({ dispose: () => clearTimeout(retry) });
    }
    this.runOutput.show?.(true);
  }

  /** The solver's own `--version` line, asked once per binary. Undefined when it will not say. */
  private solverVersion(binary: string): string | undefined {
    if (this.solverVersions.has(binary)) return this.solverVersions.get(binary);
    let version: string | undefined;
    try {
      const answer = spawnSync(binary, ["--version"], { encoding: "utf8", timeout: 5000 });
      version = answer.status === 0 ? answer.stdout.trim().split("\n")[0] || undefined : undefined;
    } catch {
      version = undefined;
    }
    this.solverVersions.set(binary, version);
    return version;
  }

  /** Where refused and failed runs are logged on this machine (#539); set by `activate`. */
  errorLog: vscode.Uri | undefined;

  /** The last refusal's notification, for the integration suite to read and press (#539). */
  private lastRefusalNotice:
    | { text: string; buttons: string[]; press: (label: string) => Promise<void> }
    | undefined;

  refusalNotice(): { text: string; buttons: string[] } | undefined {
    const notice = this.lastRefusalNotice;
    return notice ? { text: notice.text, buttons: notice.buttons } : undefined;
  }

  async pressRefusalButton(label: string): Promise<void> {
    await this.lastRefusalNotice?.press(label);
  }

  /**
   * A refused or failed run (#539): a VS Code notification naming it in one line, with the fix
   * when there is one, the place to open, and the full message; and a line in the local error
   * log, which stays on this machine.
   */
  private reportRefusal(
    refusal: Refusal,
    context: {
      webview?: vscode.Webview;
      message: string;
      sheet?: string;
      fields?: Record<string, unknown>;
      code?: string;
    },
  ): void {
    this.appendErrorLog({
      at: new Date(),
      code: context.code ?? refusal.code,
      message: context.message,
      ...(context.sheet === undefined ? {} : { sheet: context.sheet }),
      ...(context.fields === undefined ? {} : { fields: context.fields }),
    });
    const details = "Show details";
    const buttons = [refusal.fix?.label, refusal.open?.label, details].filter(
      (label): label is string => label !== undefined,
    );
    const text = refusalText(refusal.summary);
    const press = async (label: string | undefined) => {
      if (label === undefined) return;
      if (label === details) {
        this.runOutput.show?.(true);
        return;
      }
      const action = label === refusal.fix?.label ? refusal.fix.action : refusal.open?.action;
      if (action && context.webview) {
        await context.webview.postMessage({ type: "gsim/refusalAction", action });
      }
    };
    this.lastRefusalNotice = { text, buttons, press };
    void vscode.window.showErrorMessage(text, ...buttons).then(press);
  }

  private appendErrorLog(entry: Parameters<typeof errorLogLine>[0]): void {
    if (!this.errorLog) return;
    try {
      fs.mkdirSync(path.dirname(this.errorLog.fsPath), { recursive: true });
      fs.appendFileSync(this.errorLog.fsPath, errorLogLine(entry));
    } catch (error) {
      this.log.appendLine(
        `could not append to the error log: ${error instanceof Error ? error.message : error}`,
      );
    }
  }

  /**
   * Whether `binary` takes `--progress` (#525), read from its own `--help`. An engine older than
   * the flag (v0.7.0 has none) refuses it and exits 1; such a run simply reports no progress.
   */
  private takesProgress(binary: string): boolean {
    const known = this.solverTakesProgress.get(binary);
    if (known !== undefined) return known;
    let takes = false;
    try {
      const answer = spawnSync(binary, ["--help"], { encoding: "utf8", timeout: 5000 });
      takes = `${answer.stdout ?? ""}${answer.stderr ?? ""}`.includes("--progress");
    } catch {
      takes = false;
    }
    this.solverTakesProgress.set(binary, takes);
    return takes;
  }

  /** The status bar's running item (#525): `text` while a run goes, hidden when undefined. */
  private showRunStatus(text: string | undefined): void {
    if (text === undefined) {
      this.runStatus?.hide();
      return;
    }
    if (!this.runStatus) {
      this.runStatus = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
      this.runStatus.name = "Omni Schematics simulation";
      this.runStatus.tooltip = "Show the run in the Omni Schematics output channel";
      this.runStatus.command = "omniSchematics.showRunOutput";
      this.disposables.push(this.runStatus);
    }
    this.runStatus.text = text;
    this.runStatus.show();
  }

  /** What the status bar says right now, for the integration suite. */
  runStatusText(): string | undefined {
    return this.runStatus?.text;
  }

  /**
   * Where a run's four files go: `.gsim/runs/<run id>/` in the open folder.
   *
   * Beside `.gsim/symbols/`, which is already this extension's corner of a
   * workspace, so one directory is all a user has to know about or gitignore.
   * A window with no folder open falls back to the system temp directory —
   * such a run is a scratch experiment by definition, and refusing to run
   * because nothing is saved anywhere would be a worse answer than a result
   * in `/tmp` whose path is printed.
   */
  runDirectory(runId: string): string {
    const workspace = symbolWorkspace();
    return workspace
      ? path.join(workspace.fsPath, RUNS_DIR, runId)
      : path.join(os.tmpdir(), "omni-schematics-runs", runId);
  }

  /**
   * Run a netlist the webview compiled, and answer where the result landed.
   *
   * The whole of #159 arrives here. Everything this calls was already in this
   * directory, tested and wired to nothing: the only new decisions are which
   * directory a run owns, what the child process is told about its
   * environment, and that the reply always goes back on the channel the
   * webview is waiting on.
   */
  private async runSimulationRequest(requestId: string, request: RunRequest): Promise<void> {
    const runId = runIdFor(new Date());
    const directory = this.runDirectory(runId);
    const settings = vscode.workspace.getConfiguration("omniSchematics");
    const workspaceRoot = symbolWorkspace()?.fsPath;
    // 0 means wait indefinitely, which is a usable answer now that Stop
    // signals the child: before #159 a cancel only closed the kernel socket
    // and left the solver running, so the editor needed a deadline of its own.
    const timeoutSeconds = settings.get<number>("solverTimeoutSeconds", 600);

    // Every line this run produces, kept so the whole of it can be read for failures once it
    // finishes. A diagnostic cannot be published line by line: a Python traceback spans five
    // lines and its location is on the second of them, so a parser that saw one line at a time
    // would place the failure before knowing where it belongs.
    const transcript: string[] = [];
    const emit = (lines: Parameters<typeof writeRunOutput>[1]) => {
      for (const entry of lines) {
        transcript.push(entry.text);
      }
      writeRunOutput(this.runOutput, lines);
    };

    // An empty panel before anything else: a red squiggle surviving a fix is the standard
    // failure of a feature like this, and it is worse than none -- the user fixes the code,
    // runs, sees the same error and concludes the fix did not work.
    this.problems?.beginRun();
    // The run's L4 records (#390), read by `runSimulation` from the event stream whether the run
    // completed or failed, and joined below to the transcript they explain.
    let records: readonly Diagnostic[] = [];

    emit([{ source: "solver", severity: "info", text: `── run ${runId} ──` }]);

    // The run's life, one line per stage (#525), and the channel brought forward on the first
    // run of the session, so a run is never something that happens out of sight.
    const startedAt = Date.now();
    this.revealRunOutput("run");
    const sheet = request.source ? path.basename(vscode.Uri.parse(request.source).path) : undefined;
    this.runOutput.info(
      startLine({
        ...(sheet === undefined ? {} : { sheet }),
        analysis: request.analysis,
        ...(request.tEnd === undefined ? {} : { tEnd: request.tEnd }),
        ...(request.tStep === undefined ? {} : { tStep: request.tStep }),
      }),
    );
    this.showRunStatus("$(sync~spin) Simulating");
    let lastProgressLine = 0;
    let lastPercent = -1;

    let result: RunResult;
    try {
      result = await runSimulation(
        { ...request, source: relativeSource(request.source) },
        {
          runDirectory: directory,
          resolve: () => {
            const solver = resolveSolver({
              configured: settings.get<string>("generalSimulatorPath"),
              workspaceRoot,
            });
            this.runOutput.info(solverLine(solver.binary, this.solverVersion(solver.binary)));
            // The compile happened in the webview before the request was sent; its stage is told
            // here, after the start, so the channel reads in order.
            // An imported deck carries no notes, and was not compiled here.
            if (request.compileNotes !== undefined) {
              for (const entry of compileLines(request.compileNotes)) {
                if (entry.severity === "warning") this.runOutput.warn(entry.text);
                else this.runOutput.info(entry.text);
              }
            }
            return solver;
          },
          // The settings' environment: `octaveCliPath` is a directory on PATH
          // because `octave-ffi` looks there and nowhere else, `pythonPath`
          // reaches `pyblock`, and `environment` is the escape hatch. The
          // solver used to inherit this from the sidecar that spawned it; it
          // inherits it from here now.
          // `cwd` comes from `runSimulation`, not from here: it is the schematic's own folder,
          // because every relative path a netlist carries is written relative to the sheet
          // (#234). This used to pass the run directory, which is where the run's *output*
          // goes -- and nobody noticed it was also where the netlist's *inputs* were looked
          // for, so a sheet saved beside its own `ctrl.py` ran in a directory where `ctrl.py`
          // does not exist.
          schematicFolder: folderOf(request.source)?.fsPath,
          // #534: the result beside the sheet too, like a SPICE `.raw` beside its deck. Only for a
          // sheet that is a file on disk; an untitled or virtual one has no folder to write in.
          ...(settings.get<boolean>("run.resultBesideSheet", true) &&
          request.source !== undefined &&
          vscode.Uri.parse(request.source).scheme === "file"
            ? { besideSheet: vscode.Uri.parse(request.source).fsPath }
            : {}),
          // What to do about a `cscript` block whose library is older than its `.c` (#235).
          // The default is to refuse, which is why the fallback is spelled here rather than
          // left to `undefined`: a missing setting must not mean "run it anyway".
          staleCodeBlock: settings.get<"refuse" | "warn" | "ignore">("staleCodeBlock", "refuse"),
          compilerPath: settings.get<string>("compilerPath"),
          spawn: (binary, args, cwd) =>
            spawnChild(binary, args, {
              cwd,
              env: buildSolverEnvironment({
                base: process.env,
                settings: {
                  generalSimulatorPath: settings.get<string>("generalSimulatorPath"),
                  octaveCliPath: settings.get<string>("octaveCliPath"),
                  pythonPath: settings.get<string[]>("pythonPath"),
                  environment: settings.get<Record<string, string>>("environment"),
                },
                workspaceRoot,
              }),
              stdio: ["ignore", "pipe", "pipe"],
            }),
          onChild: (child) => this.runningChildren.set(requestId, child),
          takesProgress: (binary) => this.takesProgress(binary),
          onProgress: ({ time, tFinal }) => {
            const percent = percentOf(time, tFinal);
            if (percent !== lastPercent) {
              lastPercent = percent;
              this.showRunStatus(`$(sync~spin) Simulating ${percent} %`);
            }
            // At most once a second, and the end always: a fast run still says it got there.
            const now = Date.now();
            if (now - lastProgressLine >= 1000 || percent === 100) {
              lastProgressLine = now;
              this.runOutput.info(progressLine(time, tFinal));
            }
          },
          onOutput: emit,
          onDiagnostics: (read) => {
            records = read;
          },
          timeoutMs: timeoutSeconds > 0 ? timeoutSeconds * 1000 : undefined,
        },
      );
    } catch (error) {
      // Nothing in `runSimulation` rejects by design, so this is a bug rather
      // than an outcome -- and a bug must still answer, or the Run button
      // spins forever.
      const detail = error instanceof Error ? error.message : String(error);
      this.log.appendLine(`[run] ${requestId} threw: ${detail}`);
      emit([
        { source: "solver", severity: "error", text: `the run failed unexpectedly: ${detail}` },
      ]);
      result = {
        ok: false,
        kind: "could-not-start",
        summary: "The run failed unexpectedly",
        detail,
      };
    } finally {
      this.runningChildren.delete(requestId);
    }

    // The whole transcript, once, after the run: both the compiler's diagnostics and the
    // solver's own errors, into the one collection (#237). A failure with no file and line --
    // a missing library, a missing function, an arity disagreement, which is the commonest
    // class -- lands on the `.gsim_sch` rather than nowhere.
    const schematic =
      folderOf(request.source) === undefined
        ? undefined
        : vscode.Uri.parse(request.source as string);
    this.problems?.report(
      {
        workingDirectory: folderOf(request.source)?.fsPath ?? directory,
        ...(schematic === undefined ? {} : { schematic }),
      },
      transcript,
      records,
    );

    // And the canvas (#256). The Problems panel says where the error is; this says which block,
    // which is the question a user asks first. Always sent, including empty: an empty list is
    // how the previous run's marks are cleared when this run is clean.
    this.broadcast({
      type: "gsim/codeBlockFaults",
      blocks: [
        ...(this.problems?.faultsIn(transcript, request.codeBlocks ?? [], records) ?? []),
        // A fault inside a subcircuit instance, with its whole path, so the instance's own
        // blocks are marked once it is opened (#401).
        ...instanceFaults(records, request.provenance),
      ],
    });

    if (result.ok) {
      this.lastRunResult = { requestId, result };
      // Only after a success (#186). Pruning first would let a run that then fails take the
      // last good result with it, which is the one moment the previous result matters most.
      this.pruneOldRuns(path.dirname(directory));
    }

    const wallMs = Date.now() - startedAt;
    this.showRunStatus(undefined);
    if (result.ok) {
      if (request.source !== undefined) this.lastRunSheet = request.source;
      this.runOutput.info(
        finishLine({
          wallMs,
          rows: result.rows,
          signals: result.signals.length,
          resultPath: result.besideResultPath ?? result.resultPath,
        }),
      );
      for (const measurement of result.measurements ?? []) {
        this.runOutput.info(measurementLine(measurement));
      }
    } else {
      this.runOutput.error(failLine(result.summary, wallMs));
      // #539: said where it is seen, and logged. A run that failed has no document fix to offer.
      this.reportRefusal(describeRefusal(null, result.summary), {
        message: [result.summary, result.detail].filter(Boolean).join("\n"),
        code: result.kind,
        ...(request.source === undefined ? {} : { sheet: vscode.Uri.parse(request.source).fsPath }),
      });
      // The panel, revealed. A `solver-not-found` is five lines naming where
      // it looked and the command that builds a binary; written to a channel
      // that is closed by default it would be invisible, which is the shape of
      // #130 and #170 both.
      this.revealRunOutput("error");
    }
    this.broadcast({ type: "gsim/runResult", requestId, result });
  }

  /**
   * Signal the child of a run in flight.
   *
   * `SIGTERM`, not `SIGKILL`, for the reason `solver-run.ts` gives: the
   * container's footer is written last, so a politely stopped run leaves a
   * file whose trailing magic is missing, which `samples-index.ts` reports as
   * truncated rather than as rubbish.
   */
  private cancelRun(requestId: string): void {
    const child = this.runningChildren.get(requestId);
    if (!child) {
      this.log.appendLine(`[run] nothing to cancel for ${requestId}`);
      return;
    }
    this.log.appendLine(`[run] stopping ${requestId}`);
    writeRunOutput(this.runOutput, [
      { source: "solver", severity: "warning", text: "stopped at the user's request" },
    ]);
    child.kill("SIGTERM");
  }

  /** Read the workspace's components and push them to every webview. */
  async publishSymbols(): Promise<void> {
    const symbols = await this.readSymbols();
    this.broadcast({ type: "gsim/userSymbols", metadata: symbols });
  }

  /**
   * Components currently on disk. Also used to seed a webview's init payload,
   * so the library has them before React mounts instead of popping in after.
   */
  async readSymbols(): Promise<unknown[]> {
    const workspace = symbolWorkspace();
    if (!workspace) {
      return [];
    }
    const { metadata, failures } = await loadSymbols(workspace);
    for (const failure of failures) {
      // Reported, never silently skipped: a component that vanishes with no
      // explanation is worse than one that is visibly broken.
      this.log.appendLine(`[symbols] ignoring ${SYMBOLS_DIR}/${failure.file}: ${failure.reason}`);
    }
    if (failures.length > 0) {
      void vscode.window.showWarningMessage(
        `${failures.length} component file(s) in ${SYMBOLS_DIR} could not be read. ` +
          "See Omni Schematics: Show Log.",
      );
    }
    return metadata;
  }

  handleCommonMessage(source: vscode.Webview, raw: unknown): boolean {
    if (!isHostBoundMessage(raw)) {
      return false;
    }
    const message = raw as HostBoundMessage;

    const sourceRole = this.roleOf(source);
    if (sourceRole) {
      this.onDidReceiveEmitter.fire({ role: sourceRole, message });
    }

    switch (message.type) {
      // --- user-authored components --------------------------------------
      case "gsim/saveSymbol":
        void this.persistSymbol(message.name, message.metadata);
        return true;

      case "gsim/readSource":
        void this.readSource(message.requestId, message.path, message.relativeTo);
        return true;

      case "gsim/openBlockSource":
        void this.openBlockSource(message.requestId, message);
        return true;

      case "gsim/readSamples":
        this.readSamples(message.requestId, message.request);
        return true;

      case "gsim/pickFile":
        void this.pickFile(message.requestId, message.label, message.relativeTo);
        return true;

      // --- in-app File buttons -> the workbench's own commands -----------
      // The webview's toolbar defers here instead of driving its own storage
      // adapter, because inside a Custom Editor VS Code owns the document
      // lifecycle. Dirty state is already live (every graph mutation posts
      // gsim/documentChanged, which fires onDidChangeCustomDocument), so
      // "Save" only has to trigger the same save the tab's own affordance
      // would. These target the *active* editor: the click that produced the
      // message necessarily came from the focused webview, and only the
      // schematic surface renders the File toolbar at all.
      case "gsim/newSchematic":
        void vscode.commands.executeCommand("omniSchematics.newSchematic");
        return true;
      case "gsim/openSchematic":
        void vscode.commands.executeCommand("omniSchematics.openSchematic");
        return true;
      case "gsim/saveDocument":
        void vscode.commands.executeCommand(
          message.as ? "workbench.action.files.saveAs" : "workbench.action.files.save",
        );
        return true;
      case "gsim/closeDocument":
        void vscode.commands.executeCommand("workbench.action.closeActiveEditor");
        return true;

      // --- cross-webview drag bridge -------------------------------------
      case "gsim/dragStart":
        this.broadcast(
          { type: "gsim/dragState", blockName: message.blockName, label: message.label },
          { exclude: source },
        );
        return true;
      case "gsim/dragEnd":
        this.broadcast({ type: "gsim/dragState", blockName: null }, { exclude: source });
        return true;

      // --- click-to-insert from the library sidebar ----------------------
      case "gsim/insertBlock":
        this.broadcast(
          { type: "gsim/insertBlock", blockName: message.blockName },
          { exclude: source, role: "schematic" },
        );
        return true;

      // --- running a simulation (#159) -----------------------------------
      // The webview compiled the netlist; this runs the solver on it. The
      // reply is broadcast rather than sent to `source`, for the same reason
      // every other answer here is: a Run started from the schematic should
      // still land if that webview was replaced while the solver was running.
      case "gsim/runSimulation":
        void this.runSimulationRequest(message.requestId, message.request);
        return true;
      case "gsim/cancelRun":
        this.cancelRun(message.requestId);
        return true;

      case "gsim/simulationFinished":
        this.lastSimId = message.simId;
        this.rememberSchematicPanel(source);
        this.broadcast(
          {
            type: "gsim/showSimulation",
            simId: message.simId,
          },
          { role: "waveform" },
        );
        return true;

      case "gsim/showWaveforms":
        this.rememberSchematicPanel(source);
        this.onShowWaveformsEmitter.fire();
        return true;

      // #502: a probe's traces go to the viewer as they are, without taking the tab from the
      // sheet the user is probing. A first probe opens the viewer and waits for it.
      case "gsim/plotSignals": {
        this.rememberSchematicPanel(source);
        const viewer = this.readyRoles.has("waveform") ? this.webviewFor("waveform") : null;
        if (viewer) {
          void viewer.postMessage({ type: "gsim/plotSignals", request: message.request });
        } else {
          this.pendingPlots.push(message.request);
          this.onShowWaveformsEmitter.fire();
        }
        return true;
      }

      case "gsim/saveExport":
        void this.saveExport(source, message.fileName, message.mime, message.base64);
        return true;

      // #531: a signal clicked in the viewer is shown on the sheet that ran, in that editor.
      case "gsim/locateSignal": {
        const panel = this.lastSchematicPanel;
        if (!panel) {
          void vscode.window.showInformationMessage(
            `Open the schematic that ran to see where ${message.signalName} is.`,
          );
          return true;
        }
        panel.reveal(panel.viewColumn, true);
        this.locatedSignals.push(message.signalName);
        void panel.webview.postMessage({
          type: "gsim/locateSignal",
          signalName: message.signalName,
        });
        return true;
      }

      // #503: a trace's Measure choice, added to the sheet that ran, in that editor.
      case "gsim/addMeasurement": {
        const panel = this.lastSchematicPanel;
        if (!panel) {
          void vscode.window.showInformationMessage(
            `Open the schematic that ran to measure ${message.signalName}.`,
          );
          return true;
        }
        panel.reveal(panel.viewColumn, false);
        this.measureRequests.push({ signalName: message.signalName, choice: message.choice });
        void panel.webview.postMessage({
          type: "gsim/addMeasurement",
          signalName: message.signalName,
          choice: message.choice,
          ...(message.from === undefined ? {} : { from: message.from }),
          ...(message.to === undefined ? {} : { to: message.to }),
        });
        return true;
      }

      case "gsim/log":
        this.log.appendLine(`[webview:${message.level}] ${message.message}`);
        return true;

      // #146. Also written to the log, because that is where someone debugging
      // looks -- but the notification is the point. The previous behaviour routed
      // this through `gsim/log` alone, so a schematic that failed to load left no
      // trace the user would ever see, and the editor's own "the schematic is
      // empty, add a component first" toast actively misled them: adding a block
      // and saving would have replaced their file with the empty one.
      case "gsim/documentUnreadable":
        this.log.appendLine(`[webview:error] document unreadable: ${message.reason}`);
        void vscode.window
          .showErrorMessage(
            "This schematic could not be read, so the editor is showing an empty canvas. " +
              `Your file has not been changed. ${message.reason}`,
            "Show Log",
          )
          .then((choice) => {
            if (choice === "Show Log") {
              this.log.show(true);
            }
          });
        return true;

      // #139. A separate channel from `this.log`: that one is the extension's
      // own diary -- what it resolved, what it spawned, what it refused -- and
      // a run's output is what the user asked for. Mixing a solver's results
      // into a lifecycle log makes both harder to read.
      case "gsim/output":
        writeRunOutput(this.runOutput, message.lines);
        return true;

      // #260. The one code-block failure that produces no run: `compile()` refused, so there
      // is no netlist, no `RunRequest` and no transcript for `report` to parse. A define whose
      // model parameter is missing is exactly this case, and decision 0009 makes it a refusal
      // on purpose -- a block compiled without that define would disagree with the circuit it
      // is wired into, and the run would report a confident wrong answer.
      case "gsim/compileFailed": {
        const folder = folderOf(message.source);
        const schematic =
          message.source === undefined ? undefined : vscode.Uri.parse(message.source);
        // Re-read rather than trusted: the record travelled over `postMessage` from a webview,
        // and `readDiagnostic` is the one reading of it in this repository. A record that does
        // not survive that reading is `null`, and then the message alone is published -- rule
        // 5, a malformed diagnostic cannot take down its reader.
        const diagnostic = readDiagnostic(message.diagnostic);
        this.problems?.reportCompileFailure(
          {
            workingDirectory: folder?.fsPath ?? process.cwd(),
            ...(schematic === undefined ? {} : { schematic }),
          },
          message.message,
          diagnostic,
        );
        // The same event marks the canvas (#256), rather than a second one that could drift
        // from it: a refusal the panel reports and the canvas does not is the drift this
        // avoids. Since #356 the blocks are the record's `where.blocks` -- what the compiler
        // says the refusal is about -- and not a list the webview recovered from the English
        // message. When the record names none, none is marked: contract rule 3, and the
        // reason the deleted regex was conservative in the first place.
        // #539: a notification with the fix and the place, and a line in the local log.
        this.reportRefusal(describeRefusal(diagnostic, message.message), {
          webview: source,
          message: [message.message, diagnostic?.hint].filter(Boolean).join("\n"),
          ...(schematic === undefined ? {} : { sheet: schematic.fsPath }),
          ...(diagnostic?.fields === undefined ? {} : { fields: diagnostic.fields }),
        });
        this.broadcast({
          type: "gsim/codeBlockFaults",
          blocks: diagnosticBlocks(diagnostic).map((id) => ({
            id,
            severity: diagnostic?.severity ?? ("error" as const),
          })),
        });
        return true;
      }

      // #256. The mark says which block; the panel says what is wrong. One answer, not two --
      // the webview must not grow its own copy of the Problems panel (Invariant 0).
      case "gsim/showProblems":
        void vscode.commands.executeCommand("workbench.actions.view.problems");
        return true;

      // #526: the editor's Output tab and its bottom-panel key, inside VS Code, are the window's
      // own channel and panel.
      case "gsim/showRunOutput":
        this.runOutput.show?.(true);
        return true;

      case "gsim/togglePanel":
        void vscode.commands.executeCommand("workbench.action.togglePanel");
        return true;

      case "gsim/ready":
        this.readyRoles.add(message.role);
        // The first schematic of a session brings the run channel forward (#525). On its ready,
        // not when the editor is resolved: a reveal asked for while the window is still being
        // restored is dropped by the workbench without a word.
        if (message.role === "schematic") this.revealRunOutput("open");
        this.onDidWebviewReadyEmitter.fire(message.role);
        if (message.role === "waveform" && this.lastSimId) {
          void source.postMessage({
            type: "gsim/showSimulation",
            simId: this.lastSimId,
          });
        }
        // A viewer opened after a run still has a run to show (#157). The
        // result names the container it wrote, and the container is
        // self-describing, so this is the whole of what the panel needs.
        if (message.role === "waveform" && this.lastRunResult) {
          void source.postMessage({ type: "gsim/runResult", ...this.lastRunResult });
        }
        // After the run it plots into: the viewer waits for that run's samples before it plots.
        if (message.role === "waveform") {
          for (const request of this.pendingPlots.splice(0)) {
            void source.postMessage({ type: "gsim/plotSignals", request });
          }
        }
        return true;

      // Replies to integration probes are consumed by whoever awaits them via
      // onDidReceive; nothing in the product reacts to them.
      case "gsim/test/report":
        return true;

      default:
        return false;
    }
  }

  private roleOf(webview: vscode.Webview): WebviewRole | null {
    for (const entry of this.webviews) {
      if (entry.webview === webview) {
        return entry.role;
      }
    }
    return null;
  }

  dispose(): void {
    // #208: a run still going when the window closes is stopped, not left writing into a run
    // directory for a window that is gone.
    const stopped = stopRunningSolvers(this.runningChildren);
    if (stopped > 0) {
      this.log.appendLine(`[run] window closing: stopped ${stopped} solver(s) still running`);
    }
    for (const disposable of this.disposables) {
      disposable.dispose();
    }
    this.webviews.clear();
  }
}
