import { useMemo, useState } from "react";
import { createBlockFromMetadata } from "../library/insert";
import type { ParamValue } from "../model/types";
import { Btn, Icon, Sep } from "../shell/ToolbarControls";
import { useGraphStore, useLibraryStore, useToastStore, useUiStore } from "../store";
import { DND_BLOCK_TYPE, encodeBlockPayload, setActiveDragBlock } from "./dnd";
import { WireColorsDialog } from "./edges/WireColorsPanel";
import { keyBindings } from "./keymap";
import { BlockSymbol } from "./nodes/BlockSymbol";

// ── Icons specific to schematic editing ─────────────────────────────────────

const ZoomInIcon = () => (
  <Icon>
    <circle cx="11" cy="11" r="8" />
    <line x1="21" x2="16.65" y1="21" y2="16.65" />
    <line x1="11" x2="11" y1="8" y2="14" />
    <line x1="8" x2="14" y1="11" y2="11" />
  </Icon>
);

const ZoomOutIcon = () => (
  <Icon>
    <circle cx="11" cy="11" r="8" />
    <line x1="21" x2="16.65" y1="21" y2="16.65" />
    <line x1="8" x2="14" y1="11" y2="11" />
  </Icon>
);

const MaximizeIcon = () => (
  <Icon>
    <path d="M8 3H5a2 2 0 0 0-2 2v3" />
    <path d="M21 8V5a2 2 0 0 0-2-2h-3" />
    <path d="M3 16v3a2 2 0 0 0 2 2h3" />
    <path d="M16 21h3a2 2 0 0 0 2-2v-3" />
  </Icon>
);

const CopyIcon = () => (
  <Icon>
    <rect width="14" height="14" x="8" y="8" rx="2" ry="2" />
    <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
  </Icon>
);

const ClipboardIcon = () => (
  <Icon>
    <rect width="8" height="4" x="8" y="2" rx="1" ry="1" />
    <path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" />
  </Icon>
);

const TrashIcon = () => (
  <Icon>
    <path d="M10 11v6" />
    <path d="M14 11v6" />
    <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
    <path d="M3 6h18" />
    <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
  </Icon>
);

const RotateCwIcon = () => (
  <Icon>
    <path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" />
    <path d="M21 3v5h-5" />
  </Icon>
);

const RotateCcwIcon = () => (
  <Icon>
    <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
    <path d="M3 3v5h5" />
  </Icon>
);

const FlipHIcon = () => (
  <Icon>
    <path d="m3 7 5 5-5 5V7" />
    <path d="m21 7-5 5 5 5V7" />
    <path d="M12 20v2" />
    <path d="M12 14v2" />
    <path d="M12 8v2" />
    <path d="M12 2v2" />
  </Icon>
);

const WrenchIcon = () => (
  <Icon>
    <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z" />
  </Icon>
);

const SlidersIcon = () => (
  <Icon>
    <line x1="4" x2="20" y1="6" y2="6" />
    <line x1="4" x2="20" y1="12" y2="12" />
    <line x1="4" x2="20" y1="18" y2="18" />
    <circle cx="9" cy="6" r="2" />
    <circle cx="15" cy="12" r="2" />
    <circle cx="7" cy="18" r="2" />
  </Icon>
);

const PanelRightIcon = () => (
  <Icon>
    <rect width="18" height="18" x="3" y="3" rx="2" />
    <line x1="15" x2="15" y1="3" y2="21" />
  </Icon>
);

const PaletteIcon = () => (
  <Icon>
    <path d="M12 22a1 1 0 0 1-1-1v-1a2 2 0 0 1 2-2h2a2 2 0 0 0 2-2 2 2 0 0 0-2-2h-6a4 4 0 0 1-4-4 8 8 0 0 1 8-8 9 9 0 0 1 9 9c0 4.5-3.5 8-8 8Z" />
    <circle cx="7.5" cy="10.5" r="1.2" />
    <circle cx="11" cy="6.5" r="1.2" />
    <circle cx="16" cy="8" r="1.2" />
  </Icon>
);

const FlipVIcon = () => (
  <Icon>
    <path d="m17 3-5 5-5-5h10" />
    <path d="m17 21-5-5-5 5h10" />
    <path d="M4 12H2" />
    <path d="M10 12H8" />
    <path d="M16 12h-2" />
    <path d="M22 12h-2" />
  </Icon>
);

/**
 * A button's tooltip, with the shortcut read from the keymap instead of typed beside it.
 *
 * Three of these had drifted from the bindings they named: "Rotate clockwise  R" against
 * `Ctrl+R`, "Flip horizontal  X" against `Ctrl+I`, and Rotate CCW showing nothing at all though
 * `Ctrl+Shift+R` exists. A tooltip that names a key the keymap does not bind is worse than one
 * that names none, because the user presses it and concludes the command is broken.
 *
 * Taking it from `keyBindings` means the hint cannot disagree with what the dispatcher will
 * accept, and a command with no binding shows no hint rather than a stale one.
 */
function tip(description: string, actionId: string): string {
  const chord = keyBindings.find((binding) => binding.id === actionId)?.chord;
  return chord ? `${description}  ${chord}` : description;
}

// ── Component preview button (BlockSymbol on white background) ────────────────

/**
 * The one-click insert buttons, by the catalogue spelling each resolves under.
 *
 * `ComponentBtn` looks each one up in the catalogue and, finding nothing, renders a bare letter
 * and pushes a "not found in catalog" toast on click. So an entry here that the catalogue does
 * not carry is a dead button that looks like a live one, and nothing said so: `Q` (BJT NPN) and
 * `M` (MOSFET N-ch) became exactly that when gsim-core#59 pruned the engine's library to what
 * it can compile, and the whole test suite stayed green. They were found by opening the app and
 * looking at the toolbar.
 *
 * `every insert button resolves in the catalogue` in this file's test is the guard now. Keep
 * this list and that test together: a button belongs here only once something can simulate
 * what it inserts.
 */
export const SPICE_COMPONENTS = [
  { label: "R", title: "Resistor", type: "physical-electrical.passive.resistor" },
  { label: "C", title: "Capacitor", type: "physical-electrical.passive.capacitor" },
  { label: "L", title: "Inductor", type: "physical-electrical.passive.inductor" },
  { label: "D", title: "Diode", type: "physical-electrical.semiconductor.diode" },
  { label: "V", title: "Voltage Source", type: "physical-electrical.source.voltage_dc" },
  { label: "I", title: "Current Source", type: "physical-electrical.source.current_dc" },
] as const;

function ComponentBtn({ type, label, title }: { type: string; label: string; title: string }) {
  const metadata = useLibraryStore((state) => state.catalog[type]);

  const defaultParams = useMemo<Record<string, ParamValue>>(() => {
    if (!metadata) return {};
    return Object.fromEntries(
      (metadata.params ?? []).map((p) => [p.name, (p.default ?? null) as ParamValue]),
    );
  }, [metadata]);

  function handleClick() {
    if (!metadata) {
      useToastStore.getState().pushToast(`Component "${label}" not found in catalog.`);
      return;
    }
    const graph = useGraphStore.getState();
    graph.transact(`insert ${label}`, () => {
      graph.addBlock(createBlockFromMetadata(metadata));
    });
  }

  // The canvas has accepted drops since it was written — `resolveDroppedBlock`
  // reads the same payload the library sidebar sends. These buttons simply
  // never offered a drag, so the only way to get a component out of the
  // toolbar was a click, which drops it at the default position. Every insert
  // therefore landed on the same point. The e2e suite inserts by clicking, so
  // nothing caught it.
  function handleDragStart(event: React.DragEvent<HTMLButtonElement>) {
    if (!metadata) return;
    setActiveDragBlock(metadata.name, metadata.label ?? label);
    event.dataTransfer.setData(DND_BLOCK_TYPE, encodeBlockPayload(metadata.name));
    event.dataTransfer.setData("text/plain", metadata.name);
    event.dataTransfer.effectAllowed = "copy";

    const dragImage = document.createElement("span");
    dragImage.textContent = title;
    dragImage.style.cssText =
      "position:absolute;top:-9999px;left:-9999px;padding:4px 8px;background:#333;" +
      "color:#fff;border-radius:4px;font-size:12px;pointer-events:none;";
    document.body.appendChild(dragImage);
    event.dataTransfer.setDragImage(dragImage, 0, 0);
    setTimeout(() => dragImage.remove(), 0);
  }

  return (
    <button
      type="button"
      className="schematic-toolbar__component"
      title={`Insert ${title} — click, or drag onto the sheet`}
      aria-label={`Insert ${title}`}
      draggable={Boolean(metadata)}
      onDragStart={handleDragStart}
      onDragEnd={() => setActiveDragBlock(null)}
      onClick={handleClick}
    >
      {metadata ? (
        <span className="schematic-toolbar__component-preview" aria-hidden="true">
          <BlockSymbol
            metadata={metadata}
            rotation={0}
            mirror="none"
            params={defaultParams}
            showLabels={false}
          />
        </span>
      ) : (
        <span className="schematic-toolbar__component-fallback">{label}</span>
      )}
    </button>
  );
}

// ── Main toolbar ─────────────────────────────────────────────────────────────

export interface SchematicToolbarProps {
  onAction: (actionId: string) => void;
}

/**
 * The Schematic-tab-only *content* of the single toolbar row: zoom,
 * clipboard, component insertion, canvas tools (select/wire/label/text/
 * pan), and block transforms. Rendered inline by shell/MainToolbar.tsx
 * (via shell/ActiveTabToolbar.tsx), appended after the always-visible
 * File/Run controls in the same row — not a separate toolbar of its own —
 * only while the Schematic editor tab is active. See canvas/register.ts.
 */
export function SchematicToolbar({ onAction }: SchematicToolbarProps) {
  const canvasTool = useUiStore((state) => state.canvasTool);
  const annotationTool = useUiStore((state) => state.annotationTool);
  const showNetNames = useUiStore((state) => state.showNetNames);
  const inspectorVisible = useUiStore((state) => state.secondarySideBarVisible);
  const [wireColorsOpen, setWireColorsOpen] = useState(false);

  return (
    <>
      {/* ── Sheet settings (#496) ── These three were reachable only by Ctrl+B (which VS Code
          also binds to its sidebar), the command palette and F8, with nothing on screen to say
          they exist. First in the row, so a narrow window moves the zoom and
          clipboard buttons behind the overflow menu before these. */}
      <Btn
        title={tip(
          "Open the Build Plan: the steps that compile the sheet's C Script blocks",
          "simulate.build",
        )}
        label="Build Plan"
        showLabel
        onClick={() => onAction("simulate.build")}
      >
        <WrenchIcon />
      </Btn>
      <Btn
        title="Open the Model Parameters (.PARAM): the names every {expression} on the sheet refers to"
        label="Parameters"
        showLabel
        onClick={() => onAction("simulate.params")}
      >
        <SlidersIcon />
      </Btn>
      <Btn
        title={tip(
          "Show or hide the Inspector: the selected block's fields, source and build step",
          "shell.toggle-secondary",
        )}
        label="Inspector"
        showLabel
        active={inspectorVisible}
        onClick={() => onAction("inspector.toggle")}
      >
        <PanelRightIcon />
      </Btn>

      <Sep />

      {/* ── Zoom ── */}
      <Btn title="Zoom In  +" label="Zoom In" onClick={() => onAction("view.zoom-in")}>
        <ZoomInIcon />
      </Btn>
      <Btn title="Zoom Out  -" label="Zoom Out" onClick={() => onAction("view.zoom-out")}>
        <ZoomOutIcon />
      </Btn>
      <Btn title="Fit diagram to window" label="Fit" onClick={() => onAction("view.fit-diagram")}>
        <MaximizeIcon />
      </Btn>

      <Sep />

      {/* ── Edit ── */}
      <Btn title="Copy  Ctrl+C" label="Copy" onClick={() => onAction("clipboard.copy")}>
        <CopyIcon />
      </Btn>
      <Btn title="Paste  Ctrl+V" label="Paste" onClick={() => onAction("clipboard.paste")}>
        <ClipboardIcon />
      </Btn>
      <Btn
        title="Delete selection  Del"
        label="Delete selection"
        onClick={() => onAction("selection.delete")}
      >
        <TrashIcon />
      </Btn>

      <Sep />

      {/* ── Canvas workbench / Transform ── */}
      {/* `data-toolbar-group`: when the row runs out of width this whole div
          moves behind the ⋯ button, and the menu lists its five tools one by
          one rather than offering a single entry named after the container. */}
      <div
        className="editor-workbench schematic-toolbar__workbench"
        data-toolbar-group="Canvas tools"
        aria-label="Canvas workbench toolbar"
      >
        <button
          type="button"
          title="Select tool: click and drag blocks to move them. Also the way back to normal interaction after using Wire, Pan, or Text."
          aria-pressed={canvasTool === "select" && annotationTool === null}
          className={canvasTool === "select" && annotationTool === null ? "is-active" : undefined}
          onClick={() => {
            useUiStore.getState().setCanvasTool("select");
            useUiStore.getState().setAnnotationTool(null);
          }}
        >
          Select
        </button>
        <button
          type="button"
          title="Wire tool: draw wires with manual bend points — click empty canvas while drawing to add a waypoint. (Dragging directly from a port to another port works in any mode, but without manual waypoints.)"
          aria-pressed={canvasTool === "wire"}
          className={canvasTool === "wire" ? "is-active" : undefined}
          onClick={() => {
            useUiStore.getState().setCanvasTool("wire");
            useUiStore.getState().setAnnotationTool(null);
          }}
        >
          Wire
        </button>
        <button
          type="button"
          title="Label tool: click a wire to name it — the name is shown next to the wire."
          aria-pressed={canvasTool === "label"}
          className={canvasTool === "label" ? "is-active" : undefined}
          onClick={() => {
            useUiStore.getState().setCanvasTool("label");
            useUiStore.getState().setAnnotationTool(null);
          }}
        >
          Label
        </button>
        <button
          type="button"
          aria-label="Add text annotation"
          title="Add a text note to the sheet. A note is never compiled: it does not reach the netlist."
          aria-pressed={annotationTool === "text"}
          className={annotationTool === "text" ? "is-active" : undefined}
          onClick={() => {
            if (annotationTool === "text") {
              useUiStore.getState().setAnnotationTool(null);
              useUiStore.getState().setCanvasTool("select");
              return;
            }
            useUiStore.getState().setCanvasTool("annotate");
            useUiStore.getState().setAnnotationTool("text");
          }}
        >
          Text
        </button>
        <button
          type="button"
          title="Pan tool: click and drag anywhere — even on top of a block — to pan the view without any risk of accidentally moving a component. Useful in a dense schematic."
          aria-pressed={canvasTool === "pan"}
          className={canvasTool === "pan" ? "is-active" : undefined}
          onClick={() => {
            useUiStore.getState().setCanvasTool("pan");
            useUiStore.getState().setAnnotationTool(null);
          }}
        >
          Pan
        </button>
      </div>
      {/* #502: the probe tools. Their own group, after the tools: a narrow window moves them
          behind the overflow menu before Select, Wire and Label. Each stays armed until Esc. */}
      <div
        className="editor-workbench schematic-toolbar__workbench schematic-toolbar__probes"
        data-toolbar-group="Probes"
        aria-label="Probe tools"
      >
        <button
          type="button"
          aria-label="Voltage probe"
          title="Voltage probe: click a wire to plot its node's voltage on the selected axes of the Waveforms viewer. Alt+click two wires for the difference V(a)-V(b). Stays armed until Esc."
          aria-pressed={canvasTool === "probe-v"}
          className={canvasTool === "probe-v" ? "is-active" : undefined}
          onClick={() => {
            useUiStore.getState().setCanvasTool(canvasTool === "probe-v" ? "select" : "probe-v");
            useUiStore.getState().setAnnotationTool(null);
          }}
        >
          V probe
        </button>
        <button
          type="button"
          aria-label="Current probe"
          title="Current probe: click a part to plot the current through it on the selected axes of the Waveforms viewer. Stays armed until Esc."
          aria-pressed={canvasTool === "probe-i"}
          className={canvasTool === "probe-i" ? "is-active" : undefined}
          onClick={() => {
            useUiStore.getState().setCanvasTool(canvasTool === "probe-i" ? "select" : "probe-i");
            useUiStore.getState().setAnnotationTool(null);
          }}
        >
          I probe
        </button>
      </div>

      <Sep />

      {/* ── Components ── After the tools and probes (#502): a narrow window moves the last of
          these quick-insert symbols behind the overflow menu first. Every one of them is also in
          the library and in Quick insert, which the tools are not. */}
      {SPICE_COMPONENTS.map(({ label, title, type }) => (
        <ComponentBtn key={type} type={type} label={label} title={title} />
      ))}

      <Sep />
      <Btn
        title={tip("Rotate clockwise", "transform.rotate-cw")}
        label="Rotate CW"
        onClick={() => onAction("transform.rotate-cw")}
      >
        <RotateCwIcon />
      </Btn>
      <Btn
        title={tip("Rotate counter-clockwise", "transform.rotate-ccw")}
        label="Rotate CCW"
        onClick={() => onAction("transform.rotate-ccw")}
      >
        <RotateCcwIcon />
      </Btn>
      <Btn
        title={tip("Flip horizontal", "transform.flip")}
        label="Flip H"
        onClick={() => onAction("transform.flip")}
      >
        <FlipHIcon />
      </Btn>
      <Btn
        title={tip("Flip vertical", "transform.flip-v")}
        label="Flip V"
        onClick={() => onAction("transform.flip-v")}
      >
        <FlipVIcon />
      </Btn>

      <Sep />

      {/* ── View ── */}
      <Btn
        title="Wire colors: customize electrical/signal wire colors"
        label="Wire Colors"
        onClick={() => setWireColorsOpen(true)}
      >
        <PaletteIcon />
      </Btn>
      {/* #532: a view setting, not a tool, so it sits here rather than in the tool group,
          which a narrow window moves behind the overflow menu as a whole. */}
      <button
        type="button"
        aria-label="Net names"
        title="Net names: show every node's name on the sheet. A node nobody named shows the part and pin it is on, such as C1.p. Double-click a wire to name its node."
        aria-pressed={showNetNames}
        className={showNetNames ? "is-active" : undefined}
        onClick={() => useUiStore.getState().setShowNetNames(!showNetNames)}
      >
        Net names
      </button>
      <div data-toolbar-ignore="">
        {wireColorsOpen ? <WireColorsDialog onClose={() => setWireColorsOpen(false)} /> : null}
      </div>
    </>
  );
}

export default SchematicToolbar;
