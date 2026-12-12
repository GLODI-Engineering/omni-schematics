import { describe, expect, it } from "vitest";

import { createEmptyDocument } from "../file/file-ops";
import type { ModelDocument } from "../model/types";
import { ignoredSettingsNotice, ignoredSimulationSettings } from "./ignored-settings";

function withSimulation(simulation: Record<string, unknown>): ModelDocument {
  const doc = createEmptyDocument();
  doc.model.simulation = simulation as ModelDocument["model"]["simulation"];
  return doc;
}

describe("settings a sheet carries that no run reads (#493, #494)", () => {
  it("says nothing for a sheet with a plain TRAN", () => {
    const doc = withSimulation({ analyses: [{ id: "t", type: "TRAN", t_end: 1, t_step: 1e-3 }] });
    expect(ignoredSimulationSettings(doc)).toEqual([]);
    expect(ignoredSettingsNotice(doc)).toBeNull();
  });

  it("names solver tolerances, uic and an AC or DC analysis", () => {
    const doc = withSimulation({
      solver_options: { reltol: 1e-4, method: "gear" },
      analyses: [
        { id: "t", type: "TRAN", t_end: 1, t_step: 1e-3, uic: true },
        { id: "a", type: "AC", sweep: "DEC", n_points: 10, f_start: 1, f_end: 1e3 },
        { id: "d", type: "DC", source: "v1", start: 0, stop: 1, step: 0.1 },
      ],
    });
    const notes = ignoredSimulationSettings(doc);
    expect(notes).toHaveLength(3);
    expect(notes[0]).toMatch(/solver tolerances and method are ignored/);
    expect(notes[1]).toMatch(/uic flag is ignored/);
    expect(notes[2]).toMatch(/AC and DC analysis does not run/);
  });

  it("ignores an empty solver block, which says nothing", () => {
    expect(ignoredSimulationSettings(withSimulation({ solver: {} }))).toEqual([]);
  });
});
