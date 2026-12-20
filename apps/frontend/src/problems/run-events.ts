/**
 * Show what a run *found* in the Problems panel.
 *
 * The engine reports a rating exceeded, a dead time too short, a volt-second
 * balance drifting, as one record per line beside the waveform. Until #182
 * nothing read that file; until #159 nothing asked the solver to write it at
 * all, so every finding of every run was discarded into a temporary directory
 * that went away with the run (#68).
 *
 * These are not compile failures and not solver failures — a run that reports
 * them usually exits 0 — so they are their own producer here, namespaced the
 * way `compiler-notes.ts` and `port-validation.ts` are: publishing replaces
 * only this module's entries and leaves a compile's notes and a run's
 * validation errors alone.
 */

import type { RunEventSummary, RunProvenance } from "@gensim/webview-protocol";

import {
  type SignalOriginIndex,
  blocksOfTarget,
  formatBlockPath,
  indexProvenance,
} from "../results/signal-origins";
import { useIpcStore } from "../store";

/** Problems this module owns; everything else in the panel is left alone. */
const OWNED = /^run-event:/;

type Severity = "error" | "warning" | "info";

/**
 * The engine's severities onto the panel's three.
 *
 * `fatal` has nowhere else to go: the panel has no fifth level, and showing a
 * fatal as a warning would be the one mistranslation that matters.
 */
function severityFor(raw: string): Severity {
  return raw === "error" || raw === "fatal" ? "error" : raw === "warning" ? "warning" : "info";
}

/**
 * Where the event happened, in the words of whoever has to go and fix it.
 *
 * An event's `target` is a **netlist name** -- an L0 name, in the output contract's terms -- and
 * a netlist name is not something on the canvas. `DSW` is the card the compiler emitted for a
 * block the user called `SW`, and until #70 the panel said `DSW` and left the reader to work
 * out which symbol that was. When the compile's map resolves the name, the block id is given
 * beside it; the netlist name is kept rather than replaced, because it is what the Output panel,
 * the `events.jsonl` and the deck itself all say.
 *
 * A name that does not resolve is shown bare. There is no third option: a guess at the symbol
 * is the placeholder this issue is about.
 */
function targetPhrase(target: string, origins: SignalOriginIndex | null): string {
  if (!target) return "";
  const blocks = blocksOfTarget(origins, target);
  if (!blocks) return ` on ${target}`;
  // A single top-level block is the ordinary case and reads as one thing; a path says which
  // subsheet to open, which is the only way a nested block can be found.
  return ` on ${target} (${formatBlockPath(blocks)})`;
}

/** One line, naming the rule, what it watched, and by how much it was missed. */
export function describeRunEvent(
  event: RunEventSummary,
  origins: SignalOriginIndex | null = null,
): string {
  const unit = event.unit ? ` ${event.unit}` : "";
  const where = targetPhrase(event.target, origins);
  const why = event.detail ? ` — ${event.detail}` : "";
  return (
    `${event.rule}${where}: ${event.value}${unit} against a limit of ${event.limit}${unit} ` +
    `at t = ${event.time} s${why}`
  );
}

export function runEventProblems(
  events: readonly RunEventSummary[],
  options: { total?: number; provenance?: RunProvenance | null } = {},
): Array<{ id: string; severity: Severity; message: string; blockId?: string; time?: number }> {
  const origins = indexProvenance(options.provenance);
  const problems: Array<{
    id: string;
    severity: Severity;
    message: string;
    blockId?: string;
    time?: number;
  }> = events.map((event, index) => {
    // #555: a target that resolves to one top-level block is the block a click selects. A
    // nested one is not on the sheet that is open, so it is named but not selected.
    const blocks = event.target ? blocksOfTarget(origins, event.target) : null;
    return {
      id: `run-event:${index}`,
      severity: severityFor(event.severity),
      message: describeRunEvent(event, origins),
      ...(blocks?.length === 1 ? { blockId: blocks[0] } : {}),
      // #357: the instant, so the entry can take the plot there. The event's
      // interpolated crossing -- the same number its marker is drawn at --
      // rather than the step boundary, so the two agree.
      ...(Number.isFinite(event.time) ? { time: event.time } : {}),
    };
  });
  const total = options.total ?? events.length;
  if (total > events.length) {
    // A truncated list presented as complete is worse than a short one, which
    // is the same reason `event-log.ts` counts its unreadable lines rather
    // than dropping them.
    problems.push({
      id: "run-event:more",
      severity: "info",
      message: `and ${total - events.length} more event(s) — see the Output panel and the run's events.jsonl`,
    });
  }
  return problems;
}

/**
 * Replace this module's entries with `events`.
 *
 * Called on every finished run, including one that found nothing — that is
 * what clears the previous run's findings, so a rating exceeded never outlives
 * the edit that fixed it.
 */
export function publishRunEvents(
  events: readonly RunEventSummary[],
  options: { total?: number; provenance?: RunProvenance | null } = {},
): void {
  const ipc = useIpcStore.getState();
  const others = ipc.problems.filter((problem) => !OWNED.test(problem.id));
  const mine = runEventProblems(events, options);
  if (others.length === ipc.problems.length && mine.length === 0) return;
  ipc.setProblems([...others, ...mine]);
}
