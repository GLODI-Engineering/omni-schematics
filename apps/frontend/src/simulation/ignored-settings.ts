/**
 * The simulation settings a sheet may carry that no run reads (#493, #494).
 *
 * The editor no longer offers them, but files written before that, or by a
 * script, can still hold them. They are kept as they are -- a load and a save
 * do not drop anything -- and the person opening the file is told once that
 * they have no effect, rather than being left to believe they do.
 */
import type { ModelDocument } from "../model/types";

const RUN_ANALYSES = new Set(["TRAN", "OP"]);

function hasValues(value: unknown): boolean {
  return typeof value === "object" && value !== null && Object.keys(value).length > 0;
}

/** One sentence per kind of ignored setting, in a stable order; empty when there is none. */
export function ignoredSimulationSettings(document: ModelDocument): string[] {
  const simulation = document.model.simulation ?? {};
  const notes: string[] = [];
  const record = simulation as Record<string, unknown>;
  if (hasValues(record.solver) || hasValues(record.solver_options)) {
    notes.push(
      "Its solver tolerances and method are ignored: a run uses a fixed step, the analysis's t_step.",
    );
  }
  const analyses = simulation.analyses ?? [];
  if (analyses.some((analysis) => (analysis as Record<string, unknown>).uic === true)) {
    notes.push("Its uic flag is ignored: a run always starts from the sheet's initial conditions.");
  }
  const unrun = [...new Set(analyses.map((a) => a.type).filter((type) => !RUN_ANALYSES.has(type)))];
  if (unrun.length > 0) {
    notes.push(`Its ${unrun.join(" and ")} analysis does not run: this engine runs TRAN and OP.`);
  }
  return notes;
}

/** The toast text for a sheet's ignored settings, or null when there are none. */
export function ignoredSettingsNotice(document: ModelDocument): string | null {
  const notes = ignoredSimulationSettings(document);
  return notes.length === 0 ? null : `This sheet carries settings no run reads. ${notes.join(" ")}`;
}
