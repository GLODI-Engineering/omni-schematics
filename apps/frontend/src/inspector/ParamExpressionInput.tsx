import { useState } from "react";
import { paramValueFrom } from "../netlist/spice-number";

// §5.2 is the engine's grammar and the engine resolves it -- see `params/readout.ts` for why
// this panel asked a second implementation of it until gsim-core 0.13.0, and what the engine
// now answers that `compile()` could not.
import type { Engine } from "@gensim/gsim-wasm/compile";
import { resolveWrittenValue, useParamEngine } from "../params/readout";

interface Props {
  id?: string;
  ariaLabel?: string;
  value?: string | number;
  params?: Record<string, number>;
  /**
   * What this field will be worth if nothing is typed into it (#291).
   *
   * A composite's promoted parameter is the case this exists for. An instance that does not set
   * one inherits the definition's own value — the number the inner device carries — and an
   * empty box with no hint hides exactly the thing the outer block exists to show. The user
   * has to open the composite to answer "what is this capacitance, then?".
   *
   * Shown in two ways on purpose. The **placeholder** fills the box so it does not read as
   * "unset, and nobody knows"; the **word** beside it says `inherited`, because a placeholder
   * alone is indistinguishable from a typed value at a glance, and a user who believes this
   * instance sets a value it does not set will go looking for the wrong thing when it changes.
   */
  inherited?: string | number;
  onChange?: (v: string | number) => void;
}

/**
 * The number to show beside the box, or `null` for nothing.
 *
 * The three input forms this component accepts -- a bare number, a `{...}` expression, a
 * parameter reference -- used to be three branches here, each a small decision about what §5.1
 * means. They are one question now, and the engine answers it: §5.1 classifies the text and
 * §5.2 resolves it, by the same code that will put a number on the card. A fourth form this
 * panel had no branch for, `10u`, is reported as carried-through-as-written rather than
 * silently treated as an identifier.
 */
function resolveDisplay(
  engine: Engine | null,
  raw: string,
  params: Record<string, number>,
): number | null {
  if (raw.length === 0) return null;
  // Asked about the value this box would **commit**, not about its text. A plain `1000` is
  // stored as a number, and §5.1 deliberately gives a numeric *string* no meaning -- `10u` is
  // in that state and always was, because the solver reads it and the grammar does not.
  // `parseCommit` already draws that line for the commit, so drawing it a second time here,
  // differently, is exactly how a readout comes to disagree with the document.
  return resolveWrittenValue(engine, parseCommit(raw) ?? raw, params);
}

/**
 * Parse a committed string into the correct ParamValue type.
 * - Looks like a finite number → return as number
 * - Otherwise → return as string (identifier or expression)
 */
/**
 * A number when it is one, the text when it is an expression.
 *
 * `Number()` used to decide this, so every engineering suffix — `10u`,
 * `2.2k` — was treated as an expression and stored as text. The netlist
 * emits text verbatim and the solver parses it, so it ran; but the value
 * was a string in the document, unlike the same quantity typed without a
 * suffix. A genuine parameter reference like `{Rload}` still stays text.
 */
function parseCommit(raw: string): string | number | null {
  return paramValueFrom(raw);
}

/**
 * ParamExpressionInput recognises three input forms:
 *   1. Plain number  →  commits as number
 *   2. Identifier     →  commits as string (param reference)
 *   3. `{…}` expr     →  commits as expression string
 *
 * The resolved numeric value is shown to the right of the input when available.
 */
export function ParamExpressionInput({
  id,
  ariaLabel,
  value,
  params = {},
  inherited,
  onChange,
}: Props) {
  const [draft, setDraft] = useState(value !== undefined ? String(value) : "");
  // Lazily instantiated, so the readout appears one frame after the panel on the first open and
  // immediately on every one after -- see `params/readout.ts`.
  const engine = useParamEngine();

  const resolved = resolveDisplay(engine, draft, params);
  // Only while the box is genuinely empty. A typed value is this instance's own, whatever it
  // happens to equal -- including when it equals the inherited one, since the two differ when
  // the definition changes underneath.
  const showingInherited = draft.trim().length === 0 && inherited !== undefined;
  const inheritedValue = showingInherited
    ? resolveDisplay(engine, String(inherited), params)
    : null;

  const commit = () => {
    if (draft.length === 0 || !onChange) return;
    const next = parseCommit(draft);
    // null means "a number with a suffix the solver cannot read" — leave the
    // stored value alone rather than saving something a run will choke on.
    if (next !== null) onChange(next);
  };

  return (
    <span className="param-expression-input">
      <input
        id={id}
        aria-label={ariaLabel}
        type="text"
        value={draft}
        placeholder={showingInherited ? String(inherited) : undefined}
        onChange={(e) => setDraft(e.currentTarget.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            commit();
            (e.currentTarget as HTMLInputElement).blur();
          }
        }}
      />
      {resolved !== null && <span className="param-expression-input__resolved">{resolved}</span>}
      {showingInherited && (
        <span className="param-expression-input__inherited" data-testid="inherited-value">
          inherited{inheritedValue !== null ? `: ${inheritedValue}` : ""}
        </span>
      )}
    </span>
  );
}

export default ParamExpressionInput;
