/**
 * A refused run's notification buttons, applied in the editor that owns the document (#539).
 */
import type { RefusalAction } from "@gensim/webview-protocol";
import { useGraphStore, useUiStore } from "../store";
import { useToastStore } from "../store/toast";

export function applyRefusalAction(action: RefusalAction): void {
  if (action.kind === "set-measurement-field") {
    const graph = useGraphStore.getState();
    const simulation = graph.document.model.simulation;
    const measurements = simulation.measurements ?? [];
    if (!measurements.some((entry) => entry.name === action.measurement)) {
      useToastStore
        .getState()
        .pushToast(`The sheet has no measurement named ${action.measurement} any more.`);
      return;
    }
    graph.transact("use the suggested signal", () => {
      graph.setSimulation({
        ...simulation,
        measurements: measurements.map((entry) =>
          entry.name === action.measurement ? { ...entry, [action.field]: action.value } : entry,
        ),
      });
    });
    useToastStore
      .getState()
      .pushToast(`${action.measurement} now reads ${action.value}. Run again to measure it.`);
    return;
  }
  useUiStore.getState().openSimulationDialog({
    tab: "measurements",
    flag:
      action.measurement === undefined
        ? null
        : { measurement: action.measurement, ...(action.field ? { field: action.field } : {}) },
  });
}
