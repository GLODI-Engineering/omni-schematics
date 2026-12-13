/**
 * Custom Editor Provider for `*.gsim_sch`.
 *
 * Double-clicking a `.gsim_sch` file in the Explorer opens the schematic canvas
 * (`apps/frontend/src/canvas/**`) in a `WebviewPanel`, with a real document
 * lifecycle: VS Code owns dirty state, Save / Save As, Revert and hot-exit
 * backups through this provider.
 *
 * ## Content change vs. edit events
 *
 * We fire `CustomDocumentContentChangeEvent`, not `CustomDocumentEditEvent`.
 * The canvas already has its own undo stack (`canvas/undo.ts`, bound to Ctrl+Z
 * by `canvas/KeymapProvider`), and the VS Code API explicitly says an editor
 * that cannot use the workbench undo/redo stack must fire content-change
 * events instead — mixing the two would make a single Ctrl+Z undo twice.
 */
import * as vscode from "vscode";

import { buildRootFor } from "./build-root";
import { DIAGNOSTIC_SOURCE } from "./code-diagnostics";
import {
  type EditorProblem,
  SHOW_EDITOR_TAB_SETTING,
  producerOf,
  readEditorProblems,
} from "./editor-problems";
import type { GsimHost } from "./host";
import { renderWebview } from "./webview-content";

export const SCHEMATIC_VIEW_TYPE = "omniSchematics.schematic";

class SchematicDocument implements vscode.CustomDocument {
  /** Latest text the webview reported; what Save writes out. */
  text: string;

  constructor(
    readonly uri: vscode.Uri,
    initialText: string,
  ) {
    this.text = initialText;
  }

  dispose(): void {
    /* no owned resources beyond the webview, which VS Code disposes */
  }
}

async function readText(uri: vscode.Uri): Promise<string> {
  try {
    const bytes = await vscode.workspace.fs.readFile(uri);
    return new TextDecoder().decode(bytes);
  } catch {
    // A brand-new / untitled schematic: let the frontend start from its
    // default empty model.
    return "";
  }
}

/** Whether the webview shows its own Problems tab. Shown unless the user turned it off. */
function showProblemsTab(): boolean {
  return (
    vscode.workspace.getConfiguration("omniSchematics").get<boolean>(SHOW_EDITOR_TAB_SETTING) ??
    true
  );
}

/**
 * One finding on the `.gsim_sch`. Line 0: the sheet is JSON whose lines are no place a user
 * reads, and the entry's job is to be counted and to open the sheet.
 */
function toDiagnostic(problem: EditorProblem): vscode.Diagnostic {
  const severity =
    problem.severity === "warning"
      ? vscode.DiagnosticSeverity.Warning
      : problem.severity === "info"
        ? vscode.DiagnosticSeverity.Information
        : vscode.DiagnosticSeverity.Error;
  const diagnostic = new vscode.Diagnostic(new vscode.Range(0, 0, 0, 0), problem.message, severity);
  diagnostic.source = DIAGNOSTIC_SOURCE;
  const code = producerOf(problem.id);
  if (code !== "") diagnostic.code = code;
  return diagnostic;
}

export class SchematicEditorProvider implements vscode.CustomEditorProvider<SchematicDocument> {
  private readonly onDidChangeEmitter = new vscode.EventEmitter<
    vscode.CustomDocumentContentChangeEvent<SchematicDocument>
  >();
  readonly onDidChangeCustomDocument = this.onDidChangeEmitter.event;

  /** Live panels per document uri, so revert can push to all of them. */
  private readonly panels = new Map<string, Set<vscode.WebviewPanel>>();

  /**
   * What each open sheet's webview found wrong with it (#409), on the `.gsim_sch`.
   *
   * Its own collection rather than `CodeProblems`'s, because the two have different lifetimes:
   * a run clears the run's findings when it starts, and a broken wire is still broken after a
   * run. Cleared for a sheet when its last panel closes, as a squiggle with no editor to fix it
   * in would outlive what it describes.
   */
  private readonly editorProblems = vscode.languages.createDiagnosticCollection(
    `${DIAGNOSTIC_SOURCE} editor`,
  );

  /** A setting change reaches every open editor without a reopen (#409). */
  private readonly settingsWatch = vscode.workspace.onDidChangeConfiguration((event) => {
    if (!event.affectsConfiguration(`omniSchematics.${SHOW_EDITOR_TAB_SETTING}`)) return;
    this.host.broadcast(
      { type: "gsim/settings", showProblemsTab: showProblemsTab() },
      { role: "schematic" },
    );
  });

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly host: GsimHost,
  ) {}

  async openCustomDocument(
    uri: vscode.Uri,
    openContext: vscode.CustomDocumentOpenContext,
  ): Promise<SchematicDocument> {
    // Hot-exit restore: prefer the backup over the on-disk file.
    const source = openContext.backupId ? vscode.Uri.parse(openContext.backupId) : uri;
    const text = openContext.untitledDocumentData
      ? new TextDecoder().decode(openContext.untitledDocumentData)
      : await readText(source);
    return new SchematicDocument(uri, text);
  }

  async resolveCustomEditor(
    document: SchematicDocument,
    panel: vscode.WebviewPanel,
  ): Promise<void> {
    const key = document.uri.toString();
    const set = this.panels.get(key) ?? new Set<vscode.WebviewPanel>();
    set.add(panel);
    this.panels.set(key, set);

    const registration = this.host.register("schematic", panel.webview, panel);
    panel.onDidDispose(() => {
      registration.dispose();
      set.delete(panel);
      if (set.size === 0) {
        this.panels.delete(key);
        this.editorProblems.delete(document.uri);
      }
    });

    panel.webview.onDidReceiveMessage((message: unknown) => {
      if (this.host.handleCommonMessage(panel.webview, message)) {
        return;
      }
      const typed = message as { type?: string; text?: string; problems?: unknown };
      if (typed?.type === "gsim/editorProblems") {
        this.editorProblems.set(document.uri, readEditorProblems(typed.problems).map(toDiagnostic));
        return;
      }
      if (typed?.type === "gsim/documentChanged" && typeof typed.text === "string") {
        document.text = typed.text;
        this.onDidChangeEmitter.fire({ document });
      }
    });

    await renderWebview(
      this.extensionUri,
      panel.webview,
      {
        role: "schematic",
        userSymbols: await this.host.readSymbols(),
        documentUri: document.uri.toString(),
        documentText: document.text,
        showProblemsTab: showProblemsTab(),
        buildRoot: buildRootFor(document.uri.fsPath, workspaceFolderOf(document.uri)),
      },
      this.host.log,
    );
  }

  async saveCustomDocument(document: SchematicDocument): Promise<void> {
    await this.writeTo(document, document.uri);
  }

  async saveCustomDocumentAs(document: SchematicDocument, destination: vscode.Uri): Promise<void> {
    await this.writeTo(document, destination);
  }

  async revertCustomDocument(document: SchematicDocument): Promise<void> {
    const text = await readText(document.uri);
    document.text = text;
    for (const panel of this.panels.get(document.uri.toString()) ?? []) {
      await panel.webview.postMessage({ type: "gsim/setDocument", text });
    }
  }

  async backupCustomDocument(
    document: SchematicDocument,
    context: vscode.CustomDocumentBackupContext,
  ): Promise<vscode.CustomDocumentBackup> {
    await this.writeTo(document, context.destination);
    return {
      id: context.destination.toString(),
      delete: async () => {
        try {
          await vscode.workspace.fs.delete(context.destination);
        } catch {
          /* already gone */
        }
      },
    };
  }

  private async writeTo(document: SchematicDocument, target: vscode.Uri): Promise<void> {
    await vscode.workspace.fs.writeFile(target, new TextEncoder().encode(document.text));
  }

  dispose(): void {
    this.onDidChangeEmitter.dispose();
    this.editorProblems.dispose();
    this.settingsWatch.dispose();
    this.panels.clear();
  }
}

/** The workspace folder holding `uri`, as `buildRootFor` takes it; none outside every folder. */
function workspaceFolderOf(uri: vscode.Uri): { name: string; fsPath: string } | undefined {
  const folder = vscode.workspace.getWorkspaceFolder(uri);
  return folder ? { name: folder.name, fsPath: folder.uri.fsPath } : undefined;
}
