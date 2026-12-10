/**
 * A run's L4 records, as Problems entries (#390).
 *
 * `general-simulator` appends a `"record": "diagnostic"` to the run's event stream for every
 * failure and for a completed run with a warning (its output contract, "Where a record goes").
 * Before this, those records reached the Output channel and nothing else: a
 * `sample-period-below-step` warning was a line that scrolled away, and a failed run's record was
 * never read at all, so its Problems entry was whatever the transcript parser made of stderr --
 * labelled by a prose test, with no code.
 *
 * ## One failure, one entry
 *
 * A failed run reports itself twice: `error: <message>` on stderr, and a record whose `message`
 * is that same sentence (the contract's rule 1, "stderr is unchanged": the CLI prints
 * `error: {failure.message}` and writes the same `failure.message` into the record). The
 * transcript reading of stderr keeps what only it has -- the Python traceback after the line and
 * the file and line found in it. The record has what stderr cannot carry: the stable `code`, the
 * severity as data, and the place and instant.
 *
 * So the two are joined, not listed side by side. The key is the sentence: the record's first
 * line, read the way `readSolverFailures` reads the stderr line. Equality, not parsing -- nothing
 * here looks inside the message. When they join, the record decides the entry's `code` and
 * severity and adds what else it knows; when a record matches no stderr failure it is an entry of
 * its own. Every warning is that case: the engine prints it as `warning: <message>`, and the
 * transcript reader takes only `error:` lines for failures.
 */
import { solverSentence } from "./code-block-failure";
import type { Failure } from "./code-diagnostics";
import {
  type Diagnostic,
  describeDiagnostic,
  diagnosticBlocks,
  diagnosticDetail,
} from "./diagnostic";

/**
 * The transcript's failures with this run's records folded in.
 *
 * Order: the transcript's own, in the order it found them, then each record that joined none.
 * A record joins at most one transcript failure, and a transcript failure at most one record.
 */
export function withSolveRecords(
  failures: readonly Failure[],
  records: readonly Diagnostic[],
): Failure[] {
  const merged = failures.map((failure) => ({ ...failure }));
  const unjoined: Failure[] = [];

  for (const record of records) {
    const sentence = solverSentence(record.message.split("\n")[0] ?? "");
    const twin = merged.find(
      (failure) =>
        failure.origin === "solver" && failure.code === undefined && failure.message === sentence,
    );
    const blocks = diagnosticBlocks(record);

    if (twin === undefined) {
      unjoined.push({
        message: describeDiagnostic(record),
        origin: "solver",
        code: record.code,
        severity: record.severity,
        ...(blocks[0] === undefined ? {} : { block: blocks[0] }),
      });
      continue;
    }

    twin.code = record.code;
    twin.severity = record.severity;
    const extra = diagnosticDetail(record);
    if (extra.length > 0) {
      twin.detail = [twin.detail, extra.join("\n")]
        .filter((part) => part !== undefined)
        .join("\n\n");
    }
    if (twin.block === undefined && blocks[0] !== undefined) {
      twin.block = blocks[0];
    }
  }

  return [...merged, ...unjoined];
}
