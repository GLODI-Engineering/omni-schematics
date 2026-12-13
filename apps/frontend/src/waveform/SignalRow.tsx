import type { DragEvent } from "react";

import { labelOf } from "../results/signal-labels";
import { useWaveformStore } from "../store/waveform";
import { requestLocate } from "./locate-request";

export interface SignalMeta {
  quantity: string;
  unit: string;
}

export interface SignalRowProps {
  simId: string;
  signalName: string;
  meta?: SignalMeta;
  onContextMenu: (event: MouseEvent, simId: string, signalName: string) => void;
}

const QUANTITY_ICONS: Record<string, string> = {
  voltage: "V",
  current: "A",
  power: "W",
  frequency: "Hz",
  resistance: "Ω",
  dimensionless: "#",
};

function quantityIcon(quantity: string): string {
  return QUANTITY_ICONS[quantity] ?? "~";
}

export function SignalRow({ simId, signalName, meta, onContextMenu }: SignalRowProps) {
  // #531, #532: shown in the drawing's words; the engine's name is the tooltip and stays the
  // signal's identity for dragging and plotting.
  const label = useWaveformStore((s) => labelOf(s.signalLabels.get(simId), signalName));
  const quantity = meta?.quantity ?? "–";
  const unit = meta?.unit ?? "–";
  const icon = quantity !== "–" ? quantityIcon(quantity) : "~";

  function handleDragStart(event: DragEvent<HTMLDivElement>) {
    event.dataTransfer.effectAllowed = "copy";
    // "application/x-signal" — a distinct MIME key from the axes-header's
    // own "text/plain" axes-link drag (see Axes.tsx's handleDrop), so a
    // drop target can tell "a signal was dropped" from "an axes was
    // dropped" without guessing from the payload shape (FE-160: the two
    // used to collide on "text/plain", so dropping a signal was silently
    // misread as an axes id).
    event.dataTransfer.setData("application/x-signal", JSON.stringify({ simId, signalName }));
  }

  function handleContextMenu(event: React.MouseEvent<HTMLDivElement>) {
    event.preventDefault();
    onContextMenu(event.nativeEvent, simId, signalName);
  }

  return (
    <div
      className="signal-row"
      draggable
      onDragStart={handleDragStart}
      onContextMenu={handleContextMenu}
      // #531: a click, or Enter on the focused row, shows where the signal is on the schematic.
      role="button"
      tabIndex={0}
      onClick={() => requestLocate(signalName)}
      onKeyDown={(event) => {
        if (event.key === "Enter") requestLocate(signalName);
      }}
      title={`${label === signalName ? signalName : `${label}\nengine name: ${signalName}`}\nClick to show it on the schematic`}
    >
      <span className="signal-row__icon" aria-label={`quantity: ${quantity}`}>
        {icon}
      </span>
      <span className="signal-row__name">{label}</span>
      <span className="signal-row__unit">{unit}</span>
    </div>
  );
}

export default SignalRow;
