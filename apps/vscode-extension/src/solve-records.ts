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
 *
 * ## Which drawn block a record is about (#399)
 *
 * A solve record says where in netlist terms -- `where.element`, the card's name -- and the canvas
 * marks drawn blocks, `where.blocks`. The engine cannot fill `blocks`: it never saw the sheet.
 * The compile did, and its identity map (`RunRequest.provenance`, #70) is what crosses the gap.
 * {@link liftRecordsToBlocks} fills `where.blocks` from it, and from then on a solve record is
 * marked exactly as a compile record is: `diagnosticBlocks` reads `where.blocks`, the failure
 * carries the block, and `faultedBlocks` marks it at the record's own severity. A card inside a
 * subcircuit instance is lifted to the instance, and its whole path goes to the canvas beside
 * it (#401), so each level the user opens marks the block holding the fault.
 */
import type { RunProvenance } from "@gensim/webview-protocol";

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

/**
 * The block path the compile's map gives for a netlist element, or `null` when it gives none.
 *
 * The element half of the webview's `indexProvenance` + `blocksOfTarget`
 * (`apps/frontend/src/results/signal-origins.ts`), which is how a run event's `target` reaches a
 * block. It is restated here rather than imported for the reason `diagnostic.ts` gives: this
 * extension ships without `node_modules`, and nothing outside `src/` is in the `.vsix`.
 * `solve-records.test.ts` runs both over the same maps and asserts they answer alike, which is
 * what keeps this one mapping rather than two. The rules are that module's: case-insensitive,
 * the first entry to claim a name wins, and an entry with no blocks is not an entry.
 */
export function blockPathOfElement(
  provenance: RunProvenance | null | undefined,
  element: string,
): string[] | null {
  const wanted = element.trim().toLowerCase();
  if (wanted === "") return null;
  for (const entry of provenance?.elements ?? []) {
    if (!entry || typeof entry.element !== "string" || !entry.blocks?.length) continue;
    if (entry.element.toLowerCase() === wanted) return [...entry.blocks];
  }
  return null;
}

/**
 * Each record with `where.blocks` filled from the run's map, where the map names its element.
 *
 * The block named is the one **drawn on the top sheet**: the element's own block for a card at
 * the top level, and the subcircuit instance holding it for a card inside one (#401). A path of
 * `["X1", "TBL"]` names `X1`, a real drawn block that contains the fault, and never `TBL`: that
 * id belongs to a block on the definition's body, and the same id may name a different block on
 * the top sheet. The whole path still reaches the canvas, through {@link instanceFaults}, which is
 * how the inner block is marked once the instance is opened.
 *
 * A record is left exactly as it came when:
 *
 *  - it already names its blocks: the producer said, and that is better than a lookup;
 *  - it names no element (`lcp` says nothing about where), or only a net, which is every port on
 *    a node and not one block;
 *  - the map does not name the element. An imported deck has no map at all, and contract rule 3
 *    says absence means "not known": the record is still a Problems entry naming its element,
 *    and nothing on the canvas is marked. Guessing the block from the name is what #70 removed,
 *    because `gsim-core` makes blocks `load` and `Rload` both the card `Rload`.
 */
export function liftRecordsToBlocks(
  records: readonly Diagnostic[],
  provenance: RunProvenance | null | undefined,
): Diagnostic[] {
  return records.map((record) => {
    const where = record.where;
    if (where?.element === undefined || where.blocks !== undefined) return record;
    const top = blockPathOfElement(provenance, where.element)?.[0];
    if (top === undefined) return record;
    return { ...record, where: { ...where, blocks: [top] } };
  });
}

/**
 * The canvas marks for records about an element inside a subcircuit instance, each with the
 * compile's whole identity path (#401).
 *
 * `faultedBlocks` already marks the instance on the top sheet, through the `where.blocks` that
 * {@link liftRecordsToBlocks} gave the record. This adds what a block id alone cannot say: where
 * inside the instance the fault is. The webview marks, at each level the user has opened, the
 * block on that level that the path passes through, so `TBL` is marked inside `X1` and a `TBL`
 * on the top sheet, or inside `X2`, is not.
 *
 * Only paths of two or more ids: a top-level card's path is its block id, which `faultedBlocks`
 * has already sent.
 */
export function instanceFaults(
  records: readonly Diagnostic[],
  provenance: RunProvenance | null | undefined,
): { id: string; severity: "error" | "warning"; path: string[] }[] {
  const out: { id: string; severity: "error" | "warning"; path: string[] }[] = [];
  for (const record of records) {
    const element = record.where?.element;
    if (element === undefined) continue;
    const path = blockPathOfElement(provenance, element);
    if (path === null || path.length < 2) continue;
    out.push({
      id: path[0] as string,
      severity: record.severity === "warning" ? "warning" : "error",
      path,
    });
  }
  return out;
}
