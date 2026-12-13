/**
 * Ask for one of the run's signals to be measured (#503): a trace or a signal row right-clicked
 * in the viewer, and a Measure choice picked.
 *
 * The measurement belongs to the sheet that ran. Inside VS Code the viewer is its own webview, so
 * the request goes through the host to that sheet's editor, which adds the row and opens its
 * Measurements panel. In the browser build both are tabs of one page: the row is added directly
 * and the sheet's tab brought forward. Loaded on demand, as `locate-request` is.
 */
import { getWebviewInit, isVsCodeHost, postToHost } from "../ipc/vscode-host";
import type { MeasureWindow, QuickMeasure } from "../simulation/quick-measure-choices";

export { QUICK_MEASURES as MEASURE_CHOICES } from "../simulation/quick-measure-choices";
import { useIpcStore } from "../store/ipc";

export function requestMeasure(
  choice: QuickMeasure["id"],
  signalName: string,
  window: MeasureWindow = {},
): void {
  if (isVsCodeHost() && getWebviewInit()) {
    postToHost({ type: "gsim/addMeasurement", signalName, choice, ...window });
    return;
  }
  void import("../simulation/quick-measure").then(({ addQuickMeasurement }) => {
    addQuickMeasurement(choice, signalName, window);
    useIpcStore.getState().setActiveEditorTab("core.schematic");
  });
}

/** Six significant figures: a zoom's edges are pixels turned into seconds, not exact times. */
const round = (value: number) => Number(value.toPrecision(6));

/**
 * The window an axes is zoomed to, for a measurement of one of its traces; empty when the axes
 * shows the whole run, so the row measures the whole run as an open window says.
 */
export function zoomedWindow(
  axes:
    | { xMin?: number; xMax?: number; signals: readonly { simId: string; signalName: string }[] }
    | undefined,
  signalCache: ReadonlyMap<string, { time: ArrayLike<number> }>,
): MeasureWindow {
  if (!axes || axes.xMin === undefined || axes.xMax === undefined) return {};
  let first = Number.POSITIVE_INFINITY;
  let last = Number.NEGATIVE_INFINITY;
  for (const ref of axes.signals) {
    const time = signalCache.get(`${ref.simId}::${ref.signalName}`)?.time;
    if (!time || time.length === 0) continue;
    first = Math.min(first, time[0] as number);
    last = Math.max(last, time[time.length - 1] as number);
  }
  if (!Number.isFinite(first) || !Number.isFinite(last) || last <= first) return {};
  const slack = (last - first) * 1e-3;
  const window: MeasureWindow = {};
  if (axes.xMin > first + slack) window.from = round(axes.xMin);
  if (axes.xMax < last - slack) window.to = round(axes.xMax);
  return window;
}
