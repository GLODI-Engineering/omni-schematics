/**
 * Take the plot to the instant a finding names (#357).
 *
 * Two halves, for the two shapes this editor has:
 *
 *   - **in the viewer** — `seekWaveformTo` puts cursor A on the instant, on
 *     every time axes, and widens the view when the instant is outside it. The
 *     cursor rather than a one-off highlight: it is the thing the measurement
 *     bar already reads, so landing on an event leaves the user holding the
 *     tool they would reach for next.
 *   - **from wherever the finding was clicked** — `requestSeekToEvent`, which
 *     in VS Code posts to the host because the Problems tab and the plot are
 *     two different webviews, and in the browser build does it directly and
 *     brings the viewer's tab forward. The same split, and for the same
 *     reason, as `locate-request.ts` next door.
 */
import { useIpcStore } from "../store/ipc";
import { useWaveformStore } from "../store/waveform";

/**
 * How much of the run to show around an instant when it is off-screen, as a
 * fraction of the width currently in view.
 *
 * Centred on the instant and keeping the user's zoom, rather than fitting the
 * whole run: somebody looking at 2 µs of a 20 ms run has chosen that scale,
 * and answering their click by zooming out to the whole run throws it away.
 */
const MARGIN = 0.5;

/** True when `time` is already comfortably inside `[min, max]`. */
function inView(time: number, min: number | undefined, max: number | undefined): boolean {
  if (min === undefined || max === undefined) return true; // Auto-ranged: the run is all in view.
  return time >= min && time <= max;
}

/**
 * Put the cursor at `time` on every time axes, and bring it into view.
 *
 * Returns how many axes were moved, so a caller can tell "there was no plot to
 * seek" from "it was seeked" rather than guessing from silence.
 */
export function seekWaveformTo(time: number): number {
  if (!Number.isFinite(time)) return 0;
  const store = useWaveformStore.getState();
  let moved = 0;

  for (const axes of store.axes.values()) {
    // An xy or Bode axes has no time on its x: a cursor placed at `time` there
    // would be at a frequency or a voltage that happens to share the number.
    if (axes.mode !== "time") continue;
    store.setAxesCursor(axes.id, "A", time);
    if (!inView(time, axes.xMin, axes.xMax)) {
      const width = (axes.xMax as number) - (axes.xMin as number);
      const half = (Number.isFinite(width) && width > 0 ? width : Math.abs(time) || 1) * MARGIN;
      store.setAxesZoom(axes.id, time - half, time + half);
    }
    moved += 1;
  }
  return moved;
}

/**
 * Take the plot to `time`, from the findings list the user clicked in.
 *
 * Only the editor's own shell reaches this: inside VS Code the findings are in
 * VS Code's Problems panel, which has no control a webview can put there, and
 * the webview renders no Problems surface of its own (`hasOwnBottomPanel` is
 * `!isVsCodeHost()`). Carrying the click across to the viewer webview would be
 * machinery with nothing to call it, so the plot and the list are one page
 * here and the seek is a function call.
 *
 * Inside VS Code the way in is `RunFindingsStrip`, in the viewer itself, which
 * calls `seekWaveformTo` directly because it is on the page the plot is on
 * (#630). Still no message crosses between the two webviews.
 */
export function requestSeekToEvent(time: number): void {
  if (!Number.isFinite(time)) return;
  // One page, two tabs: seek first, then show the tab the plot is on, so the
  // viewer is already at the instant when it comes forward.
  seekWaveformTo(time);
  useIpcStore.getState().setActiveEditorTab("core.waveform");
}
