/**
 * What the schematic webview found wrong with its sheet, for VS Code's Problems panel (#409).
 *
 * The webview has producers the host never sees: the canvas port check, the compiler's notes,
 * a run's rule events. Before #409 they reached only the webview's own Problems tab, so a sheet
 * with a broken wire showed errors there and a clean VS Code panel, whose status bar said 0.
 * Invariant 0 makes VS Code's panel the product, so every finding goes there.
 *
 * This is the pure half: reading the message, which crossed `postMessage` from a webview and is
 * read rather than trusted. `schematicEditor.ts` publishes the result.
 */

export interface EditorProblem {
  id: string;
  severity: "error" | "warning" | "info";
  message: string;
  /** The top-level block the finding is about (#555); a click on it in Problems selects it. */
  blockId?: string;
}

/** What a block id looks like; anything else is not put into a link. */
const BLOCK_ID = /^[A-Za-z0-9_.-]{1,128}$/;

/** The path of the link a finding about a block carries in VS Code's Problems panel (#555). */
export const REVEAL_PATH = "/reveal";

/**
 * The query of that link: the sheet, as a URI string, and the block. Read back by `readReveal`.
 */
export function revealQuery(sheet: string, blockId: string): string {
  return new URLSearchParams({ sheet, block: blockId }).toString();
}

/** The sheet and block of a reveal link, or null when the link is not one. */
export function readReveal(path: string, query: string): { sheet: string; blockId: string } | null {
  if (path !== REVEAL_PATH) return null;
  const params = new URLSearchParams(query);
  const sheet = params.get("sheet");
  const blockId = params.get("block");
  if (!sheet || !blockId || !BLOCK_ID.test(blockId)) return null;
  return { sheet, blockId };
}

/** The setting that shows or hides the webview's own Problems tab. */
export const SHOW_EDITOR_TAB_SETTING = "problems.showEditorTab";

/**
 * The entries of a `gsim/editorProblems` message that can be published.
 *
 * An entry that is not an object, or has no message, is dropped rather than published as a
 * blank line. An unknown severity reads as `error`, the same rule the record reader applies:
 * a finding is never quietened by a spelling the reader does not know.
 */
export function readEditorProblems(raw: unknown): EditorProblem[] {
  if (!Array.isArray(raw)) return [];
  const out: EditorProblem[] = [];
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null) continue;
    const { id, severity, message, blockId } = entry as Record<string, unknown>;
    if (typeof message !== "string" || message.trim() === "") continue;
    out.push({
      id: typeof id === "string" ? id : "",
      severity: severity === "warning" || severity === "info" ? severity : "error",
      message,
      // A block id goes into a link the user follows, so only the shape a block id has.
      ...(typeof blockId === "string" && BLOCK_ID.test(blockId) ? { blockId } : {}),
    });
  }
  return out;
}

/**
 * The code shown beside an entry: the producer, which is the id's prefix
 * (`unknown-port`, `compiler-note`, `run-event`). Empty when the id names none.
 */
export function producerOf(id: string): string {
  const cut = id.indexOf(":");
  return cut <= 0 ? "" : id.slice(0, cut);
}
