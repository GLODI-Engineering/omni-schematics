/**
 * Send what the webview found wrong with the sheet to VS Code's Problems panel (#409).
 *
 * The webview's Problems list mixes two kinds of entry:
 *
 *  - **its own findings**: the canvas port check (`unknown-port:`, `unknown-block:`), the
 *    compiler's notes (`compiler-note:`), a run's rule events (`run-event:`), and the refusal
 *    to run a sheet whose ports do not agree (`validation-1`). The host never sees these, and
 *    before #409 VS Code's panel said 0 errors for a sheet that had them;
 *  - **the host's**: a run's L4 records (`run-record:`) and its failure (`solver-1`), which
 *    the host itself published from the run. Sending them back would list each twice.
 *
 * So the first kind is sent, the second is not, and the list goes whole each time: the host
 * replaces what it published last, which is how a fixed wire stops being reported.
 */
import type { ProblemEntry } from "../store/ipc";

/** Entries the host published itself, from the run it ran. */
const FROM_HOST = /^(run-record:|solver-1$)/;

/** The entries of the webview's Problems list that only the webview knows about. */
export function editorOwnProblems(problems: readonly ProblemEntry[]): ProblemEntry[] {
  return problems
    .filter((problem) => !FROM_HOST.test(problem.id))
    .map(({ id, severity, message, blockId }) =>
      blockId ? { id, severity, message, blockId } : { id, severity, message },
    );
}

/**
 * Forward each change of the list to `send`, skipping a change that leaves the webview's own
 * findings as they were, so that a run's records arriving do not re-send an unchanged list.
 *
 * Sends once at install, so a sheet that opens with a broken wire is reported before any edit.
 */
export function forwardEditorProblems(
  subscribe: (listener: (problems: readonly ProblemEntry[]) => void) => () => void,
  current: () => readonly ProblemEntry[],
  send: (problems: ProblemEntry[]) => void,
): () => void {
  let last = "";
  const push = (problems: readonly ProblemEntry[]) => {
    const own = editorOwnProblems(problems);
    const key = JSON.stringify(own);
    if (key === last) return;
    last = key;
    send(own);
  };
  push(current());
  return subscribe(push);
}
