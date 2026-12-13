/**
 * Where the editor's bottom-panel content lives, by host (#526).
 *
 * In the browser the editor draws its own bottom panel (`BottomPanel.tsx`): an Output tab with
 * the run log and a Problems tab. Inside VS Code that duplicated the window's own panel and took
 * height from the drawing, so there the editor draws none, and each tab is the place VS Code
 * already has for it:
 *
 *  - **Output** is the Omni Schematics output channel, where every run writes its life (#525);
 *  - **Problems** is VS Code's Problems panel, which every finding the webview makes is already
 *    forwarded to (#409).
 *
 * The switch is the host, not a setting: a webview inside VS Code never renders the panel.
 */
import { isVsCodeHost, postToHost } from "../ipc/vscode-host";
import { useUiStore } from "../store";

/** Whether this host draws the editor's own bottom panel: everywhere but inside VS Code. */
export function hasOwnBottomPanel(): boolean {
  return !isVsCodeHost();
}

/** Show a former bottom tab where it lives in this host. */
export function revealBottomSurface(id: "core.output" | "core.problems"): void {
  if (isVsCodeHost()) {
    postToHost({ type: id === "core.problems" ? "gsim/showProblems" : "gsim/showRunOutput" });
    return;
  }
  useUiStore.getState().focusBottomTab(id);
}

/** The bottom-panel key: the editor's own panel, or VS Code's. */
export function toggleBottomSurface(): void {
  if (isVsCodeHost()) {
    postToHost({ type: "gsim/togglePanel" });
    return;
  }
  useUiStore.getState().toggleBottomPanel();
}
