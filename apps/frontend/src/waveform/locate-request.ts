/**
 * Ask for one of the run's signals to be shown on the schematic (#531, click-to-locate).
 *
 * Inside VS Code the viewer is its own webview and the sheet is in another editor, so the request
 * goes through the host, which forwards it to the editor of the sheet that ran. In the browser
 * build both are tabs of one page: the sheet is asked directly and its tab brought forward. Loaded
 * on demand so the viewer's own bundle does not carry the compiler.
 */
import { getWebviewInit, isVsCodeHost, postToHost } from "../ipc/vscode-host";
import { useIpcStore } from "../store/ipc";

export function requestLocate(signalName: string): void {
  if (isVsCodeHost() && getWebviewInit()) {
    postToHost({ type: "gsim/locateSignal", signalName });
    return;
  }
  // The viewer and the sheet are tabs of one editor area here: show the sheet, then the signal.
  void import("../results/locate-on-sheet").then(async ({ locateSignalOnSheet }) => {
    if (await locateSignalOnSheet(signalName)) {
      useIpcStore.getState().setActiveEditorTab("core.schematic");
    }
  });
}
