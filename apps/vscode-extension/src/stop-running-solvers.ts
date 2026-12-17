/**
 * Stopping every solver still running when the window closes (#208).
 *
 * `GsimHost` keeps each run's child in `runningChildren` so that Stop can signal it. Its
 * `dispose()` cleared the webviews and left the children alone, so closing the window during a
 * long run left `general-simulator` writing into `.gsim/runs/<run id>/` for a window that was
 * gone. Before #159 the sidecar was the solver's parent and took it down with it; after #159
 * the extension host spawns it, and nothing did.
 *
 * `SIGTERM`, for the reason `gsim/cancelRun` gives: the container's footer is written last, and
 * a politely stopped run leaves a file the reader reports as truncated rather than as rubbish.
 *
 * Its own module, free of `vscode`, so the one behaviour that matters is tested without an
 * editor.
 */

/** The part of a `ChildProcess` this needs. */
export interface StoppableChild {
  readonly exitCode: number | null;
  readonly signalCode: NodeJS.Signals | null;
  kill(signal?: NodeJS.Signals): boolean;
}

/**
 * Sends `SIGTERM` to every child that has not exited yet, empties the map, and returns how many
 * were signalled. A child that already exited is skipped: its pid may belong to another process
 * by now.
 */
export function stopRunningSolvers(children: Map<string, StoppableChild>): number {
  let signalled = 0;
  for (const child of children.values()) {
    if (child.exitCode !== null || child.signalCode !== null) continue;
    try {
      if (child.kill("SIGTERM")) signalled += 1;
    } catch {
      // A child that cannot be signalled is already gone; there is nothing else to do on the way
      // out, and a throw here would stop the rest of `dispose()`.
    }
  }
  children.clear();
  return signalled;
}
