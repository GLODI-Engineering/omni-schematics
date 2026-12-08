/**
 * An L4 diagnostic — a refusal as a record, not a sentence (#356).
 *
 * `gsim-core`'s `docs/contract/l4-diagnostics.md` is the contract this reads; nothing here
 * invents a field or a code. The record arrives on a thrown `Error`'s `diagnostic` property
 * (gsim-core#156), carried by the WebAssembly bundle under `packages/gsim-wasm`.
 *
 * ## Why this module exists at all
 *
 * Before it, the canvas worked out which block a compile refusal was about by running
 * `/define '([^']+)'/` over the compiler's English sentence, in a file whose own docstring
 * admitted it was a guess. `CompileError::UnderivableDefine` carries `define`, `param` and
 * `reason` as named fields; they were flattened by `map_err(|e| e.to_string())` at the wasm
 * boundary, and the regex was an attempt to reconstruct one of them. The engine now sends the
 * record, so the guess is deleted rather than improved.
 *
 * ## Why it is here, on the protocol, and not in either app
 *
 * The record crosses the webview → extension-host wire on `gsim/compileFailed`: the webview is
 * the only side that holds the thrown `Error`, and the host is the only side that owns a
 * `DiagnosticCollection`. Both therefore read the same record, and a reader in each app is two
 * readers that drift — which is the whole lesson of the regex. One reading, declared beside the
 * message that carries it.
 *
 * ## The two contract rules this module is built around
 *
 * **Rule 4 — an unknown `code` must render, not crash.** There is no branch on `code` anywhere
 * in this file. `describeDiagnostic` shows the message, the place, the time and *every* field,
 * whatever they are, so a code this editor has never heard of renders by construction rather
 * than by a default arm somebody has to remember to write. That is what lets the engine add a
 * diagnostic without a lockstep release of this editor.
 *
 * **Rule 3 — absence means the producer does not know.** A field the record omits is left
 * omitted here: never zero, never `""`, never a fabricated default. `readDiagnostic` drops an
 * empty `where`, an empty `when` and an empty `fields` rather than carrying an empty object,
 * because an empty object claims the producer looked and found nothing.
 */

/**
 * Which part of the pipeline refused.
 *
 * A `string` rather than a union of the contract's six on purpose: nothing in this editor
 * branches on it — it is displayed — and typing it as a closed set would make a producer that
 * adds a stage a compile error here instead of a line of text, which is rule 4 read backwards.
 * {@link DIAGNOSTIC_STAGES} is the set the contract declares today, for a reader that wants it.
 */
export type DiagnosticStage = string;

/** The contract's six stages, as of `schema_version` 1. Not exhaustive by assumption. */
export const DIAGNOSTIC_STAGES = ["build", "compile", "usage", "io", "parse", "solve"] as const;

/**
 * Two levels, and the contract declines to rank anything between them.
 *
 * Normalised by {@link readDiagnostic}: a severity it does not recognise becomes `"error"`.
 * Louder rather than quieter, and rendered rather than dropped — a newer producer's third level
 * must not make a refusal invisible.
 */
export type DiagnosticSeverity = "error" | "warning";

/**
 * Where the failure is. Every field optional, because every producer knows a different subset
 * and rule 3 spells not knowing by leaving the field out.
 *
 * `blocks` and `port` are rule 2's document half — `gsim-core`'s compiler fills them because
 * the user drew them. `net`, `element` and `netlist_line` are the engine's half. A consumer
 * reading an absent field learns something true: that nobody knows.
 */
export interface DiagnosticWhere {
  /**
   * The drawn blocks this is about, in the document's own ids.
   *
   * A **set**, not a path: more than one entry means the refusal is about a relationship —
   * two objects claiming one netlist name, a reference landing on a peer's input — and not a
   * block nested inside another. This is the opposite convention from a run's provenance map
   * (`apps/frontend/src/results/signal-origins.ts`), where `blocks` *is* a path, so the two
   * must never be fed to one another's formatter.
   */
  blocks?: string[];
  /** A port of `blocks[0]`, when the refusal is about one port rather than the whole block. */
  port?: string;
  net?: string;
  element?: string;
  netlist_line?: number;
}

/** When the failure happened, for a producer that runs in time. A compile has no step number. */
export interface DiagnosticWhen {
  time?: number;
  step?: number;
}

/**
 * The record itself.
 *
 * `record`, `stage`, `code`, `severity` and `message` are always present; the rest are present
 * when the producer has something to put in them.
 */
export interface Diagnostic {
  record: "diagnostic";
  stage: DiagnosticStage;
  /**
   * The API (rule 1). Rewording a `message` is never a breaking change; changing a `code`
   * always is. A consumer that branches on message text is outside the contract — which is
   * what the deleted regex was.
   */
  code: string;
  severity: DiagnosticSeverity;
  where?: DiagnosticWhere;
  when?: DiagnosticWhen;
  /**
   * A free map, deliberately: the contract declines to define `fields` per code, so pinning a
   * shape here would make every new engine field a contract change.
   */
  fields?: Record<string, unknown>;
  /** For a person, and parsed by nobody. */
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

function readWhere(raw: unknown): DiagnosticWhere | undefined {
  const source = asObject(raw);
  if (source === undefined) return undefined;
  const blocks = Array.isArray(source.blocks)
    ? source.blocks.filter((block): block is string => nonEmptyString(block) !== undefined)
    : [];
  const where: DiagnosticWhere = {
    ...(blocks.length > 0 ? { blocks } : {}),
    ...pick("port", nonEmptyString(source.port)),
    ...pick("net", nonEmptyString(source.net)),
    ...pick("element", nonEmptyString(source.element)),
    ...pick("netlist_line", finiteNumber(source.netlist_line)),
  };
  return omitIfEmpty(where);
}

function readWhen(raw: unknown): DiagnosticWhen | undefined {
  const source = asObject(raw);
  if (source === undefined) return undefined;
  return omitIfEmpty({
    ...pick("time", finiteNumber(source.time)),
    ...pick("step", finiteNumber(source.step)),
  });
}

/** `{key: value}` when there is a value, and `{}` when there is not. */
function pick<K extends string, V>(key: K, value: V | undefined): Partial<Record<K, V>> {
  return value === undefined ? {} : ({ [key]: value } as Record<K, V>);
}

/**
 * The L4 record a value carries, or `null`.
 *
 * Takes the thrown value itself rather than a pre-extracted property, so the one place that
 * knows the record rides on `Error.diagnostic` is this function. Accepts a bare record too,
 * which is how the contract's own fixtures are read in the tests.
 *
 * Never throws, for contract rule 5: a malformed diagnostic cannot take down its reader, and a
 * refusal that *has* no record is still a refusal with a message the caller already holds. Both
 * answer `null` here and the caller falls back to the message, which is exactly what it showed
 * before the record existed.
 *
 * Validates the five always-present fields and nothing else. In particular it does not check
 * `code` against a vocabulary: that check is what rule 4 forbids.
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
    // A cyclic or otherwise unserialisable value. Rule 5: it is reported as unreadable rather
    // than taking the whole entry down with it.
    return "(unreadable)";
  }
}

/**
 * Everything the record says beyond its message, one fact per line.
 *
 * No branch on `code`: a diagnostic this editor has never seen produces the same lines as one
 * it ships with, which is rule 4 satisfied by construction rather than by a fallback arm.
 * Empty when the record carries nothing but its message, which is a complete record — rule 3.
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
 * The `code` is deliberately *not* in here. It travels as the entry's own `code`, which is the
 * field VS Code's Problems panel renders and filters on, so putting it in the message too would
 * show it twice.
 */
export function describeDiagnostic(diagnostic: Diagnostic): string {
  const detail = diagnosticDetail(diagnostic);
  return detail.length === 0 ? diagnostic.message : `${diagnostic.message}\n\n${detail.join("\n")}`;
}

/**
 * The drawn blocks to mark on the canvas, in the record's own order.
 *
 * Empty when the producer did not say — and then nothing is marked. Rule 3: no default block,
 * no "mark everything that might be it". A wrong mark sends the user to read a block that is
 * fine while the broken one sits unmarked, which is the reason the deleted regex was written
 * conservatively in the first place; the honest answer to "which block" is sometimes silence.
 */
export function diagnosticBlocks(diagnostic: Diagnostic | null): string[] {
  return diagnostic?.where?.blocks ?? [];
}
