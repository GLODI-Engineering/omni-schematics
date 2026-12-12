/** #539: a refused run's buttons, applied in the editor. */
import { beforeEach, describe, expect, it } from "vitest";
import { useGraphStore, useUiStore } from "../store";
import { applyRefusalAction } from "./refusal-action";

describe("a refused run's buttons (#539)", () => {
  beforeEach(() => {
    const graph = useGraphStore.getState();
    const document = structuredClone(graph.document);
    document.model.simulation = {
      ...document.model.simulation,
      measurements: [
        { name: "vout_avg", type: "avg", out: "V(n_cout_p)", from: 1e-3 },
        { name: "il_max", type: "max", out: "I(l1)" },
      ],
    };
    graph.loadDocument(document);
    useUiStore.setState({ simulationDialog: null });
  });

  it("the fix sets the named field of the named measurement, and undoes in one step", () => {
    applyRefusalAction({
      kind: "set-measurement-field",
      measurement: "vout_avg",
      field: "out",
      value: "V(Vout)",
    });
    const read = () => useGraphStore.getState().document.model.simulation.measurements ?? [];
    expect(read()[0]).toEqual({ name: "vout_avg", type: "avg", out: "V(Vout)", from: 1e-3 });
    expect(read()[1]?.out).toBe("I(l1)");
    useGraphStore.getState().undo();
    expect(read()[0]?.out).toBe("V(n_cout_p)");
  });

  it("Open Measurements opens the dialog on that tab with the row flagged", () => {
    applyRefusalAction({ kind: "open-measurements", measurement: "vout_avg", field: "out" });
    expect(useUiStore.getState().simulationDialog).toEqual({
      tab: "measurements",
      flag: { measurement: "vout_avg", field: "out" },
    });
  });
});
