/**
 * The inspector's Ratings section (#93): the datasheet limits written on a component.
 *
 * Rendered from the engine's manifest (`ratings.ts`): a type offers only the fields its
 * `types[].ratings` lists, `on_violation` and `severity` are picked from the manifest's closed
 * sets, and a limit or `hold` is typed in the netlist's number grammar and stored as typed.
 * Ratings are not parameters: they are written to the block's `ratings`, never to `params`.
 */
import type React from "react";
import { useEffect, useState } from "react";

import type { ParamValue } from "../model/types";
import { useGraphStore } from "../store";
import { type RatingsSpec, choicesFor, orphanModifiers, ratingValueFrom } from "./ratings";

/** What each field means, beside its name; the name is what the card says. */
const DESCRIPTION: Record<string, string> = {
  i_max: "maximum current",
  i_sat: "saturation current",
  v_max: "maximum voltage",
  hold: "seconds over the limit before it counts",
  on_violation: "what a violation does",
  severity: "how a violation is reported",
};

interface Props {
  blockId: string;
  ratings: Readonly<Record<string, ParamValue>> | undefined;
  spec: RatingsSpec;
  /** False where the host already titles the section (the component dialog's `h3`). */
  showLabel?: boolean;
}

function commit(blockId: string, field: string, value: ParamValue | undefined): void {
  const graph = useGraphStore.getState();
  graph.transact(`set rating ${field}`, () => {
    graph.setRating(blockId, field, value);
  });
}

function NumberField({
  blockId,
  field,
  value,
  disabled,
}: {
  blockId: string;
  field: string;
  value: ParamValue | undefined;
  disabled: boolean;
}) {
  const shown = value === undefined ? "" : String(value);
  const [draft, setDraft] = useState(shown);
  const [refused, setRefused] = useState(false);
  useEffect(() => {
    setDraft(shown);
    setRefused(false);
  }, [shown]);

  const save = () => {
    const next = ratingValueFrom(draft);
    if (next === null) {
      setRefused(true);
      return;
    }
    setRefused(false);
    if (next !== value) commit(blockId, field, next);
  };

  return (
    <label className="inspector-field" data-rating={field}>
      <span>{field}</span>
      <input
        className="inspector-field__input"
        value={draft}
        disabled={disabled}
        placeholder="not set"
        aria-invalid={refused}
        onChange={(event) => setDraft(event.currentTarget.value)}
        onBlur={save}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            save();
            (event.currentTarget as HTMLInputElement).blur();
          }
        }}
      />
      {refused ? (
        <span className="inspector-error" role="alert">
          A rating is one number, as the netlist writes it: 60m, 6e1, .5.
        </span>
      ) : null}
    </label>
  );
}

export function RatingsSection({ blockId, ratings, spec, showLabel = true }: Props) {
  const hasLimit = Object.keys(ratings ?? {}).some((field) => spec.limits.includes(field));
  const orphans = orphanModifiers(ratings, spec);

  return (
    <section className="inspector-section ratings-section" aria-label="Ratings">
      {showLabel ? <span className="inspector-label">Ratings</span> : null}
      <div className={showLabel ? undefined : "params-modal__grid"}>
        {spec.fields.map((field) => {
          const isLimit = spec.limits.includes(field);
          // A modifier with no limit beside it is refused by the compiler, so it is not offered
          // until there is a limit to modify -- unless the document already holds one, which must
          // stay editable so it can be cleared.
          const disabled = !isLimit && !hasLimit && ratings?.[field] === undefined;
          const choices = choicesFor(spec, field);
          const row = (editor: React.ReactNode) => (
            <div key={field} className="params-modal__row params-modal__row--editor">
              {editor}
              <span className={showLabel ? "inspector-hint" : "params-modal__row-desc"}>
                {DESCRIPTION[field] ?? ""}
              </span>
            </div>
          );
          if (choices) {
            const value = ratings?.[field];
            return row(
              <label className="inspector-field" data-rating={field}>
                <span>{field}</span>
                <select
                  className="inspector-field__input"
                  value={typeof value === "string" ? value : ""}
                  disabled={disabled}
                  onChange={(event) => {
                    const next = event.currentTarget.value;
                    commit(blockId, field, next === "" ? undefined : next);
                  }}
                >
                  <option value="">not set</option>
                  {choices.map((choice) => (
                    <option key={choice} value={choice}>
                      {choice}
                    </option>
                  ))}
                </select>
              </label>,
            );
          }
          return row(
            <NumberField
              blockId={blockId}
              field={field}
              value={ratings?.[field]}
              disabled={disabled}
            />,
          );
        })}
      </div>
      {orphans.length > 0 ? (
        <span className="inspector-error" role="alert">
          {orphans.join(", ")} {orphans.length === 1 ? "modifies" : "modify"} a limit this block
          does not set, so the sheet will not compile. Set {spec.limits.join(", ")}, or clear{" "}
          {orphans.length === 1 ? "it" : "them"}.
        </span>
      ) : !hasLimit ? (
        <span className="inspector-hint">Set a limit to choose what a violation does.</span>
      ) : null}
    </section>
  );
}
