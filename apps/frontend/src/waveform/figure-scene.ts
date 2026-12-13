/**
 * A figure, drawn for export (#535): one description, two renderers.
 *
 * The export used to stack the chart canvases. That left out the legends (HTML, not canvas) and
 * the figure's name, and its SVG was that bitmap in an `<image>`, so no trace could be edited
 * or scaled. Here the figure is described once from the store (the layout of its axes, the
 * window each shows, every trace as points, ticks, labels, legends, the title) and drawn twice:
 * as SVG markup, whose traces are real polylines, and onto a canvas for PNG, the clipboard and
 * PDF. Both renderers read the same description, so the two files show the same figure.
 */
import { labelOf } from "../results/signal-labels";
import type { useWaveformStore } from "../store/waveform";
import { dataExtents, spineLabel } from "./axes-config";
import { formatTicks } from "./theme";
import type { SignalRef, WaveformSignal } from "./types";

type State = ReturnType<typeof useWaveformStore.getState>;

export interface SceneTheme {
  background: string;
  text: string;
  muted: string;
  grid: string;
  frame: string;
}

export const LIGHT_THEME: SceneTheme = {
  background: "#ffffff",
  text: "#1f2937",
  muted: "#4b5563",
  grid: "#e5e7eb",
  frame: "#9ca3af",
};

export const DARK_THEME: SceneTheme = {
  background: "#1e1e1e",
  text: "#e5e7eb",
  muted: "#9ca3af",
  grid: "#333842",
  frame: "#6b7280",
};

export interface SceneSeries {
  label: string;
  color: string;
  /** In the axes' data units, already cut to the window and reduced to what can be seen. */
  points: Array<[number, number]>;
  /** Which value scale (0 left, 1 right, more: own range, no axis) the trace is drawn on. */
  scale: number;
}

export interface SceneScale {
  label: string;
  min: number;
  max: number;
  ticks: number[];
  tickLabels: string[];
}

export interface SceneAxes {
  /** The cell, in figure pixels. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** The plotting area inside the cell. */
  plot: { x: number; y: number; width: number; height: number };
  time: SceneScale;
  values: SceneScale[];
  series: SceneSeries[];
  grid: boolean;
}

export interface FigureScene {
  title: string;
  width: number;
  height: number;
  axes: SceneAxes[];
}

const TITLE_HEIGHT = 32;
const LEGEND_ROW = 18;
const MARGIN = { left: 64, right: 16, top: 8, bottom: 40 };
const RIGHT_AXIS = 56;

/** Nice tick positions covering [min, max]: steps of 1, 2 or 5 times a power of ten. */
export function niceTicks(min: number, max: number, target = 6): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [];
  if (max <= min) return [min];
  const raw = (max - min) / Math.max(1, target);
  const power = 10 ** Math.floor(Math.log10(raw));
  // A tolerance, so 1e-3 / 5 picks the step 2e-4 it equals rather than the 5e-4 after it.
  const step = [1, 2, 5, 10].map((m) => m * power).find((s) => s >= raw * (1 - 1e-9)) ?? 10 * power;
  const out: number[] = [];
  // From an integer index, so 0.0006 is 0.0006 and not a sum's 0.0006000000000000001.
  for (let k = Math.ceil(min / step - 1e-9); k * step <= max + step * 1e-9; k++) {
    out.push(k === 0 ? 0 : Number((k * step).toPrecision(12)));
    if (out.length > 50) break;
  }
  return out;
}

function scaleOf(label: string, min: number, max: number, unit: string, ticks = 6): SceneScale {
  const positions = niceTicks(min, max, ticks);
  return { label, min, max, ticks: positions, tickLabels: formatTicks(positions, unit) };
}

/**
 * The samples of `signal` inside [lo, hi] (and one either side, so a line reaches the edge),
 * reduced to a min and a max per pixel column: what the eye can tell apart, and no more.
 */
export function reducePoints(
  signal: WaveformSignal,
  lo: number,
  hi: number,
  columns: number,
  gain = 1,
): Array<[number, number]> {
  const { time, values } = signal;
  const n = Math.min(time.length, values.length);
  if (n === 0 || !(hi > lo)) return [];
  let start = 0;
  while (start < n - 1 && (time[start + 1] as number) < lo) start += 1;
  let end = n - 1;
  while (end > 0 && (time[end - 1] as number) > hi) end -= 1;
  const count = end - start + 1;
  const out: Array<[number, number]> = [];
  if (count <= columns * 2) {
    for (let i = start; i <= end; i++) out.push([time[i] as number, (values[i] as number) * gain]);
    return out;
  }
  const width = (hi - lo) / columns;
  let column = -1;
  let low: [number, number] | null = null;
  let high: [number, number] | null = null;
  const flush = () => {
    if (!low || !high) return;
    if (low[0] <= high[0]) out.push(low, high);
    else out.push(high, low);
    if (low === high) out.pop();
  };
  for (let i = start; i <= end; i++) {
    const t = time[i] as number;
    const v = (values[i] as number) * gain;
    const c = Math.max(0, Math.min(columns - 1, Math.floor((t - lo) / width)));
    if (c !== column) {
      flush();
      column = c;
      low = [t, v];
      high = low;
      continue;
    }
    if (low && v < low[1]) low = [t, v];
    if (high && v > high[1]) high = [t, v];
  }
  flush();
  return out;
}

function tracks(sizes: number[] | undefined, count: number, total: number): number[] {
  const weights =
    sizes && sizes.length === count ? sizes.map((s) => Math.max(0, s)) : Array(count).fill(1);
  const sum = weights.reduce((a, b) => a + b, 0) || count;
  return weights.map((w) => (w / sum) * total);
}

/** Describe figure `figureId` as it shows now, drawn `width` by `height` figure pixels. */
export function buildFigureScene(
  state: State,
  figureId: string,
  width: number,
  height: number,
): FigureScene {
  const figure = state.figures.get(figureId);
  if (!figure) throw new Error("That figure no longer exists.");
  const axesList = figure.axesIds
    .map((id) => state.axes.get(id))
    .filter((axes): axes is NonNullable<typeof axes> => axes !== undefined && !axes.collapsed);
  if (axesList.length === 0) throw new Error("Nothing to export: this figure has no plots.");

  const rows = Math.max(1, figure.rows);
  const cols = Math.max(1, figure.cols);
  const rowHeights = tracks(figure.rowSizes, rows, height - TITLE_HEIGHT);
  const colWidths = tracks(figure.colSizes, cols, width);
  const offset = (list: number[], index: number) => list.slice(0, index).reduce((a, b) => a + b, 0);
  const maximized = figure.maximizedAxesId
    ? axesList.find((axes) => axes.id === figure.maximizedAxesId)
    : undefined;

  const scenes: SceneAxes[] = [];
  for (const axes of maximized ? [maximized] : axesList) {
    const cell = maximized
      ? { x: 0, y: TITLE_HEIGHT, width, height: height - TITLE_HEIGHT }
      : {
          x: offset(colWidths, axes.col),
          y: TITLE_HEIGHT + offset(rowHeights, axes.row),
          width: colWidths[axes.col] ?? width,
          height: rowHeights[axes.row] ?? height - TITLE_HEIGHT,
        };
    scenes.push(axesScene(state, axes.signals, axes, cell, figure.showGrid !== false));
  }
  return { title: figure.name, width, height, axes: scenes };
}

function axesScene(
  state: State,
  refs: SignalRef[],
  axes: { xMin?: number; xMax?: number; yMin?: number; yMax?: number },
  cell: { x: number; y: number; width: number; height: number },
  grid: boolean,
): SceneAxes {
  const shown = refs
    .map((ref) => ({ ref, signal: state.signalCache.get(`${ref.simId}::${ref.signalName}`) }))
    .filter((entry): entry is { ref: SignalRef; signal: WaveformSignal } => !!entry.signal);

  // One value scale per quantity, in the order the traces first bring them: the chart's spines.
  const quantities: Array<{ quantity: string; unit: string }> = [];
  for (const { signal } of shown) {
    if (!quantities.some((q) => q.quantity === signal.quantity)) {
      quantities.push({ quantity: signal.quantity, unit: signal.unit });
    }
  }

  const legendRows = Math.max(
    1,
    Math.ceil(shown.length / Math.max(1, Math.floor(cell.width / 150))),
  );
  const top = cell.y + MARGIN.top + legendRows * LEGEND_ROW;
  const right = MARGIN.right + (quantities.length > 1 ? RIGHT_AXIS : 0);
  const plot = {
    x: cell.x + MARGIN.left,
    y: top,
    width: Math.max(10, cell.width - MARGIN.left - right),
    height: Math.max(10, cell.y + cell.height - MARGIN.bottom - top),
  };

  const extent = dataExtents(refs, state.signalCache) ?? [0, 1];
  const lo = axes.xMin ?? extent[0];
  const hi = axes.xMax ?? extent[1];
  const columns = Math.max(16, Math.round(plot.width));

  const series: SceneSeries[] = shown.map(({ ref, signal }) => ({
    label: labelOf(state.signalLabels.get(ref.simId), signal.name),
    color: ref.color,
    points: reducePoints(signal, lo, hi, columns, ref.gain ?? 1),
    scale: quantities.findIndex((q) => q.quantity === signal.quantity),
  }));

  const values = quantities.map((q, index) => {
    let min = Number.POSITIVE_INFINITY;
    let max = Number.NEGATIVE_INFINITY;
    for (const s of series) {
      if (s.scale !== index) continue;
      for (const [t, v] of s.points) {
        if (t < lo || t > hi || !Number.isFinite(v)) continue;
        if (v < min) min = v;
        if (v > max) max = v;
      }
    }
    // The first scale is the one the user zooms; the others fit what is shown.
    if (index === 0 && axes.yMin !== undefined && axes.yMax !== undefined) {
      min = axes.yMin;
      max = axes.yMax;
    } else if (!Number.isFinite(min)) {
      min = 0;
      max = 1;
    } else {
      const pad = (max - min) * 0.05 || Math.abs(max) * 0.05 || 1;
      min -= pad;
      max += pad;
    }
    const ticks = Math.max(2, Math.round(plot.height / 40));
    return scaleOf(
      spineLabel({ quantity: q.quantity, unit: q.unit } as never),
      min,
      max,
      q.unit,
      ticks,
    );
  });

  return {
    ...cell,
    plot,
    time: scaleOf("Time (s)", lo, hi, "s", Math.max(2, Math.round(plot.width / 90))),
    values,
    series,
    grid,
  };
}

// ---------------------------------------------------------------------------
// Placing values
// ---------------------------------------------------------------------------

function px(axes: SceneAxes, t: number): number {
  const { min, max } = axes.time;
  return axes.plot.x + ((t - min) / (max - min || 1)) * axes.plot.width;
}

function py(axes: SceneAxes, scale: SceneScale, v: number): number {
  return (
    axes.plot.y +
    axes.plot.height -
    ((v - scale.min) / (scale.max - scale.min || 1)) * axes.plot.height
  );
}

const FONT = "Inter, 'Segoe UI', Helvetica, Arial, sans-serif";

function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function legendSlots(axes: SceneAxes): Array<{ x: number; y: number; series: SceneSeries }> {
  const perRow = Math.max(1, Math.floor(axes.width / 150));
  return axes.series.map((series, index) => ({
    x: axes.x + MARGIN.left + (index % perRow) * 150,
    y: axes.y + MARGIN.top + Math.floor(index / perRow) * LEGEND_ROW + 12,
    series,
  }));
}

// ---------------------------------------------------------------------------
// SVG
// ---------------------------------------------------------------------------

const n = (value: number) => (Math.round(value * 100) / 100).toString();

/** The figure as an SVG document: every trace a `<polyline>`, every label text. */
export function sceneToSvg(scene: FigureScene, theme: SceneTheme = LIGHT_THEME): string {
  const out: string[] = [];
  out.push(
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<svg xmlns="http://www.w3.org/2000/svg" width="${n(scene.width)}" height="${n(scene.height)}" viewBox="0 0 ${n(scene.width)} ${n(scene.height)}" font-family="${escapeXml(FONT)}">`,
    `<rect width="100%" height="100%" fill="${theme.background}"/>`,
    `<text x="${n(scene.width / 2)}" y="21" text-anchor="middle" font-size="15" font-weight="600" fill="${theme.text}">${escapeXml(scene.title)}</text>`,
  );
  scene.axes.forEach((axes, index) => {
    const { plot } = axes;
    const clip = `plot-${index}`;
    out.push(
      `<g class="axes">`,
      `<clipPath id="${clip}"><rect x="${n(plot.x)}" y="${n(plot.y)}" width="${n(plot.width)}" height="${n(plot.height)}"/></clipPath>`,
    );
    for (const [i, t] of axes.time.ticks.entries()) {
      const x = px(axes, t);
      if (axes.grid) {
        out.push(
          `<line x1="${n(x)}" y1="${n(plot.y)}" x2="${n(x)}" y2="${n(plot.y + plot.height)}" stroke="${theme.grid}"/>`,
        );
      }
      out.push(
        `<text x="${n(x)}" y="${n(plot.y + plot.height + 15)}" text-anchor="middle" font-size="11" fill="${theme.muted}">${escapeXml(axes.time.tickLabels[i] ?? "")}</text>`,
      );
    }
    out.push(
      `<text x="${n(plot.x + plot.width / 2)}" y="${n(plot.y + plot.height + 32)}" text-anchor="middle" font-size="12" fill="${theme.text}">${escapeXml(axes.time.label)}</text>`,
    );
    axes.values.slice(0, 2).forEach((scale, side) => {
      for (const [i, v] of scale.ticks.entries()) {
        const y = py(axes, scale, v);
        if (axes.grid && side === 0) {
          out.push(
            `<line x1="${n(plot.x)}" y1="${n(y)}" x2="${n(plot.x + plot.width)}" y2="${n(y)}" stroke="${theme.grid}"/>`,
          );
        }
        const x = side === 0 ? plot.x - 6 : plot.x + plot.width + 6;
        out.push(
          `<text x="${n(x)}" y="${n(y + 4)}" text-anchor="${side === 0 ? "end" : "start"}" font-size="11" fill="${theme.muted}">${escapeXml(scale.tickLabels[i] ?? "")}</text>`,
        );
      }
      const lx = side === 0 ? axes.x + 14 : plot.x + plot.width + RIGHT_AXIS - 8;
      const ly = plot.y + plot.height / 2;
      out.push(
        `<text x="${n(lx)}" y="${n(ly)}" text-anchor="middle" font-size="12" fill="${theme.text}" transform="rotate(-90 ${n(lx)} ${n(ly)})">${escapeXml(scale.label)}</text>`,
      );
    });
    out.push(`<g clip-path="url(#${clip})">`);
    for (const series of axes.series) {
      const scale = axes.values[series.scale];
      if (!scale || series.points.length === 0) continue;
      const points = series.points
        .map(([t, v]) => `${n(px(axes, t))},${n(py(axes, scale, v))}`)
        .join(" ");
      out.push(
        `<polyline class="trace" data-signal="${escapeXml(series.label)}" fill="none" stroke="${escapeXml(series.color)}" stroke-width="1.5" stroke-linejoin="round" points="${points}"/>`,
      );
    }
    out.push(
      "</g>",
      `<rect x="${n(plot.x)}" y="${n(plot.y)}" width="${n(plot.width)}" height="${n(plot.height)}" fill="none" stroke="${theme.frame}"/>`,
    );
    for (const slot of legendSlots(axes)) {
      out.push(
        `<rect x="${n(slot.x)}" y="${n(slot.y - 9)}" width="10" height="10" rx="2" fill="${escapeXml(slot.series.color)}"/>`,
        `<text x="${n(slot.x + 15)}" y="${n(slot.y)}" font-size="12" fill="${theme.text}">${escapeXml(slot.series.label)}</text>`,
      );
    }
    out.push("</g>");
  });
  out.push("</svg>");
  return out.join("\n");
}

// ---------------------------------------------------------------------------
// Canvas
// ---------------------------------------------------------------------------

/** Draw the figure on a new canvas, `scale` device pixels per figure pixel. */
export function sceneToCanvas(
  scene: FigureScene,
  theme: SceneTheme = LIGHT_THEME,
  scale = 1,
): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(scene.width * scale);
  canvas.height = Math.round(scene.height * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Could not obtain a 2D context to draw the figure.");
  ctx.scale(scale, scale);
  ctx.fillStyle = theme.background;
  ctx.fillRect(0, 0, scene.width, scene.height);
  ctx.textBaseline = "alphabetic";

  ctx.fillStyle = theme.text;
  ctx.font = `600 15px ${FONT}`;
  ctx.textAlign = "center";
  ctx.fillText(scene.title, scene.width / 2, 21);

  for (const axes of scene.axes) {
    const { plot } = axes;
    ctx.lineWidth = 1;
    ctx.font = `11px ${FONT}`;
    for (const [i, t] of axes.time.ticks.entries()) {
      const x = px(axes, t);
      if (axes.grid) {
        ctx.strokeStyle = theme.grid;
        ctx.beginPath();
        ctx.moveTo(x, plot.y);
        ctx.lineTo(x, plot.y + plot.height);
        ctx.stroke();
      }
      ctx.fillStyle = theme.muted;
      ctx.textAlign = "center";
      ctx.fillText(axes.time.tickLabels[i] ?? "", x, plot.y + plot.height + 15);
    }
    ctx.fillStyle = theme.text;
    ctx.font = `12px ${FONT}`;
    ctx.fillText(axes.time.label, plot.x + plot.width / 2, plot.y + plot.height + 32);

    axes.values.slice(0, 2).forEach((s, side) => {
      ctx.font = `11px ${FONT}`;
      for (const [i, v] of s.ticks.entries()) {
        const y = py(axes, s, v);
        if (axes.grid && side === 0) {
          ctx.strokeStyle = theme.grid;
          ctx.beginPath();
          ctx.moveTo(plot.x, y);
          ctx.lineTo(plot.x + plot.width, y);
          ctx.stroke();
        }
        ctx.fillStyle = theme.muted;
        ctx.textAlign = side === 0 ? "end" : "start";
        ctx.fillText(
          s.tickLabels[i] ?? "",
          side === 0 ? plot.x - 6 : plot.x + plot.width + 6,
          y + 4,
        );
      }
      const lx = side === 0 ? axes.x + 14 : plot.x + plot.width + RIGHT_AXIS - 8;
      const ly = plot.y + plot.height / 2;
      ctx.save();
      ctx.translate(lx, ly);
      ctx.rotate(-Math.PI / 2);
      ctx.fillStyle = theme.text;
      ctx.font = `12px ${FONT}`;
      ctx.textAlign = "center";
      ctx.fillText(s.label, 0, 0);
      ctx.restore();
    });

    ctx.save();
    ctx.beginPath();
    ctx.rect(plot.x, plot.y, plot.width, plot.height);
    ctx.clip();
    ctx.lineWidth = 1.5;
    ctx.lineJoin = "round";
    for (const series of axes.series) {
      const s = axes.values[series.scale];
      if (!s || series.points.length === 0) continue;
      ctx.strokeStyle = series.color;
      ctx.beginPath();
      series.points.forEach(([t, v], i) => {
        const x = px(axes, t);
        const y = py(axes, s, v);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    }
    ctx.restore();
    ctx.strokeStyle = theme.frame;
    ctx.lineWidth = 1;
    ctx.strokeRect(plot.x, plot.y, plot.width, plot.height);

    ctx.font = `12px ${FONT}`;
    ctx.textAlign = "start";
    for (const slot of legendSlots(axes)) {
      ctx.fillStyle = slot.series.color;
      ctx.fillRect(slot.x, slot.y - 9, 10, 10);
      ctx.fillStyle = theme.text;
      ctx.fillText(slot.series.label, slot.x + 15, slot.y);
    }
  }
  return canvas;
}
