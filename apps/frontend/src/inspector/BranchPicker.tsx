/**
 * The `branch` field of a `converter.phys2sig` block, as a list of the sheet's parts that have
 * a solved current, by their drawn names (#497). What is stored is still the netlist element
 * name, which is what the compiler writes on the card; the user no longer has to know it.
 *
 * The list is a compile of the sheet as it is now. While the engine is loading, or when the
 * sheet does not compile, the field falls back to the text box it was.
 */
import { useMemo } from "react";

import type { Engine } from "@gensim/gsim-wasm/compile";
import { compileSchematic } from "../engine/engine";
import type { Model } from "../model/types";
import { useParamEngine } from "../params/readout";
import { producedSignalsOf } from "../simulation/measurements-text";
import { useGraphStore } from "../store";
import { type BranchChoice, branchChoices } from "./branch-choices";
import { StringInput } from "./editors/StringInput";

interface Props {
  label: string;
  value: string | undefined;
  onCommit: (value: string) => void;
}

/** The choices for this sheet, or null when it cannot be compiled to find them. */
export function branchChoicesOf(engine: Engine, model: Model): BranchChoice[] | null {
  const bare = { ...model, simulation: { ...model.simulation, measurements: [], rules: [] } };
  const signals = producedSignalsOf(engine, bare);
  if (signals === null) return null;
  try {
    const { provenance } = compileSchematic(engine, bare);
    return branchChoices(model, provenance as Parameters<typeof branchChoices>[1], signals);
  } catch {
    return null;
  }
}

export function BranchPicker({ label, value, onCommit }: Props) {
  const engine = useParamEngine();
  const model = useGraphStore((state) => state.document.model);
  // Not keyed on the phys2sig's own `branch`: picking a part must not change the list.
  const choices = useMemo(() => (engine ? branchChoicesOf(engine, model) : null), [engine, model]);

  if (choices === null) {
    return <StringInput label={label} value={value} onCommit={onCommit} />;
  }

  const current = value ?? "";
  const known = choices.find((choice) => choice.element.toLowerCase() === current.toLowerCase());
  return (
    <label className="inspector-field" data-branch-picker="">
      <span>{label}</span>
      <select
        className="inspector-field__input"
        value={known?.element ?? current}
        onChange={(event) => onCommit(event.currentTarget.value)}
      >
        <option value="">not set (read the wired node's voltage)</option>
        {current !== "" && !known ? (
          <option value={current}>{current} (not a part on this sheet)</option>
        ) : null}
        {choices.map((choice) => (
          <option key={choice.element} value={choice.element}>
            {choice.label}
          </option>
        ))}
      </select>
      {current !== "" && !known ? (
        <span className="inspector-error" role="alert">
          No part on this sheet compiles to {current} with a current the solver can read. Only a
          voltage source, an inductor, or a voltage-controlled or current-controlled voltage source
          has one; put a 0 V source in series to read any other current.
        </span>
      ) : choices.length === 0 ? (
        <span className="inspector-hint">
          No part on this sheet has a current the solver can read. Put a 0 V source in series with
          the branch to measure.
        </span>
      ) : null}
    </label>
  );
}
