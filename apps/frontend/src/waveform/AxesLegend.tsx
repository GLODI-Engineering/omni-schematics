import { useEffect, useRef, useState } from "react";

import { labelOf } from "../results/signal-labels";
import { useWaveformStore } from "../store/waveform";
import { ColorSwatch } from "./ColorSwatch";
import { GainControl } from "./GainControl";
import { MeasureMenuItems } from "./MeasureMenuItems";
import { historyOpacity, withHistory } from "./history";
import { zoomedWindow } from "./measure-request";

export interface AxesLegendProps {
  axesId: string;
}

/**
 * FE-162: a real per-axes legend — color swatch (editable via FE-161's
 * ColorSwatch), name, unit, and a remove button per signal. Replaces
 * reliance on uPlot's bare built-in legend (no color editing, no remove)
 * and the unused SignalLegend.tsx (dead code, never wired up).
 *
 * Styling lives in styles/app.css under the `--wave-*` tokens. It used to be
 * inline, and near-black (`#0f172a`) on a chart forced to white — a heavy
 * dark strip laid across every plot, and the single loudest thing on the
 * surface. A legend names the traces; it should not out-weigh them.
 */
export function AxesLegend({ axesId }: AxesLegendProps) {
  const axesEntry = useWaveformStore((s) => s.axes.get(axesId));
  const signalCache = useWaveformStore((s) => s.signalCache);
  const setSignalColor = useWaveformStore((s) => s.setSignalColor);
  const setSignalGain = useWaveformStore((s) => s.setSignalGain);
  const removeSignalFromAxes = useWaveformStore((s) => s.removeSignalFromAxes);
  const [editingGain, setEditingGain] = useState<string | null>(null);
  // #503: a trace right-clicked, for its Measure menu.
  const [menu, setMenu] = useState<{ x: number; y: number; signalName: string } | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!menu) return;
    const onPointerDown = (event: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) setMenu(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenu(null);
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [menu]);

  const runHistory = useWaveformStore((s) => s.runHistory);
  const signalLabels = useWaveformStore((s) => s.signalLabels);
  // #531, #532: the drawing's words, with the engine's name as the tooltip.
  const nameOf = (simId: string, name: string) => labelOf(signalLabels.get(simId), name);
  const ownSignals = axesEntry?.signals ?? [];
  // The legend lists what is drawn, history included — otherwise four
  // traces of one colour appear with one name between them.
  const signals = withHistory(ownSignals, signalCache, runHistory, axesEntry?.historyDepth ?? 0);

  if (signals.length === 0) {
    return (
      <div className="axes-legend axes-legend--empty">
        No signals — drag one here, or right-click a signal in the browser.
      </div>
    );
  }

  return (
    <div className="axes-legend">
      {signals.map((sig) => {
        const key = `${sig.simId}::${sig.signalName}`;
        const cached = signalCache.get(key);
        const unit = cached?.unit ?? "";
        const measured = cached?.measured === true;
        const age = sig.age ?? 0;
        if (age > 0) {
          // A past run's trace is derived from the current one's — there is
          // nothing here to recolour, rescale or remove on its own, so the
          // row is a swatch, a name and how old it is.
          return (
            <div key={`${key}::${age}`} className="axes-legend__row axes-legend__row--past">
              <span
                className="axes-legend__past-swatch"
                style={{ background: sig.color, opacity: historyOpacity(age) }}
                aria-hidden="true"
              />
              <span className="axes-legend__name" title={sig.signalName}>
                {nameOf(sig.simId, sig.signalName)}
              </span>
              <span
                className="axes-legend__age"
                title={`${age} ${age === 1 ? "run" : "runs"} before the current one`}
              >
                [{age}]
              </span>
            </div>
          );
        }
        return (
          <div
            key={key}
            className="axes-legend__row"
            data-signal={sig.signalName}
            onContextMenu={(event) => {
              event.preventDefault();
              setMenu({ x: event.clientX, y: event.clientY, signalName: sig.signalName });
            }}
          >
            <ColorSwatch
              color={sig.color}
              label={nameOf(sig.simId, sig.signalName)}
              onChange={(color) => setSignalColor(axesId, sig.simId, sig.signalName, color)}
            />
            <span className="axes-legend__name" title={sig.signalName}>
              {nameOf(sig.simId, sig.signalName)}
            </span>
            {/* A capture is not a result. The chart draws it dashed; this says
                so in words, because a dash on its own is only a style. */}
            {measured && (
              <span
                className="axes-legend__measured"
                title="Measured: replayed from a file, not computed by the solver"
              >
                measured
              </span>
            )}
            {unit && <span className="axes-legend__unit">{unit}</span>}
            {/* The gain chip is always rendered once a gain is set, and only
                on hover otherwise. A scaled trace must never be able to pass
                for an unscaled one, so "×10" is not something the user can
                lose by moving the mouse away. */}
            <GainControl
              gain={sig.gain}
              signalName={sig.signalName}
              editing={editingGain === key}
              onEdit={() => setEditingGain(key)}
              onCommit={(value) => {
                setSignalGain(axesId, sig.simId, sig.signalName, value);
                setEditingGain(null);
              }}
              onCancel={() => setEditingGain(null)}
            />
            <button
              type="button"
              className="axes-legend__remove"
              aria-label={`Remove ${sig.signalName}`}
              title={`Remove ${sig.signalName}`}
              onClick={() => removeSignalFromAxes(axesId, sig.simId, sig.signalName)}
            >
              ×
            </button>
          </div>
        );
      })}
      {menu ? (
        <div
          ref={menuRef}
          className="signal-browser__context-menu"
          style={{ position: "fixed", left: menu.x, top: menu.y }}
          role="menu"
          aria-label={`Measure ${menu.signalName}`}
        >
          {/* The window the trace is zoomed to, when it is: what the user is looking at. */}
          <MeasureMenuItems
            signalName={menu.signalName}
            window={zoomedWindow(axesEntry, signalCache)}
            onDone={() => setMenu(null)}
          />
        </div>
      ) : null}
    </div>
  );
}

export default AxesLegend;
