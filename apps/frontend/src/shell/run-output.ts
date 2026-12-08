/**
 * Forward a run's output to the extension host, for VS Code's Output panel.
 *
 * #139. What the webview knows about a run — the netlist it compiled, a sheet
 * that would not compile — is known only to the webview, so the host sees
 * nothing of it unless it is told. Everything here is additive: output still
 * goes to the webview's own Output tab exactly as before, because that tab is
 * the only one a browser-hosted shell has.
 *
 * Outside a VS Code host -- the Playwright harness, the dev server -- this is
 * inert rather than an error. There is no panel to write to, and a run in that
 * shell is not broken for the lack of one.
 */
import type {
  Diagnostic,
  RunOutputLine,
  RunOutputSeverity,
  RunOutputSource,
} from "@gensim/webview-protocol";

import { isVsCodeHost, postToHost } from "../ipc/vscode-host";

export type { RunOutputLine, RunOutputSeverity, RunOutputSource };

/**
 * Send lines to the host, if there is one.
 *
 * Batched rather than one message per line: a run emits thousands of lines and
 * each `postMessage` is a structured-clone hop across the webview boundary.
 */
export function reportRunOutput(lines: readonly RunOutputLine[]): void {
  if (lines.length === 0 || !isVsCodeHost()) {
    return;
  }
  postToHost({ type: "gsim/output", lines: [...lines] });
}

/** One line, for the many call sites that have exactly one. */
/**
 * Tell the host the sheet did not compile, so the refusal reaches the Problems panel (#260).
 *
 * Separate from `reportRunOutput` because it is a different claim: those are lines for a
 * channel, and this is a failure with a place to go. The host clears the last run's entries
 * and puts this one on the `.gsim_sch`, which is where a failure with no file of its own
 * belongs.
 *
 * `diagnostic` is the engine's L4 record when the refusal carried one (#356) — the host reads
 * its `code`, `where` and `fields` instead of parsing this `message`. `null` is a real answer
 * and is sent as nothing: a refusal with no record keeps the message alone, which is what the
 * panel showed before the record existed.
 */
export function reportCompileFailure(
  message: string,
  diagnostic: Diagnostic | null = null,
  source?: string,
): void {
  if (!isVsCodeHost()) {
    return;
  }
  postToHost({
    type: "gsim/compileFailed",
    message,
    ...(diagnostic === null ? {} : { diagnostic }),
    ...(source === undefined ? {} : { source }),
  });
}

export function reportRunLine(
  source: RunOutputSource,
  severity: RunOutputSeverity,
  text: string,
): void {
  reportRunOutput([{ source, severity, text }]);
}
