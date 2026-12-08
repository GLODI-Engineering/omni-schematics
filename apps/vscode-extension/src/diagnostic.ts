/**
 * Reading an L4 diagnostic, in the extension host (#356).
 *
 * `gsim-core`'s `docs/contract/l4-diagnostics.md` is the contract. The record reaches here on
 * `gsim/compileFailed`: the webview holds the thrown `Error` the engine's WebAssembly bundle
 * produced, and this side owns the `DiagnosticCollection` the record becomes an entry in.
 *
 * ## Why this is a copy of `@gensim/webview-protocol`'s module
 *
 * The same reason `protocol.ts` keeps local copies of its two runtime values, and it is worth
 * restating because the cost looks avoidable and is not: this extension is packaged with
 * `vsce package --no-dependencies`, so nothing from `node_modules` ships in the `.vsix`. A
 * *value* import from the workspace package compiles to a `require` that resolves on a
 * developer's machine and throws `Cannot find module` the moment the extension is installed
 * anywhere else — a failure no build, test or typecheck in this repository would catch. Types
 * are erased and so are imported; functions are not.
 *
 * `diagnostic.test.ts` is what keeps the copy honest, since the type system cannot: it runs
 * both implementations over the contract's own recorded fixtures and asserts they agree. A copy
 * that has drifted from the package is exactly the bug the consolidation exists to prevent.
 *
 * ## The two contract rules this is built around
 *
 * **Rule 4 — an unknown `code` must render, not crash.** Nothing here branches on `code`. The
 * entry text is the message plus the place, the time and *every* field, whatever they are, so a
 * code this extension has never heard of renders by construction rather than by a fallback arm
 * somebody has to remember to write.
 *
 * **Rule 3 — absence means the producer does not know.** A field the record omits stays
 * omitted: never zero, never `""`, never a default. A refusal that names no block marks no
 * block.
 */

/** Two levels; the contract declines to rank anything between them. */
export type DiagnosticSeverity = "error" | "warning";

/** Rule 2's two halves: `blocks`/`port` are document terms, the rest are netlist terms. */
export interface DiagnosticWhere {
  /**
   * The drawn blocks this is about, in the document's own ids — a **set**, not a path. More
   * than one entry means the refusal is about a relationship between blocks.
   */
  blocks?: string[];
  port?: string;
  net?: string;
  element?: string;
  netlist_line?: number;
}

export interface DiagnosticWhen {
  time?: number;
  step?: number;
}

export interface Diagnostic {
  record: "diagnostic";
  /** Displayed, never branched on — so a stage a newer producer adds is text, not a crash. */
  stage: string;
  /** The API (rule 1). `message` is for a person and is parsed by nobody. */
  code: string;
  severity: DiagnosticSeverity;
  where?: DiagnosticWhere;
  when?: DiagnosticWhen;
  fields?: Record<string, unknown>;
  message: string;
  hint?: string;
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function asObject(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** `undefined` for an object with nothing in it — rule 3, rather than an empty object. */
function omitIfEmpty<T extends object>(value: T): T | undefined {
  return Object.keys(value).length === 0 ? undefined : value;
}

/** `{key: value}` when there is a value, and `{}` when there is not. */
function pick<K extends string, V>(key: K, value: V | undefined): Partial<Record<K, V>> {
  return value === undefined ? {} : ({ [key]: value } as Record<K, V>);
}

function readWhere(raw: unknown): DiagnosticWhere | undefined {
  const source = asObject(raw);
  if (source === undefined) return undefined;
  const blocks = Array.isArray(source.blocks)
    ? source.blocks.filter((block): block is string => nonEmptyString(block) !== undefined)
    : [];
  return omitIfEmpty({
    ...(blocks.length > 0 ? { blocks } : {}),
    ...pick("port", nonEmptyString(source.port)),
    ...pick("net", nonEmptyString(source.net)),
    ...pick("element", nonEmptyString(source.element)),
    ...pick("netlist_line", finiteNumber(source.netlist_line)),
  });
}

function readWhen(raw: unknown): DiagnosticWhen | undefined {
  const source = asObject(raw);
  if (source === undefined) return undefined;
  return omitIfEmpty({
    ...pick("time", finiteNumber(source.time)),
    ...pick("step", finiteNumber(source.step)),
  });
}

/**
 * The L4 record a value carries, or `null`.
 *
 * Takes the carrier — a thrown `Error`, or the `gsim/compileFailed` message's `diagnostic`
 * field — and accepts a bare record too, which is how the contract's fixtures are read.
 *
 * Never throws, for contract rule 5: a malformed diagnostic cannot take down its reader. A
 * refusal with no record, and a record that does not survive this reading, both answer `null`,
 * and the caller falls back to the message it already holds.
 *
 * It does not check `code` against any vocabulary. That check is what rule 4 forbids.
 */
export function readDiagnostic(thrown: unknown): Diagnostic | null {
  const carrier = asObject(thrown);
  if (carrier === undefined) return null;
  const source = asObject(carrier.diagnostic) ?? carrier;
  if (source.record !== "diagnostic") return null;
  const code = nonEmptyString(source.code);
  const stage = nonEmptyString(source.stage);
  const message = nonEmptyString(source.message);
  if (code === undefined || stage === undefined || message === undefined) return null;
  return {
    record: "diagnostic",
    stage,
    code,
    // Anything that is not the contract's `warning` is an error: a severity from a newer
    // producer is reported loudly rather than silently downgraded or dropped.
    severity: source.severity === "warning" ? "warning" : "error",
    ...pick("where", readWhere(source.where)),
    ...pick("when", readWhen(source.when)),
    ...pick("fields", omitIfEmpty({ ...(asObject(source.fields) ?? {}) })),
    message,
    ...pick("hint", nonEmptyString(source.hint)),
  };
}

/** A value from `fields`, as one line of text. Objects and arrays keep their JSON shape. */
function fieldText(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value === null || value === undefined) return "—";
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    // A cyclic or otherwise unserialisable value. Rule 5: reported as unreadable rather than
    // taking the whole entry down with it.
    return "(unreadable)";
  }
}

/**
 * Everything the record says beyond its message, one fact per line.
 *
 * No branch on `code`: a diagnostic this extension has never seen produces the same lines as
 * one it ships with. Empty when the record carries nothing but its message, which is a
 * complete record — rule 3.
 */
export function diagnosticDetail(diagnostic: Diagnostic): string[] {
  const lines: string[] = [];
  if (diagnostic.hint !== undefined) lines.push(diagnostic.hint);

  const where = diagnostic.where;
  if (where !== undefined) {
    const parts: string[] = [];
    if (where.blocks !== undefined) {
      parts.push(
        `${where.blocks.length === 1 ? "block" : "blocks"} ${where.blocks.join(", ")}` +
          (where.port === undefined ? "" : ` (port ${where.port})`),
      );
    } else if (where.port !== undefined) {
      parts.push(`port ${where.port}`);
    }
    if (where.element !== undefined) parts.push(`element ${where.element}`);
    if (where.net !== undefined) parts.push(`net ${where.net}`);
    if (where.netlist_line !== undefined) parts.push(`netlist line ${where.netlist_line}`);
    if (parts.length > 0) lines.push(`Affects ${parts.join(", ")}.`);
  }

  const when = diagnostic.when;
  if (when !== undefined) {
    const parts: string[] = [];
    if (when.time !== undefined) parts.push(`t = ${when.time} s`);
    if (when.step !== undefined) parts.push(`step ${when.step}`);
    if (parts.length > 0) lines.push(`At ${parts.join(", ")}.`);
  }

  for (const [name, value] of Object.entries(diagnostic.fields ?? {})) {
    lines.push(`${name}: ${fieldText(value)}`);
  }
  return lines;
}

/**
 * The record as the text of one Problems entry: the message, then what else it knows.
 *
 * The `code` is deliberately not in here. It travels as the entry's own `code`, which is the
 * field the Problems panel renders and filters on, so putting it in the message too would show
 * it twice.
 */
export function describeDiagnostic(diagnostic: Diagnostic): string {
  const detail = diagnosticDetail(diagnostic);
  return detail.length === 0 ? diagnostic.message : `${diagnostic.message}\n\n${detail.join("\n")}`;
}

/**
 * The drawn blocks to mark on the canvas, in the record's own order.
 *
 * Empty when the producer did not say, and then nothing is marked. Rule 3: no default block and
 * no "mark everything that might be it". A wrong mark sends the user to read a block that is
 * fine while the broken one sits unmarked.
 */
export function diagnosticBlocks(diagnostic: Diagnostic | null): string[] {
  return diagnostic?.where?.blocks ?? [];
}
