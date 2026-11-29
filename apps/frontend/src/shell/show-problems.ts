/**
 * Ask the host to reveal VS Code's Problems panel (#256).
 *
 * The mark on a block says *which block*; the panel says *what is wrong*. Clicking reveals the
 * real panel rather than opening anything itself, so there is one answer to "what is wrong
 * here" and not two — the webview must not grow its own copy of the Problems panel
 * (Invariant 0).
 */
import { isVsCodeHost, postToHost } from "../ipc/vscode-host";

export function showProblems(): void {
  if (!isVsCodeHost()) {
    return;
  }
  postToHost({ type: "gsim/showProblems" });
}
