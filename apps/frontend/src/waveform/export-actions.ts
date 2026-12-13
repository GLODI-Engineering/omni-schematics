/**
 * The figure exports (#535), shared by the right-click menu and the plot toolbar's Export button.
 *
 * Inside VS Code a webview cannot download, so a file goes to the host, which asks where to save
 * it through VS Code's save dialog (the sheet's folder, `<sheet>-<figure>.png`). In the browser
 * it is an ordinary download.
 */
import { getWebviewInit, isVsCodeHost, postToHost } from "../ipc/vscode-host";
import { exactSamples } from "../results/container-plot";
import { useToastStore } from "../store/toast";
import { useWaveformStore } from "../store/waveform";
import { _buildMinimalPdf, triggerDownload } from "./export";
import { toCsv } from "./export-data";
import { sanitize } from "./export-subjects";
import {
  DARK_THEME,
  LIGHT_THEME,
  buildFigureScene,
  sceneToCanvas,
  sceneToSvg,
} from "./figure-scene";
import type { WaveformSignal } from "./types";

export type ImageFormat = "png" | "svg" | "pdf";

export interface ImageExport {
  format: ImageFormat;
  /** Device pixels per figure pixel, for PNG: 1, 2 or 3. */
  scale?: number;
  dark?: boolean;
}

const DEFAULT_SIZE = { width: 1200, height: 800 };

/** The figure's size as drawn now, so the file looks like the screen; a default when hidden. */
export function figureSize(): { width: number; height: number } {
  const grid = document.querySelector<HTMLElement>(".figure-manager .figure-grid");
  const box = grid?.getBoundingClientRect();
  if (!box || box.width < 50 || box.height < 50) return DEFAULT_SIZE;
  // The title the export adds on top.
  return { width: Math.round(box.width), height: Math.round(box.height) + 32 };
}

function toast(message: string, kind: "info" | "error" = "info"): void {
  useToastStore.getState().pushToast(message, kind === "error" ? 8000 : 3500);
}

function base64Of(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/**
 * Save `bytes` as `fileName`. Inside VS Code the host asks where, defaulting to the sheet's
 * folder and putting the sheet's name in front; elsewhere the browser downloads it.
 */
export function saveBytes(bytes: Uint8Array, fileName: string, mime: string): void {
  if (isVsCodeHost() && getWebviewInit()) {
    postToHost({ type: "gsim/saveExport", fileName, mime, base64: base64Of(bytes) });
    return;
  }
  triggerDownload(new Blob([bytes as BlobPart], { type: mime }), fileName);
}

function canvasBytes(canvas: HTMLCanvasElement, mime: string, quality?: number): Uint8Array {
  const url = canvas.toDataURL(mime, quality);
  const binary = atob(url.split(",")[1] ?? "");
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

/** The figure as file bytes, with its file name. Throws a sentence when it cannot. */
export function renderFigure(
  figureId: string,
  options: ImageExport,
  size = figureSize(),
): { bytes: Uint8Array; fileName: string; mime: string } {
  const state = useWaveformStore.getState();
  const scene = buildFigureScene(state, figureId, size.width, size.height);
  const theme = options.dark ? DARK_THEME : LIGHT_THEME;
  const base = sanitize(scene.title) || "figure";
  if (options.format === "svg") {
    return {
      bytes: new TextEncoder().encode(sceneToSvg(scene, theme)),
      fileName: `${base}.svg`,
      mime: "image/svg+xml",
    };
  }
  const scale = options.format === "pdf" ? 2 : Math.max(1, Math.min(3, options.scale ?? 1));
  const canvas = sceneToCanvas(scene, theme, scale);
  if (options.format === "pdf") {
    // One page the figure's size at 96 figure pixels to the inch, drawn at twice that.
    const jpeg = canvasBytes(canvas, "image/jpeg", 0.95);
    return {
      bytes: _buildMinimalPdf(jpeg, canvas.width, canvas.height, 96 * scale),
      fileName: `${base}.pdf`,
      mime: "application/pdf",
    };
  }
  return {
    bytes: canvasBytes(canvas, "image/png"),
    fileName: scale === 1 ? `${base}.png` : `${base}@${scale}x.png`,
    mime: "image/png",
  };
}

export function exportFigure(figureId: string, options: ImageExport): void {
  try {
    const { bytes, fileName, mime } = renderFigure(figureId, options);
    saveBytes(bytes, fileName, mime);
  } catch (error) {
    toast(error instanceof Error ? error.message : String(error), "error");
  }
}

/** The figure as a PNG on the clipboard. */
export async function copyFigure(figureId: string, dark = false): Promise<boolean> {
  try {
    const { bytes } = renderFigure(figureId, { format: "png", scale: 2, dark });
    const blob = new Blob([bytes as BlobPart], { type: "image/png" });
    await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
    toast("Figure copied to the clipboard.");
    return true;
  } catch (error) {
    toast(
      `The figure could not be copied: ${error instanceof Error ? error.message : String(error)}. Export it as PNG instead.`,
      "error",
    );
    return false;
  }
}

/** The signals on the figure (or one axes of it), each once, with the window each axes shows. */
function signalsOf(
  figureId: string,
  axesId: string | null,
): { signals: WaveformSignal[]; window: [number, number] | null } {
  const state = useWaveformStore.getState();
  const figure = state.figures.get(figureId);
  const ids = axesId ? [axesId] : (figure?.axesIds ?? []);
  const seen = new Set<string>();
  const signals: WaveformSignal[] = [];
  let window: [number, number] | null = null;
  for (const id of ids) {
    const axes = state.axes.get(id);
    if (!axes) continue;
    if (!window && axes.xMin !== undefined && axes.xMax !== undefined) {
      window = [axes.xMin, axes.xMax];
    }
    for (const ref of axes.signals) {
      const key = `${ref.simId}::${ref.signalName}`;
      const signal = state.signalCache.get(key);
      if (!signal || seen.has(key)) continue;
      seen.add(key);
      signals.push(signal);
    }
  }
  return { signals, window };
}

function cut(signals: WaveformSignal[], window: [number, number]): WaveformSignal[] {
  const time = signals[0]?.time;
  if (!time) return signals;
  let from = 0;
  while (from < time.length && (time[from] as number) < window[0]) from += 1;
  let to = time.length;
  while (to > from && (time[to - 1] as number) > window[1]) to -= 1;
  return signals.map((signal) => ({
    ...signal,
    time: signal.time.subarray(from, to),
    values: signal.values.subarray(from, to),
  }));
}

/**
 * The plotted signals as a CSV, over the visible window or the whole run. A run read from its
 * container holds only the drawn window, reduced; the table is read again from the file at full
 * resolution, so it has every sample.
 */
export async function exportCsv(
  figureId: string,
  axesId: string | null,
  span: "view" | "full",
): Promise<void> {
  try {
    const { signals, window } = signalsOf(figureId, axesId);
    if (signals.length === 0) throw new Error("There are no signals on this plot to export.");
    const wanted = span === "view" ? window : null;
    let table = signals;
    const simIds = new Set(signals.map((signal) => signal.simId));
    const first = signals[0] as WaveformSignal;
    if (simIds.size === 1) {
      const exact = await exactSamples(
        first.simId,
        signals.map((signal) => signal.name),
        wanted,
      );
      if (exact) {
        table = signals.map((signal) => ({
          ...signal,
          time: exact.time,
          values:
            exact.columns.get(signal.name) ?? new Float64Array(exact.time.length).fill(Number.NaN),
        }));
      } else if (wanted) {
        table = cut(signals, wanted);
      }
    } else if (wanted) {
      table = cut(signals, wanted);
    }
    const name =
      sanitize(useWaveformStore.getState().figures.get(figureId)?.name ?? "") || "figure";
    const suffix = span === "view" ? "-view" : "";
    saveBytes(new TextEncoder().encode(toCsv(table)), `${name}${suffix}.csv`, "text/csv");
  } catch (error) {
    toast(error instanceof Error ? error.message : String(error), "error");
  }
}
