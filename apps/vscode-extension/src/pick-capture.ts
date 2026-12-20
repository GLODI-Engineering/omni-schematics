/**
 * What to ask the file dialog for, when a `path` parameter wants a file (#107).
 *
 * Separated from `host.ts` because that module imports `vscode` and so cannot be
 * unit tested outside the Electron harness, while every decision this message
 * involves -- where the dialog opens, what the button says, what a cancellation
 * means -- is a decision worth a test. `host.ts` keeps only the two lines that
 * call VS Code.
 *
 * No file filters, deliberately. `path` is a parameter *type*, not a statement
 * about a format: today the only component that uses it reads a classic CSV
 * capture, and the next one may want a `.so` or a `.py`. A filter that guessed
 * CSV for all of them would hide the file somebody came to pick. If filtering is
 * wanted later, the catalogue is where it belongs -- a param saying which kinds
 * of file it accepts -- not a list in the editor keyed by component name, which
 * is the drift #107 exists to avoid.
 */

/** The dialog options, in the shape `vscode.window.showOpenDialog` takes. */
export interface OpenDialogAsk {
  canSelectMany: false;
  canSelectFolders: false;
  canSelectFiles: true;
  openLabel: string;
  title: string;
  /** Where the dialog opens. Absent when nothing sensible is known. */
  defaultUri?: string;
}

/**
 * Build the ask.
 *
 * `label` is the parameter's label as the inspector shows it. It goes in the
 * title rather than in the button, because the button is the verb and because a
 * dialog's title is what a screen reader announces when it opens -- "Choose the
 * file for File" is clumsy, "File" alone says nothing about which field asked.
 *
 * `sheetFolder` is the directory of the schematic being edited, which is where a
 * capture usually sits. When there is none -- an untitled sheet -- the dialog
 * opens wherever VS Code would open it, which is better than guessing the
 * workspace root for a document that may not be in it.
 */
export function openDialogAsk(label: string, sheetFolder?: string): OpenDialogAsk {
  const named = label.trim();
  return {
    canSelectMany: false,
    canSelectFolders: false,
    canSelectFiles: true,
    openLabel: "Use this file",
    // "Choose a file for File" is what the plain form gives for the one
    // component that uses `path` today, whose parameter the engine labels
    // `File`. The field is named by a word, not by a component, so this is a
    // repetition to drop rather than a case to special-case: every other label
    // ("Library", "Script", "Capture") reads correctly in the long form.
    title:
      named === "" || named.toLowerCase() === "file"
        ? "Choose a file"
        : `Choose a file for ${named}`,
    ...(sheetFolder !== undefined && sheetFolder !== "" ? { defaultUri: sheetFolder } : {}),
  };
}

/**
 * What to send back, given what the dialog returned.
 *
 * `null` for a cancellation, and `null` for the empty selection a dialog can
 * return in place of `undefined`. The webview treats both the same way: leave
 * the field alone. A cancelled dialog that cleared a typed path would lose work
 * for a user who only wanted to look.
 */
export function pickedPath(
  chosen: readonly { fsPath: string }[] | undefined | null,
): string | null {
  const first = chosen?.[0];
  if (first === undefined) return null;
  return first.fsPath === "" ? null : first.fsPath;
}
