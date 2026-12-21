/**
 * What the run found, as a list beside the plot it is drawn on (#630).
 *
 * The marks on the time axis answer "what is this band?". This answers the
 * other direction -- "where is that finding?" -- which inside VS Code had no
 * answer at all: the findings are listed in VS Code's Problems panel, a
 * diagnostic carries no control an extension can add to it, and its one
 * clickable link is spent on revealing the block (#555). So the way in has to
 * be somewhere the webview owns, and the viewer is the one place that already
 * holds the whole list.
 *
 * Built from `eventDrawings` -- the same call `Axes` draws from, not a second
 * reading of `runEvents` -- so a row and a mark cannot disagree about how many
 * findings there were or where one begins. A row is a button that seeks: the
 * plot moves, nothing is selected, and the cursor the measurement bar reads is
 * left on the instant.
 */
import { useMemo } from "react";

import { useIpcStore } from "../store/ipc";
import { type EventDrawing, eventDrawings } from "./event-marks";
import { seekWaveformTo } from "./seek-to-event";

/**
 * The part of the mark's sentence a row has not already said.
 *
 * `eventDrawings` writes one sentence for the plot -- `i_max on R1: 0.5 A
 * against a limit of ...` -- and the row shows the rule and the target in
 * columns of their own, so printing the whole sentence beside them says both
 * twice. The prefix is dropped only when it is exactly the one this row's
 * columns carry; anything else is shown whole rather than cut blindly.
 */
export function detailOf(drawing: EventDrawing): string {
  const prefix = `${drawing.rule}${drawing.target ? ` on ${drawing.target}` : ""}: `;
  return drawing.label.startsWith(prefix) ? drawing.label.slice(prefix.length) : drawing.label;
}

/** Where a drawing starts: a band's own start, a mark's instant. */
export const startOf = (drawing: EventDrawing): number =>
  drawing.kind === "band" ? drawing.from : drawing.time;

export function RunFindingsStrip() {
  const runEvents = useIpcStore((state) => state.runEvents);
  const runEnd = useIpcStore((state) => state.lastManifest?.t_end);

  const drawings = useMemo(
    () => eventDrawings(runEvents, runEnd !== undefined ? { runEnd } : {}),
    [runEvents, runEnd],
  );

  if (drawings.length === 0) return null;

  return (
    <section className="run-findings" aria-label="What the run found">
      <h4 className="run-findings__title">
        {/* The count is the plot's count, because it is the same list. */}
        {drawings.length === 1 ? "1 finding" : `${drawings.length} findings`}
      </h4>
      <ul className="run-findings__list">
        {drawings.map((drawing) => (
          <li key={drawing.id}>
            <button
              type="button"
              className={`run-findings__row run-findings__row--${drawing.severity}`}
              // The label is the mark's own sentence, so the row and the
              // thing it points at read the same.
              title={drawing.label}
              aria-label={`Show on the plot: ${drawing.label}`}
              onClick={() => seekWaveformTo(startOf(drawing))}
            >
              <span className="run-findings__rule">{drawing.rule}</span>
              {drawing.target && <span className="run-findings__target">{drawing.target}</span>}
              <span className="run-findings__label">{detailOf(drawing)}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

export default RunFindingsStrip;
