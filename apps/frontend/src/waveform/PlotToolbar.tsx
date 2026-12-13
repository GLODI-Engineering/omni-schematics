/**
 * The plot toolbar (#528): one per figure, the buttons a waveform needs, each named with its key.
 *
 * Before it, the controls existed but hid: wheel to zoom time, Shift+wheel for value,
 * double-click for the full run, `↔ all`/`↕ all` in a corner and 12 px glyphs on each axes. A
 * person who zoomed out could not find the way back in. Every button here has a 24 px icon on a
 * 32 px target and a tooltip with its shortcut; the keys work while the viewer has focus.
 */
import { type KeyboardEvent, type ReactNode, useRef, useState, useSyncExternalStore } from "react";

import { useWaveformStore } from "../store/waveform";
import { PlotExportMenu } from "./PlotExportMenu";
import {
  type PlotCommand,
  canBack,
  canForward,
  commandForKey,
  cursorsShown,
  dragModeOf,
  runCommand,
  targetAxes,
} from "./plot-actions";
import { subscribeViewHistory, viewHistoryVersion } from "./view-history";

const I = {
  home: "M4 11 12 4l8 7M6 10v9h4v-5h4v5h4v-9",
  back: "M15 5 8 12l7 7",
  forward: "M9 5l7 7-7 7",
  pan: "M12 3v18M3 12h18M12 3l-3 3m3-3 3 3M12 21l-3-3m3 3 3-3M3 12l3-3m-3 3 3 3M21 12l-3-3m3 3-3 3",
  box: "M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4M9 9h6v6H9z",
  zoomIn: "M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM15.5 15.5 20 20M7.5 10.5h6M10.5 7.5v6",
  zoomOut: "M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM15.5 15.5 20 20M7.5 10.5h6",
  fitTime: "M3 12h18M3 12l4-4m-4 4 4 4M21 12l-4-4m4 4-4 4M3 5v14M21 5v14",
  fitValue: "M12 3v18M12 3 8 7m4-4 4 4M12 21l-4-4m4 4 4-4M5 3h14M5 21h14",
  cursors: "M8 3v18M16 3v18M5 6h6M13 18h6",
  markers:
    "M3 17 9 9l5 6 7-9M3 17h.01M9 9h.01M14 15h.01M21 6h.01M2 16h2v2H2zM8 8h2v2H8zM13 14h2v2h-2zM20 5h2v2h-2z",
  grid: "M4 4h16v16H4zM4 9.33h16M4 14.67h16M9.33 4v16M14.67 4v16",
  link: "M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1",
  export: "M12 3v12m0 0-4-4m4 4 4-4M4 17v3h16v-3",
} as const;

/**
 * The toolbar's keys, for the figure area's own keydown: only while the viewer has the focus,
 * so in the browser build, where the schematic shares the page, its keys stay its own.
 */
export function handlePlotKey(figureId: string, event: KeyboardEvent<HTMLElement>): void {
  const target = event.target as HTMLElement | null;
  if (
    target &&
    (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))
  ) {
    return;
  }
  const command = commandForKey(event);
  if (!command) return;
  event.preventDefault();
  event.stopPropagation();
  runCommand(figureId, command);
}

function Icon({ d }: { d: string }) {
  return (
    <svg
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={d} />
    </svg>
  );
}

interface ButtonProps {
  name: string;
  shortcut?: string;
  icon: string;
  onClick: () => void;
  pressed?: boolean;
  disabled?: boolean;
  children?: ReactNode;
}

function ToolButton({ name, shortcut, icon, onClick, pressed, disabled }: ButtonProps) {
  return (
    <button
      type="button"
      className={`plot-toolbar__btn${pressed ? " is-active" : ""}`}
      aria-label={name}
      title={shortcut ? `${name} (${shortcut})` : name}
      aria-pressed={pressed === undefined ? undefined : pressed}
      disabled={disabled}
      onClick={onClick}
    >
      <Icon d={icon} />
    </button>
  );
}

export function PlotToolbar({ figureId }: { figureId: string }) {
  const figure = useWaveformStore((s) => s.figures.get(figureId));
  // Re-render on what the buttons show: the selection, each axes' mode and cursors.
  useWaveformStore((s) => s.activeAxesId);
  useWaveformStore((s) => s.axes);
  useSyncExternalStore(subscribeViewHistory, viewHistoryVersion);
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  const exportRef = useRef<HTMLButtonElement>(null);

  if (!figure) return null;
  const ids = targetAxes(figureId);
  const mode = dragModeOf(ids);
  const run = (command: PlotCommand) => () => runCommand(figureId, command);
  const scope = ids.length === 1 && figure.axesIds.length > 1 ? "the selected axes" : "every axes";

  return (
    <div className="plot-toolbar" role="toolbar" aria-label="Plot toolbar" data-scope={scope}>
      <ToolButton
        name="Home: the whole run, autoscaled"
        shortcut="H, or double-click"
        icon={I.home}
        onClick={run("home")}
      />
      <ToolButton
        name="Back"
        shortcut="Alt+Left or Backspace"
        icon={I.back}
        onClick={run("back")}
        disabled={!canBack(ids)}
      />
      <ToolButton
        name="Forward"
        shortcut="Alt+Right"
        icon={I.forward}
        onClick={run("forward")}
        disabled={!canForward(ids)}
      />
      <span className="plot-toolbar__sep" />
      <ToolButton
        name="Pan"
        shortcut="P, or middle-drag"
        icon={I.pan}
        onClick={run("pan")}
        pressed={mode === "pan"}
      />
      <ToolButton
        name="Zoom box"
        shortcut="Z"
        icon={I.box}
        onClick={run("box")}
        pressed={mode === "box"}
      />
      <ToolButton name="Zoom in" shortcut="+" icon={I.zoomIn} onClick={run("zoom-in")} />
      <ToolButton name="Zoom out" shortcut="-" icon={I.zoomOut} onClick={run("zoom-out")} />
      <ToolButton name="Fit time" shortcut="X" icon={I.fitTime} onClick={run("fit-time")} />
      <ToolButton name="Fit value" shortcut="Y" icon={I.fitValue} onClick={run("fit-value")} />
      <span className="plot-toolbar__sep" />
      <ToolButton
        name="Cursors A and B"
        shortcut="C"
        icon={I.cursors}
        onClick={run("cursors")}
        pressed={cursorsShown(ids)}
      />
      <ToolButton
        name="Sample markers"
        shortcut="M"
        icon={I.markers}
        onClick={run("markers")}
        pressed={figure.showMarkers === true}
      />
      <ToolButton
        name="Grid"
        shortcut="G"
        icon={I.grid}
        onClick={run("grid")}
        pressed={figure.showGrid !== false}
      />
      <ToolButton
        name="Link time across axes"
        shortcut="L"
        icon={I.link}
        onClick={run("link-time")}
        pressed={figure.timeLinked !== false}
      />
      <span className="plot-toolbar__sep" />
      <button
        ref={exportRef}
        type="button"
        className="plot-toolbar__btn"
        aria-label="Export"
        title="Export the figure as PNG, SVG or PDF, copy it, or export its data as CSV"
        aria-haspopup="menu"
        aria-expanded={menuAt !== null}
        onClick={() => {
          const box = exportRef.current?.getBoundingClientRect();
          setMenuAt(menuAt ? null : { x: box?.left ?? 0, y: box?.bottom ?? 0 });
        }}
      >
        <Icon d={I.export} />
      </button>
      <span className="plot-toolbar__scope">Acts on {scope}</span>
      {menuAt ? (
        <PlotExportMenu
          figureId={figureId}
          axesId={null}
          at={menuAt}
          onClose={() => setMenuAt(null)}
        />
      ) : null}
    </div>
  );
}
