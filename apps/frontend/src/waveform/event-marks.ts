/**
 * What a run found, as things to draw on a plot (#357).
 *
 * The engine reports **edges**, not intervals: an `enter` when a rule starts
 * being violated, a `leave` when it stops, an `instant` for a finding with no
 * duration. Drawn naively that is two unrelated marks for one violation, and a
 * reader counts two problems where there is one -- which is the whole of this
 * module's reason to exist.
 *
 * Pairing is done here rather than in the host because the host's job is to
 * report findings and the viewer's is to draw them; and here rather than in
 * the component because this is arithmetic over a list, which is testable, and
 * a React component is not the place to discover that an `enter` with no
 * `leave` should reach the end of the run.
 *
 * Three cases the contract draws and this keeps apart:
 *
 *   - an `enter` with a matching `leave` is a **band**, from one to the other;
 *   - an `enter` the run ended inside of is a band to the end of the run, and
 *     says so (`open`), because a violation that was still true when the run
 *     stopped is not a violation that ended at the last sample;
 *   - a `leave` with no `enter` before it is a **mark**. The log may have been
 *     truncated, or the run may have started already in violation. Inventing a
 *     band back to t = 0 would claim a duration nobody measured.
 */
import type { RunEventSummary } from "@gensim/webview-protocol";

import { formatTicks } from "./theme";

export type MarkSeverity = "error" | "warning" | "info";

/** One instant to mark on the time axis. */
export interface EventMark {
  kind: "mark";
  /** Stable within one run, so React keys and test queries do not shuffle. */
  id: string;
  time: number;
  rule: string;
  target: string;
  severity: MarkSeverity;
  /** The whole sentence, for a title and for a screen reader. */
  label: string;
}

/** One interval to shade. */
export interface EventBand {
  kind: "band";
  id: string;
  from: number;
  to: number;
  /** The run ended with the condition still true, so `to` is where the run stopped. */
  open: boolean;
  rule: string;
  target: string;
  severity: MarkSeverity;
  label: string;
}

export type EventDrawing = EventMark | EventBand;

function severityOf(raw: string): MarkSeverity {
  // The same three the Problems panel has, and the same collapse: `fatal` has
  // nowhere else to go, and drawing it as a warning is the one mistranslation
  // that would matter.
  return raw === "error" || raw === "fatal" ? "error" : raw === "warning" ? "warning" : "info";
}

/** `rule` on `target` is one condition; two rules on one target are two. */
const conditionOf = (event: RunEventSummary) => `${event.rule}\u0000${event.target}`;

function describe(event: RunEventSummary, extra = ""): string {
  const unit = event.unit ? ` ${event.unit}` : "";
  const where = event.target ? ` on ${event.target}` : "";
  return `${event.rule}${where}: ${event.value}${unit} against a limit of ${event.limit}${unit}${extra}`;
}

/**
 * A time, written the way the axis writes it.
 *
 * Delegated to the tick formatter rather than given a rule of its own: a label
 * reading "1.5e-6 s" beside an axis reading "1.5µs" is two opinions about one
 * number, and the reader has to do the conversion to believe they match.
 */
function at(time: number): string {
  if (!Number.isFinite(time)) return "an unknown time";
  return formatTicks([time], "s")[0] ?? `${time} s`;
}

export interface DrawingOptions {
  /**
   * Where the run stopped, in seconds. An `enter` with no `leave` is drawn to
   * here. Absent, such a band ends at the latest instant any event mentions,
   * which is the most that can be claimed without the run's extent.
   */
  runEnd?: number;
}

/**
 * Turn a run's events into marks and bands.
 *
 * Order in, order out: the list is drawn in the order the engine reported it,
 * so two findings at one instant stack in a stable order rather than by
 * whichever the pairing happened to close first.
 */
export function eventDrawings(
  events: readonly RunEventSummary[],
  options: DrawingOptions = {},
): EventDrawing[] {
  const drawings: EventDrawing[] = [];
  /** The `enter` of each condition that has not been closed yet. */
  const open = new Map<string, { event: RunEventSummary; index: number }>();
  let latest = Number.NEGATIVE_INFINITY;

  events.forEach((event, index) => {
    if (Number.isFinite(event.time)) latest = Math.max(latest, event.time);
    const condition = conditionOf(event);

    if (event.kind === "enter") {
      // A second `enter` with no `leave` between them: the engine should not
      // send one, and if it does the first is the one with a measured start.
      // Keeping it loses nothing; replacing it would silently move the band.
      if (!open.has(condition)) open.set(condition, { event, index });
      return;
    }

    if (event.kind === "leave") {
      const started = open.get(condition);
      if (started === undefined) {
        // No `enter` seen. A mark, not a band: see the module comment.
        drawings.push({
          kind: "mark",
          id: `event-${index}`,
          time: event.time,
          rule: event.rule,
          target: event.target,
          severity: severityOf(event.severity),
          label: describe(event, ` — ended at ${at(event.time)}`),
        });
        return;
      }
      open.delete(condition);
      const held =
        typeof event.duration === "number" && Number.isFinite(event.duration)
          ? ` for ${at(event.duration)}`
          : "";
      drawings.push({
        kind: "band",
        id: `event-${started.index}`,
        from: started.event.time,
        to: event.time,
        open: false,
        rule: event.rule,
        target: event.target,
        // The edge that was worse decides the colour: a violation that was an
        // error on the way in is not an info because it ended quietly.
        severity:
          severityOf(started.event.severity) === "error" || severityOf(event.severity) === "error"
            ? "error"
            : severityOf(started.event.severity) === "warning" ||
                severityOf(event.severity) === "warning"
              ? "warning"
              : "info",
        label: describe(started.event, `${held}, from ${at(started.event.time)}`),
      });
      return;
    }

    // `instant`, and anything else: a record whose `kind` this build does not
    // know is drawn as the one thing every event certainly is -- something
    // that happened at a time -- rather than dropped. A finding the viewer
    // cannot classify is still a finding.
    drawings.push({
      kind: "mark",
      id: `event-${index}`,
      time: event.time,
      rule: event.rule,
      target: event.target,
      severity: severityOf(event.severity),
      label: describe(event, ` at ${at(event.time)}`),
    });
  });

  // Whatever is still open ended with the run.
  for (const { event, index } of open.values()) {
    const end = options.runEnd ?? (Number.isFinite(latest) ? latest : event.time);
    drawings.push({
      kind: "band",
      id: `event-${index}`,
      from: event.time,
      to: Math.max(end, event.time),
      open: true,
      rule: event.rule,
      target: event.target,
      severity: severityOf(event.severity),
      label: describe(event, `, from ${at(event.time)} and still true when the run ended`),
    });
  }

  // Back into the engine's own order: an unterminated band was appended last
  // above, and its place is where it started.
  return drawings.sort((a, b) => Number(a.id.slice(6)) - Number(b.id.slice(6)));
}

/** A drawing placed in the plot's own pixels, ready for an absolutely positioned div. */
export interface EventOverlay {
  id: string;
  kind: "mark" | "band";
  /** Pixels from the left edge of the plot's overlay box. */
  left: number;
  /** Band only, in pixels. Never below 1: a band thinner than a line is invisible. */
  width?: number;
  severity: MarkSeverity;
  open: boolean;
  label: string;
}

/**
 * Place a drawing, given a function from a time to a pixel.
 *
 * Takes the projection rather than a `uPlot` so the arithmetic can be tested
 * without a chart: the bug this guards against -- a band drawn with a negative
 * width, or one pixel wide and invisible -- is arithmetic, and a test that
 * needed a canvas to find it would not be written.
 */
export function overlayFor(
  drawing: EventDrawing,
  toPx: (value: number) => number,
): EventOverlay | null {
  if (drawing.kind === "mark") {
    const left = toPx(drawing.time);
    if (!Number.isFinite(left)) return null;
    return {
      id: drawing.id,
      kind: "mark",
      left,
      severity: drawing.severity,
      open: false,
      label: drawing.label,
    };
  }
  const a = toPx(drawing.from);
  const b = toPx(drawing.to);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return {
    id: drawing.id,
    kind: "band",
    // Either edge may be the left one: a reversed x axis is a view setting,
    // not a mistake, and `Math.min` costs nothing against a band drawn with a
    // negative width, which renders as nothing at all.
    left: Math.min(a, b),
    width: Math.max(Math.abs(b - a), 1),
    severity: drawing.severity,
    open: drawing.open,
    label: drawing.label,
  };
}

/** Every drawing of a run, placed. Ones that cannot be placed are left out. */
export function eventOverlays(
  drawings: readonly EventDrawing[],
  toPx: (value: number) => number,
): EventOverlay[] {
  const placed: EventOverlay[] = [];
  for (const drawing of drawings) {
    const overlay = overlayFor(drawing, toPx);
    if (overlay) placed.push(overlay);
  }
  return placed;
}

/**
 * Whether two placed lists would draw the same thing.
 *
 * Used to keep a setter from replacing a list with an equal one. Not a
 * micro-optimisation: `eventOverlays` returns a fresh array every call, and an
 * effect that sets state with one unconditionally is a
 * render-effect-setState-render loop. That exact loop has been found in this
 * file's neighbour once already, live, as a renderer pegged at 100% CPU on a
 * chart with nothing on it -- the comment on `Axes.tsx`'s cursor effect tells
 * the story. Comparing is how this one cannot join it.
 */
export function sameOverlays(a: readonly EventOverlay[], b: readonly EventOverlay[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  return a.every((one, index) => {
    const other = b[index] as EventOverlay;
    return (
      one.id === other.id &&
      one.kind === other.kind &&
      one.left === other.left &&
      one.width === other.width &&
      one.severity === other.severity &&
      one.open === other.open &&
      one.label === other.label
    );
  });
}
