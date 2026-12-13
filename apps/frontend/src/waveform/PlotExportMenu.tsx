/**
 * The export menu (#535): right-click on a figure or an axes, or the plot toolbar's Export
 * button. One menu and one implementation, so the two places cannot drift.
 */
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { useWaveformStore } from "../store/waveform";
import { ExportDialog, type ExportSubject } from "./ExportDialog";
import { copyFigure, exportCsv, exportFigure } from "./export-actions";
import { figureExportSubject } from "./export-subjects";
import { MEASURE_CHOICES, requestMeasure, zoomedWindow } from "./measure-request";

export interface PlotExportMenuProps {
  figureId: string;
  /** The axes right-clicked, when it was one: its own actions join the figure's. */
  axesId: string | null;
  at: { x: number; y: number };
  onClose: () => void;
  /** The figure's own Delete, which asks first; absent where there is no figure to delete. */
  onDeleteFigure?: () => void;
}

export function PlotExportMenu({
  figureId,
  axesId,
  at,
  onClose,
  onDeleteFigure,
}: PlotExportMenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [dark, setDark] = useState(false);
  const [dialog, setDialog] = useState<ExportSubject | null>(null);
  const clearAxes = useWaveformStore((s) => s.clearAxes);
  const deleteAxes = useWaveformStore((s) => s.deleteAxes);
  // #503: the traces of the axes right-clicked, each measurable over the window on screen.
  const axes = useWaveformStore((s) => (axesId ? s.axes.get(axesId) : undefined));
  const traces = axes?.signals.slice(0, 4) ?? [];
  const signalCache = useWaveformStore((s) => s.signalCache);
  const window = zoomedWindow(axes, signalCache);

  useEffect(() => {
    if (dialog) return;
    function away(event: MouseEvent) {
      if (ref.current && !ref.current.contains(event.target as Node)) onClose();
    }
    function onEscape(event: globalThis.KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }
    // On the next turn, so the click that opened the menu does not close it.
    const timer = setTimeout(() => document.addEventListener("mousedown", away), 0);
    document.addEventListener("keydown", onEscape);
    ref.current?.querySelector<HTMLButtonElement>("button")?.focus();
    return () => {
      clearTimeout(timer);
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", onEscape);
    };
  }, [onClose, dialog]);

  const act = (action: () => unknown) => () => {
    onClose();
    void action();
  };

  if (dialog) {
    return (
      <ExportDialog
        subject={dialog}
        onClose={() => {
          setDialog(null);
          onClose();
        }}
      />
    );
  }

  const item = (label: string, onClick: () => void, testId?: string) => (
    <button
      type="button"
      role="menuitem"
      className="plot-menu__item"
      data-testid={testId}
      onClick={onClick}
    >
      {label}
    </button>
  );

  const left = Math.min(at.x, (globalThis.innerWidth || 1200) - 260);
  const top = Math.min(at.y, (globalThis.innerHeight || 800) - 420);

  return createPortal(
    <div
      ref={ref}
      className="plot-menu"
      role="menu"
      aria-label="Export"
      style={{ left: Math.max(4, left), top: Math.max(4, top) }}
    >
      <div className="plot-menu__group" role="presentation">
        Export figure as PNG
        <span className="plot-menu__inline">
          {[1, 2, 3].map((scale) => (
            <button
              key={scale}
              type="button"
              role="menuitem"
              className="plot-menu__chip"
              aria-label={`Export figure as PNG at ${scale}x`}
              onClick={act(() => exportFigure(figureId, { format: "png", scale, dark }))}
            >
              {scale}x
            </button>
          ))}
        </span>
      </div>
      {item(
        "Export figure as SVG",
        act(() => exportFigure(figureId, { format: "svg", dark })),
      )}
      {item(
        "Export figure as PDF",
        act(() => exportFigure(figureId, { format: "pdf", dark })),
      )}
      {item(
        "Copy figure to clipboard",
        act(() => copyFigure(figureId, dark)),
      )}
      <label className="plot-menu__check">
        <input type="checkbox" checked={dark} onChange={(event) => setDark(event.target.checked)} />
        Dark background
      </label>
      <hr className="plot-menu__sep" />
      {item(
        "Export data as CSV: visible window",
        act(() => exportCsv(figureId, axesId, "view")),
      )}
      {item(
        "Export data as CSV: full run",
        act(() => exportCsv(figureId, axesId, "full")),
      )}
      {item("More export options…", () => {
        const element = document.querySelector(".figure-manager .figure-grid");
        if (element) setDialog(figureExportSubject(figureId, element));
      })}
      {traces.length > 0 ? <hr className="plot-menu__sep" /> : null}
      {traces.map((trace) => (
        <div
          key={`${trace.simId}::${trace.signalName}`}
          className="plot-menu__group plot-menu__group--stack"
          role="presentation"
        >
          Measure {trace.signalName}
          <span className="plot-menu__inline plot-menu__inline--wrap">
            {MEASURE_CHOICES.map((choice) => (
              <button
                key={choice.id}
                type="button"
                role="menuitem"
                className="plot-menu__chip"
                aria-label={`Measure ${choice.label} of ${trace.signalName}`}
                onClick={act(() => requestMeasure(choice.id, trace.signalName, window))}
              >
                {choice.label}
              </button>
            ))}
          </span>
        </div>
      ))}
      {axesId ? (
        <>
          <hr className="plot-menu__sep" />
          {item(
            "Clear this axes",
            act(() => clearAxes(axesId)),
          )}
          {item(
            "Remove this axes",
            act(() => deleteAxes(axesId)),
          )}
        </>
      ) : null}
      {onDeleteFigure ? (
        <>
          <hr className="plot-menu__sep" />
          {item("Delete figure…", act(onDeleteFigure))}
        </>
      ) : null}
    </div>,
    document.body,
  );
}
