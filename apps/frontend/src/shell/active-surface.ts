import { getWebviewInit } from "../ipc/vscode-host";
import { useIpcStore } from "../store";

/**
 * Which editor tab is actually being rendered — the single answer, read by everyone (#343).
 *
 * VS Code supplies the tab strip, so a schematic webview must not move its own surface: the
 * shell pins what it draws to `core.schematic` when hosted and ignores `activeEditorTabId`.
 *
 * The toolbar did not do that. It read `activeEditorTabId` directly, so the two disagreed
 * whenever anything moved the id — `File > Import SPICE netlist…`, reopening a recent netlist,
 * or `Ctrl+Shift+Tab` cycling the tabs, which is one of the chords the extension forwards. The
 * schematic stayed on screen and its tools silently went away, with nothing to bring them back.
 *
 * Two places deciding the same thing is the defect; one function both call is the fix. Anything
 * that needs to know which surface is live asks here, and `active-surface.test.tsx` fails if a
 * second place starts working it out for itself.
 *
 * Note it is deliberately *not* about runs. A run that plots never reaches
 * `setActiveEditorTab("core.waveform")` when hosted — `plotRunResult` posts `gsim/showWaveforms`
 * and returns, because the chart belongs to a separate panel — so the toolbar was never lost to
 * a simulation, and `run.mjs` records that it is not.
 */
export function surfaceIdFor(activeEditorTabId: string): string {
  return getWebviewInit() !== null ? "core.schematic" : activeEditorTabId;
}

/** The hook form, for components that should re-render when the id moves. */
export function useSurfaceId(): string {
  const activeEditorTabId = useIpcStore((state) => state.activeEditorTabId);
  return surfaceIdFor(activeEditorTabId);
}
