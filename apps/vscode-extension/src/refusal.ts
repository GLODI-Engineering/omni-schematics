// A copy of `packages/webview-protocol/src/refusal.ts`, kept byte for byte below this line by
// `refusal.test.ts`: a value import from the package would compile to a `require` the `.vsix`
// does not ship (see `./protocol`).
/**
 * A refused run, said so that its answer is seen at a glance and can be acted on (#539).
 *
 * The owner did not read the right message in the editor's banner after #538's refusal: it was
 * correct, but a paragraph, with the answer (`V(Vout)`) in the middle and the engine's
 * structured fields printed as raw `key: value` lines under it. This turns a compile record
 * into a one-line summary whose key parts are marked, the fix when there is one, and the place
 * to go. The host shows it as a VS Code notification with buttons; the webview draws the same
 * parts with the key ones emphasised.
 *
 * One table, by `code` (the diagnostic contract's API: a message may be reworded, a code never),
 * so a new code is one entry. Each entry has a `helpUrl` slot, empty until the illustrated
 * how-to pages exist.
 */
import type { Diagnostic } from "./diagnostic";

/** Text, or a part of it to emphasise: a name the user typed, a field, the suggested answer. */
export type RefusalPart = string | { em: string };

/** What a refusal's buttons do. Carried to the webview, which owns the document. */
export type RefusalAction =
  | { kind: "set-measurement-field"; measurement: string; field: string; value: string }
  | { kind: "open-measurements"; measurement?: string; field?: string };

export interface Refusal {
  code: string;
  /** One line. */
  summary: RefusalPart[];
  /** The repair, when the record makes one obvious. */
  fix?: { label: string; action: RefusalAction };
  /** Where the fault is, to open. */
  open?: { label: string; action: RefusalAction };
  /** A how-to page for this code; empty until one is written. */
  helpUrl: string;
}

interface Entry {
  describe(fields: Record<string, unknown>): Omit<Refusal, "code" | "helpUrl"> | null;
  helpUrl: string;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function firstOf(value: unknown): string | undefined {
  return Array.isArray(value) ? text(value[0]) : text(value);
}

const TABLE: Record<string, Entry> = {
  "unknown-measured-signal": {
    helpUrl: "",
    describe(fields) {
      const measurement = text(fields.measurement);
      const field = text(fields.field) ?? "out";
      const signal = text(fields.signal);
      if (!measurement || !signal) return null;
      const closest = firstOf(fields.closest);
      const summary: RefusalPart[] = [
        "Measurement ",
        { em: measurement },
        " reads ",
        { em: signal },
        " in its ",
        { em: field },
        ", which this sheet does not produce.",
      ];
      if (closest) summary.push(" Did you mean ", { em: closest }, "?");
      return {
        summary,
        ...(closest
          ? {
              fix: {
                label: `Use ${closest}`,
                action: { kind: "set-measurement-field", measurement, field, value: closest },
              },
            }
          : {}),
        open: {
          label: "Open Measurements",
          action: { kind: "open-measurements", measurement, field },
        },
      };
    },
  },
};

/** The first sentence of a message: what a one-line summary can hold. */
function firstSentence(message: string): string {
  const line = message.split("\n")[0] ?? message;
  const end = line.search(/\.(\s|$)/);
  return end > 0 ? line.slice(0, end + 1) : line;
}

/** The refusal for a compile record, or for a bare message when there is none. */
export function describeRefusal(diagnostic: Diagnostic | null, message: string): Refusal {
  const code = diagnostic?.code ?? "refused";
  const entry = diagnostic ? TABLE[diagnostic.code] : undefined;
  const described = entry?.describe(diagnostic?.fields ?? {}) ?? null;
  if (described) return { code, helpUrl: entry?.helpUrl ?? "", ...described };
  return {
    code,
    summary: [firstSentence(diagnostic?.message ?? message)],
    helpUrl: "",
  };
}

/**
 * The parts as plain text, for a surface that draws no markup (a VS Code notification, the
 * Problems panel, a log): the emphasised parts in quotes, which is the one mark plain text has.
 */
export function refusalText(parts: readonly RefusalPart[]): string {
  return parts.map((part) => (typeof part === "string" ? part : `'${part.em}'`)).join("");
}

/** A refused run's line in the local error log: when, what, which sheet, and the record's fields. */
export function errorLogLine(input: {
  at: Date;
  code: string;
  sheet?: string;
  message: string;
  fields?: Record<string, unknown>;
}): string {
  return `${JSON.stringify({
    at: input.at.toISOString(),
    code: input.code,
    ...(input.sheet === undefined ? {} : { sheet: input.sheet }),
    ...(input.fields === undefined ? {} : { fields: input.fields }),
    message: input.message,
  })}\n`;
}
