/**
 * What the plot toolbar's buttons and keys do (#528), as functions of the store.
 *
 * One toolbar per figure. It acts on the figure's selected axes, or on all of them when none
 * of its axes is selected. With time linked (the default) a time change on one axes reaches the
 * others through the figure's coupling group, as a wheel zoom always has.
 */
import { useWaveformStore } from "../store/waveform";
import { dataExtents, valueExtents } from "./axes-config";
import { canGoBack, canGoForward, goBack, goForward, settleNow } from "./view-history";

/** The axes a figure's toolbar acts on: its selected one, else every one it has. */
export function targetAxes(figureId: string): string[] {
  const state = useWaveformStore.getState();
  const figure = state.figures.get(figureId);
  if (!figure) return [];
  const active = state.activeAxesId;
  if (active && figure.axesIds.includes(active)) return [active];
  return figure.axesIds.filter((id) => state.axes.has(id));
}

function fitTimeOf(axesId: string): void {
  const state = useWaveformStore.getState();
  const axes = state.axes.get(axesId);
  if (!axes) return;
  const extent = dataExtents(axes.signals, state.signalCache);
  if (extent) state.setAxesZoom(axesId, extent[0], extent[1]);
}

function fitValueOf(axesId: string): void {
  const state = useWaveformStore.getState();
  const axes = state.axes.get(axesId);
  if (!axes) return;
  const extent = valueExtents(axes.signals, state.signalCache, axes.xMin, axes.xMax);
  if (extent) state.setAxesYZoom(axesId, extent[0], extent[1]);
}

/** Home: the whole run, start to end, every signal autoscaled. */
export function home(ids: readonly string[]): void {
  for (const id of ids) {
    settleNow(id);
    fitTimeOf(id);
    fitValueOf(id);
  }
}

export function fitTime(ids: readonly string[]): void {
  for (const id of ids) {
    settleNow(id);
    fitTimeOf(id);
  }
}

export function fitValue(ids: readonly string[]): void {
  for (const id of ids) {
    settleNow(id);
    fitValueOf(id);
  }
}

/**
 * Zoom time by `factor` about the middle of the view: 0.5 is in (half the span), 2 is out.
 *
 * Out is clamped to the run, so it ends at the full extent rather than past it; in works from
 * any view, the full extent included. Neither leaves the user stranded.
 */
export function zoomTime(ids: readonly string[], factor: number): void {
  const state = useWaveformStore.getState();
  for (const id of ids) {
    const axes = state.axes.get(id);
    if (!axes) continue;
    const extent = dataExtents(axes.signals, state.signalCache);
    const lo = axes.xMin ?? extent?.[0];
    const hi = axes.xMax ?? extent?.[1];
    if (lo === undefined || hi === undefined || !(hi > lo)) continue;
    const mid = (lo + hi) / 2;
    const half = ((hi - lo) / 2) * factor;
    let nextLo = mid - half;
    let nextHi = mid + half;
    if (extent) {
      const width = Math.min(nextHi - nextLo, extent[1] - extent[0]);
      nextLo = Math.max(extent[0], Math.min(nextLo, extent[1] - width));
      nextHi = nextLo + width;
    }
    settleNow(id);
    if (nextHi > nextLo) useWaveformStore.getState().setAxesZoom(id, nextLo, nextHi);
  }
}

export type DragMode = "box" | "pan";

/** The figure's drag mode, read off its axes: pan when every target pans. */
export function dragModeOf(ids: readonly string[]): DragMode {
  const axes = useWaveformStore.getState().axes;
  return ids.length > 0 && ids.every((id) => axes.get(id)?.panMode === true) ? "pan" : "box";
}

export function setDragMode(figureId: string, mode: DragMode): void {
  // Every axes of the figure: a mode that changed with the selection would surprise.
  const state = useWaveformStore.getState();
  for (const id of state.figures.get(figureId)?.axesIds ?? []) {
    state.setAxesPanMode(id, mode === "pan");
  }
}

/** Whether the targets show cursors A and B. */
export function cursorsShown(ids: readonly string[]): boolean {
  const axes = useWaveformStore.getState().axes;
  return (
    ids.length > 0 &&
    ids.every((id) => axes.get(id)?.cursorA !== undefined && axes.get(id)?.cursorB !== undefined)
  );
}

/**
 * Cursors on: A and B at a third and two thirds of the view, and the measurement strip measures
 * between them, with Δt, 1/Δt and ΔV. Off: both go and the strip measures the view again.
 */
export function toggleCursors(ids: readonly string[]): void {
  const on = !cursorsShown(ids);
  const state = useWaveformStore.getState();
  for (const id of ids) {
    const axes = state.axes.get(id);
    if (!axes) continue;
    if (!on) {
      state.clearAxesCursors(id);
      state.setAxesMeasureMode(id, "view");
      continue;
    }
    const extent = dataExtents(axes.signals, state.signalCache);
    const lo = axes.xMin ?? extent?.[0];
    const hi = axes.xMax ?? extent?.[1];
    if (lo === undefined || hi === undefined) continue;
    state.setAxesCursor(id, "A", lo + (hi - lo) / 3);
    state.setAxesCursor(id, "B", lo + ((hi - lo) * 2) / 3);
    state.setAxesMeasureMode(id, "cursors");
  }
}

export function back(ids: readonly string[]): void {
  for (const id of ids) goBack(id);
}

export function forward(ids: readonly string[]): void {
  for (const id of ids) goForward(id);
}

export function canBack(ids: readonly string[]): boolean {
  return ids.some(canGoBack);
}

export function canForward(ids: readonly string[]): boolean {
  return ids.some(canGoForward);
}

export function toggleFigure(
  figureId: string,
  option: "showGrid" | "showMarkers" | "timeLinked",
): void {
  const state = useWaveformStore.getState();
  const figure = state.figures.get(figureId);
  if (!figure) return;
  const current = option === "showMarkers" ? figure.showMarkers === true : figure[option] !== false;
  state.setFigureOption(figureId, option, !current);
}

/** The toolbar's keys, by `KeyboardEvent.key` (and Alt where it says so). */
export type PlotCommand =
  | "home"
  | "back"
  | "forward"
  | "pan"
  | "box"
  | "zoom-in"
  | "zoom-out"
  | "fit-time"
  | "fit-value"
  | "cursors"
  | "markers"
  | "grid"
  | "link-time";

export function commandForKey(event: {
  key: string;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
}): PlotCommand | null {
  if (event.ctrlKey || event.metaKey) return null;
  if (event.altKey) {
    if (event.key === "ArrowLeft") return "back";
    if (event.key === "ArrowRight") return "forward";
    return null;
  }
  switch (event.key) {
    case "h":
    case "H":
      return "home";
    case "Backspace":
      return "back";
    case "p":
    case "P":
      return "pan";
    case "z":
    case "Z":
      return "box";
    case "+":
    case "=":
      return "zoom-in";
    case "-":
    case "_":
      return "zoom-out";
    case "x":
    case "X":
      return "fit-time";
    case "y":
    case "Y":
      return "fit-value";
    case "c":
    case "C":
      return "cursors";
    case "m":
    case "M":
      return "markers";
    case "g":
    case "G":
      return "grid";
    case "l":
    case "L":
      return "link-time";
    default:
      return null;
  }
}

export function runCommand(figureId: string, command: PlotCommand): void {
  const ids = targetAxes(figureId);
  switch (command) {
    case "home":
      home(ids);
      return;
    case "back":
      back(ids);
      return;
    case "forward":
      forward(ids);
      return;
    case "pan":
      setDragMode(figureId, dragModeOf(ids) === "pan" ? "box" : "pan");
      return;
    case "box":
      setDragMode(figureId, "box");
      return;
    case "zoom-in":
      zoomTime(ids, 0.5);
      return;
    case "zoom-out":
      zoomTime(ids, 2);
      return;
    case "fit-time":
      fitTime(ids);
      return;
    case "fit-value":
      fitValue(ids);
      return;
    case "cursors":
      toggleCursors(ids);
      return;
    case "markers":
      toggleFigure(figureId, "showMarkers");
      return;
    case "grid":
      toggleFigure(figureId, "showGrid");
      return;
    case "link-time":
      toggleFigure(figureId, "timeLinked");
      return;
  }
}
