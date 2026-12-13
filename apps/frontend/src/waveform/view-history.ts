/**
 * Back and Forward through the views an axes has shown (#528).
 *
 * Every way of changing the view is recorded, not only the toolbar's: the wheel, a zoom box, a
 * pan drag, a fit. They all end in the store's `xMin/xMax/yMin/yMax`, so the history watches the
 * store rather than each gesture. A gesture is many store writes (a wheel spin, a drag), so a
 * view is recorded once the axes has been still for `SETTLE_MS`: the step is the one the person
 * took, not every frame of it.
 *
 * Going Back or Forward changes the view too; the writes it causes (its own, then the chart's
 * echo through uPlot's setScale hook) are not recorded as a new step.
 */
import { useWaveformStore } from "../store/waveform";
import { dataExtents, valueExtents } from "./axes-config";
import type { Axes } from "./types";

export interface View {
  xMin?: number;
  xMax?: number;
  yMin?: number;
  yMax?: number;
}

const SETTLE_MS = 400;
/** How long after Back/Forward the axes' changes are its echo, not a step. */
const QUIET_MS = 600;
const LIMIT = 50;

interface Stacks {
  back: View[];
  forward: View[];
}

const stacks = new Map<string, Stacks>();
const pending = new Map<string, { before: View; timer: ReturnType<typeof setTimeout> }>();
const quietUntil = new Map<string, number>();
const listeners = new Set<() => void>();
let version = 0;

function changed(): void {
  version += 1;
  for (const listener of listeners) listener();
}

/** For `useSyncExternalStore`: the toolbar re-renders when a stack changes. */
export function subscribeViewHistory(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function viewHistoryVersion(): number {
  return version;
}

function viewOf(axes: Axes | undefined): View {
  return { xMin: axes?.xMin, xMax: axes?.xMax, yMin: axes?.yMin, yMax: axes?.yMax };
}

function sameView(a: View, b: View): boolean {
  return a.xMin === b.xMin && a.xMax === b.xMax && a.yMin === b.yMin && a.yMax === b.yMax;
}

/** Nothing set yet: the chart's own first autoscale, which is not a step anyone took. */
function isUnset(view: View): boolean {
  return view.xMin === undefined && view.xMax === undefined;
}

function stacksOf(axesId: string): Stacks {
  let entry = stacks.get(axesId);
  if (!entry) {
    entry = { back: [], forward: [] };
    stacks.set(axesId, entry);
  }
  return entry;
}

function record(axesId: string, before: View): void {
  const now = viewOf(useWaveformStore.getState().axes.get(axesId));
  if (isUnset(before) || sameView(before, now)) return;
  const entry = stacksOf(axesId);
  const last = entry.back[entry.back.length - 1];
  if (!last || !sameView(last, before)) entry.back.push(before);
  if (entry.back.length > LIMIT) entry.back.shift();
  entry.forward = [];
  changed();
}

let installed: (() => void) | null = null;

/** Start watching the store. Idempotent; returns the uninstall. */
export function installViewHistory(): () => void {
  if (installed) return installed;
  const unsubscribe = useWaveformStore.subscribe((state, previous) => {
    if (state.axes === previous.axes) return;
    for (const [axesId, axes] of state.axes) {
      const before = viewOf(previous.axes.get(axesId));
      if (sameView(before, viewOf(axes))) continue;
      if (Date.now() < (quietUntil.get(axesId) ?? 0)) continue;
      const open = pending.get(axesId);
      if (open) clearTimeout(open.timer);
      const first = open?.before ?? before;
      pending.set(axesId, {
        before: first,
        timer: setTimeout(() => {
          pending.delete(axesId);
          record(axesId, first);
        }, SETTLE_MS),
      });
    }
    for (const axesId of stacks.keys()) {
      if (!state.axes.has(axesId)) stacks.delete(axesId);
    }
  });
  installed = () => {
    unsubscribe();
    for (const open of pending.values()) clearTimeout(open.timer);
    pending.clear();
    installed = null;
  };
  return installed;
}

/** Forget everything: for tests. */
export function resetViewHistory(): void {
  installed?.();
  stacks.clear();
  quietUntil.clear();
  changed();
}

/** Record the view now, before a change that should be one step even if it comes at once. */
export function settleNow(axesId: string): void {
  const open = pending.get(axesId);
  if (!open) return;
  clearTimeout(open.timer);
  pending.delete(axesId);
  record(axesId, open.before);
}

export function canGoBack(axesId: string): boolean {
  return (stacks.get(axesId)?.back.length ?? 0) > 0 || pending.has(axesId);
}

export function canGoForward(axesId: string): boolean {
  return (stacks.get(axesId)?.forward.length ?? 0) > 0;
}

/** Put `view` on the axes; a missing range is the full one, as the chart's own autoscale is. */
function apply(axesId: string, view: View): void {
  const state = useWaveformStore.getState();
  const axes = state.axes.get(axesId);
  if (!axes) return;
  quietUntil.set(axesId, Date.now() + QUIET_MS);
  let { xMin, xMax, yMin, yMax } = view;
  if (xMin === undefined || xMax === undefined) {
    const extent = dataExtents(axes.signals, state.signalCache);
    if (extent) [xMin, xMax] = extent;
  }
  if (xMin !== undefined && xMax !== undefined) state.setAxesZoom(axesId, xMin, xMax);
  if (yMin === undefined || yMax === undefined) {
    const extent = valueExtents(axes.signals, state.signalCache, xMin, xMax);
    if (extent) [yMin, yMax] = extent;
  }
  if (yMin !== undefined && yMax !== undefined) state.setAxesYZoom(axesId, yMin, yMax);
}

export function goBack(axesId: string): boolean {
  settleNow(axesId);
  const entry = stacks.get(axesId);
  const target = entry?.back.pop();
  if (!entry || !target) return false;
  entry.forward.push(viewOf(useWaveformStore.getState().axes.get(axesId)));
  apply(axesId, target);
  changed();
  return true;
}

export function goForward(axesId: string): boolean {
  const entry = stacks.get(axesId);
  const target = entry?.forward.pop();
  if (!entry || !target) return false;
  entry.back.push(viewOf(useWaveformStore.getState().axes.get(axesId)));
  apply(axesId, target);
  changed();
  return true;
}
