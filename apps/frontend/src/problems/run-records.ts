/**
 * Show a completed run's L4 records in the webview's Problems tab (#404).
 *
 * The host reads the run's event stream and puts each engine record (#390) in VS Code's Problems
 * panel. Until #404 nothing brought them here as well, so after a run whose only finding was a
 * `table-input-out-of-range` warning the toast said "see Problems" beside a tab that did not list
 * it. The records ride back on the run's result, already lifted to their drawn blocks (#399), and
 * this module is their producer in this panel, namespaced like `run-events.ts`: publishing
 * replaces only its own entries.
 *
 * A failed run is not handled here. `reportRunFailure` replaces the panel with the failure, whose
 * text is already its record's (`RunResult.detail`).
 */

import { type Diagnostic, describeDiagnostic } from "@gensim/webview-protocol";

import { useIpcStore } from "../store";

/** Problems this module owns; everything else in the panel is left alone. */
const OWNED = /^run-record:/;

/**
 * One entry per record. The code leads the text because this panel, unlike VS Code's, has no
 * field for it.
 */
export function runRecordProblems(
  records: readonly Diagnostic[],
): Array<{ id: string; severity: "error" | "warning"; message: string; blockId?: string }> {
  return records.map((record, index) => {
    // #555: a record about one drawn block selects it; one about several (a relationship) is
    // about none of them alone.
    const blocks = record.where?.blocks;
    return {
      id: `run-record:${index}`,
      severity: record.severity,
      message: `${record.code}: ${describeDiagnostic(record)}`,
      ...(blocks?.length === 1 && blocks[0] ? { blockId: blocks[0] } : {}),
    };
  });
}

/**
 * Replace this module's entries with `records`.
 *
 * Called on every completed run, including one with none: that is what clears the last run's.
 */
export function publishRunRecords(records: readonly Diagnostic[]): void {
  const ipc = useIpcStore.getState();
  const others = ipc.problems.filter((problem) => !OWNED.test(problem.id));
  const mine = runRecordProblems(records);
  if (others.length === ipc.problems.length && mine.length === 0) return;
  ipc.setProblems([...others, ...mine]);
}
