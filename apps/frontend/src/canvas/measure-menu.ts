/**
 * The Measure entries of the sheet's right-click menu (#503): RMS, average, ... of what was
 * clicked, each adding a row to the sheet's measurements and opening the panel on it.
 *
 * - A wire measures its node's voltage, or the value a signal wire carries.
 * - A part measures the current the engine records for it: one entry for most parts, one per
 *   winding for a transformer or coupled inductors. A part with no current is refused, with the
 *   reason; nothing is ever added to the drawing to give it one.
 * - A probe measures what it plots.
 *
 * Only on the top sheet: the run's names are the top sheet's, and a node inside a subsystem
 * reaches the netlist under a prefixed name the drawing does not show.
 */
import { engineIfLoaded } from "../engine/engine";
import {
  QUICK_MEASURES,
  type SheetTarget,
  addQuickMeasurement,
  compileForMeasure,
  signalOnSheet,
} from "../simulation/quick-measure";
import { useGraphStore } from "../store";
import type { ContextMenuItem } from "./ContextMenu";

/** At most this many Measure entries for one part: a three-winding part has three. */
const MAX_ENTRIES = 4;

function entryFor(signal: string): ContextMenuItem {
  return {
    label: `Measure ${signal}`,
    children: QUICK_MEASURES.map((choice) => ({
      label: choice.label,
      onSelect: () => addQuickMeasurement(choice.id, signal),
    })),
  };
}

export function measureMenuItems(
  target: SheetTarget,
  hierarchyPath: readonly string[],
): ContextMenuItem[] {
  if (hierarchyPath.length > 0) {
    return [
      {
        label: "Measure",
        disabled: true,
        title: "Measure from the top sheet: the run names what is inside a subsystem differently.",
      },
    ];
  }
  const engine = engineIfLoaded();
  if (!engine) {
    return [{ label: "Measure", disabled: true, title: "The compiler is still loading." }];
  }
  const model = useGraphStore.getState().document.model;
  const got = signalOnSheet(model, target, compileForMeasure(engine, model));
  if ("refusal" in got) return [{ label: "Measure", disabled: true, title: got.refusal }];
  return [got.signal, ...(got.more ?? [])].slice(0, MAX_ENTRIES).map(entryFor);
}
