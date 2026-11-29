/**
 * The sheet's build plan, editable without opening the `.gsim_sch` as text (#263).
 *
 * §20 lets a document say how its code blocks are built — include directories, defines bound to
 * model parameters, libraries, flags, and the steps that produce each artifact. Until this
 * existed the only way to write one was by hand-editing JSON, which is not a design anyone
 * asked for.
 *
 * ## The define that has to be derivable
 *
 * Decision 0009 makes a define whose model parameter is missing a **refusal**, not a warning: a
 * block compiled without it would disagree with the circuit it is wired into, and the run would
 * report a confident wrong answer. #260 put that refusal in the Problems panel at Run.
 *
 * This puts it under the user's cursor while they are typing, **in the engine's own words** —
 * `UNDERIVABLE` below is `CompileError::UnderivableDefine`'s sentence with its `absent` reason.
 * Two places saying the same thing differently would teach the user they are two problems.
 *
 * ## Why "Read defines from source" only offers
 *
 * 0009 is explicit that no reader scans a `.c` for macro names, because a build set that
 * depended on a file's contents could not be reviewed or diffed without its sources. A front
 * end may still offer a list once, for the user to accept — the same bargain `SourcePorts`
 * already makes for ports. See `netlist/code-defines.ts`.
 */
import { useState } from "react";

import type { CodeBuild, CodeBuildStep, CodeDefine } from "../model/types";
import { type OfferedDefine, definesOfferedBy, pairWithParams } from "../netlist/code-defines";

/**
 * The document's own types, not a copy of them.
 *
 * §20 says exactly one of `from` and `literal` carries a define's value; a near-copy of that
 * shape in this file is how the two come to disagree, which is precisely the drift
 * `check-types-cover-schema.mjs` was written to stop.
 */
export type PlanDefine = CodeDefine;
export type PlanStep = CodeBuildStep;
export type BuildPlan = CodeBuild;

export interface BuildPlanEditorProps {
  plan: BuildPlan | undefined;
  /** The sheet's own parameters, which every define must be built from. */
  params: readonly { name: string }[];
  /** Reads a workspace file, for "Read defines from source". Null outside VS Code. */
  readSource: ((path: string) => Promise<string | null>) | null;
  onChange: (plan: BuildPlan | undefined) => void;
}

/**
 * The engine's own sentence, so the editor and the Problems entry never disagree.
 *
 * Two openings, one ending. A define bound to a parameter the sheet does not have gets
 * `CompileError::UnderivableDefine`'s words verbatim, because that is the error it will produce
 * at Run. A define bound to **nothing** has not got that far — it would be refused by the
 * schema before the compiler saw it — and `model parameter ''` reads as a bug in the editor
 * rather than as a question the user has not answered yet.
 *
 * The consequence is identical in both, and deliberately so: it is the reason the refusal
 * exists, and a user who reads it twice should read the same thing.
 */
const WHY =
  "Refusing to build rather than guess: a block compiled without this define would disagree " +
  "with the circuit it is wired into, and the run would report a confident wrong answer";

export function underivable(define: string, param: string): string {
  if (param === "") {
    return `define '${define}' names no model parameter and carries no literal, so there is nothing to build it from. ${WHY}`;
  }
  return `define '${define}' is built from model parameter '${param}', and that parameter is absent. ${WHY}`;
}

/**
 * Both halves filled in is its own mistake, and not one the engine's sentence covers.
 *
 * §20 refuses it outright. Preferring one silently would be this editor choosing which number
 * a block is compiled with, which is the decision the whole define mechanism exists to take
 * away from guesswork.
 */
export function ambiguous(define: string): string {
  return (
    `define '${define}' carries both a model parameter and a literal, and exactly one may ` +
    "carry the value. Clear whichever is not meant: a build cannot choose between them, and a " +
    "block compiled with the wrong one would disagree with the circuit it is wired into"
  );
}

const EMPTY: BuildPlan = { steps: [] };

/** A comma- or newline-separated list, as the list fields are typed. */
function parseList(text: string): string[] {
  return text
    .split(/[,\n]/)
    .map((part) => part.trim())
    .filter((part) => part !== "");
}

export function BuildPlanEditor({ plan, params, readSource, onChange }: BuildPlanEditorProps) {
  const current = plan ?? EMPTY;
  const [reading, setReading] = useState<string | null>(null);
  const [readNote, setReadNote] = useState<string | null>(null);

  const known = new Set(params.map((param) => param.name));
  /**
   * A define is wrong when it has no value to carry, or two.
   *
   * §20: exactly one of `from` and `literal`. A `from` naming a parameter the sheet does not
   * have is the refusal decision 0009 is about; a define carrying **both** is refused too, and
   * silently preferring one would be this editor choosing a number on the author's behalf.
   */
  const trouble = (define: PlanDefine): "missing" | "unbound" | "both" | null => {
    const hasFrom = define.from !== undefined && define.from !== "";
    const hasLiteral = define.literal !== undefined && define.literal !== "";
    if (hasFrom && hasLiteral) return "both";
    if (hasFrom) return known.has(define.from as string) ? null : "missing";
    if (hasLiteral) return null;
    return "unbound";
  };

  const commit = (next: BuildPlan) => {
    // An empty plan is removed rather than stored: a document carrying `"code_build": {"steps":
    // []}` claims to describe a build and describes none, and §20 says an absent section means
    // nothing builds this sheet's blocks.
    const empty =
      next.steps.length === 0 &&
      (next.defines ?? []).length === 0 &&
      (next.includes ?? []).length === 0 &&
      (next.libs ?? []).length === 0 &&
      (next.flags ?? []).length === 0;
    onChange(empty ? undefined : next);
  };

  const setStep = (index: number, step: PlanStep) => {
    const steps = current.steps.map((existing, at) => (at === index ? step : existing));
    commit({ ...current, steps });
  };

  async function readDefines(index: number) {
    const step = current.steps[index];
    if (!step || readSource === null) {
      setReadNote("There is no workspace to read from outside VS Code.");
      return;
    }
    setReading(step.id);
    setReadNote(null);
    const offered: OfferedDefine[] = [];
    for (const path of step.sources) {
      const text = await readSource(path);
      if (text === null) continue;
      for (const define of pairWithParams(definesOfferedBy(text), params)) {
        if (!offered.some((entry) => entry.name === define.name)) offered.push(define);
      }
    }
    setReading(null);
    if (offered.length === 0) {
      // Said rather than silently doing nothing: a file with no guarded macros is a real
      // answer, and so is a file that is not there yet.
      setReadNote(
        "No overridable defines found. A define is offered when the source guards it — " +
          "`#ifndef K_GAIN` with a default — which is what lets a build supply one.",
      );
      return;
    }
    // Merged, not replaced: a define the user has already bound must not lose its `from`
    // because the file was read again.
    const existing = step.defines ?? [];
    const merged = [...existing];
    for (const define of offered) {
      if (!merged.some((entry) => entry.name === define.name)) merged.push(define);
    }
    setReadNote(`Found ${offered.length}, kept ${merged.length}.`);
    setStep(index, { ...step, defines: merged });
  }

  return (
    <div className="build-plan" data-testid="build-plan-editor">
      <p className="inspector-note">
        How this sheet's code blocks are built. Every define is bound to a model parameter, so a
        block's constants and the circuit it is wired into are the same numbers.
      </p>

      <label className="inspector-field">
        <span>Include directories</span>
        <input
          type="text"
          aria-label="Include directories"
          defaultValue={(current.includes ?? []).join(", ")}
          onBlur={(event) => commit({ ...current, includes: parseList(event.target.value) })}
        />
      </label>

      <label className="inspector-field">
        <span>Libraries</span>
        <input
          type="text"
          aria-label="Libraries"
          defaultValue={(current.libs ?? []).join(", ")}
          onBlur={(event) => commit({ ...current, libs: parseList(event.target.value) })}
        />
      </label>

      <label className="inspector-field">
        <span>Compiler flags</span>
        <input
          type="text"
          aria-label="Compiler flags"
          defaultValue={(current.flags ?? []).join(", ")}
          onBlur={(event) => commit({ ...current, flags: parseList(event.target.value) })}
        />
      </label>

      <h4>Steps</h4>
      {current.steps.length === 0 && (
        <p className="inspector-note" data-testid="no-steps">
          No steps yet. A step produces one shared library from one or more sources, and a C Script
          block points at it.
        </p>
      )}

      {current.steps.map((step, index) => (
        <fieldset className="build-plan__step" key={step.id} data-testid={`step-${step.id}`}>
          <legend>{step.id}</legend>

          <label className="inspector-field">
            <span>Sources</span>
            <input
              type="text"
              aria-label={`Sources for ${step.id}`}
              defaultValue={step.sources.join(", ")}
              onBlur={(event) =>
                setStep(index, { ...step, sources: parseList(event.target.value) })
              }
            />
          </label>

          <div className="build-plan__defines">
            <span>Defines</span>
            {(step.defines ?? []).map((define, defineIndex) => (
              <div className="build-plan__define" key={define.name}>
                <code>{define.name}</code>
                <input
                  type="text"
                  aria-label={`Model parameter for ${define.name}`}
                  defaultValue={define.from}
                  onBlur={(event) => {
                    const defines = (step.defines ?? []).map((entry, at) =>
                      at === defineIndex ? { ...entry, from: event.target.value.trim() } : entry,
                    );
                    setStep(index, { ...step, defines });
                  }}
                />
                <input
                  type="text"
                  aria-label={`Literal for ${define.name}`}
                  placeholder="or a literal"
                  defaultValue={define.literal === undefined ? "" : String(define.literal)}
                  onBlur={(event) => {
                    const written = event.target.value.trim();
                    const defines = (step.defines ?? []).map((entry, at) => {
                      if (at !== defineIndex) return entry;
                      const { literal: _was, ...rest } = entry;
                      // A number stays a number: §20 lets a literal be a number, a bool or a
                      // string, and writing `2.0` as `"2.0"` would put quotes on a compile
                      // line where the author wrote a quantity.
                      const value =
                        written === ""
                          ? undefined
                          : Number.isNaN(Number(written)) || written === ""
                            ? written
                            : Number(written);
                      return value === undefined ? rest : { ...rest, literal: value };
                    });
                    setStep(index, { ...step, defines });
                  }}
                />
                {trouble(define) === "both" && (
                  <p
                    className="inspector-note inspector-note--error"
                    data-testid={`ambiguous-${define.name}`}
                  >
                    {ambiguous(define.name)}
                  </p>
                )}
                {(trouble(define) === "missing" || trouble(define) === "unbound") && (
                  <p
                    className="inspector-note inspector-note--error"
                    data-testid={`underivable-${define.name}`}
                  >
                    {underivable(define.name, define.from ?? "")}
                  </p>
                )}
              </div>
            ))}
            <button
              type="button"
              onClick={() => void readDefines(index)}
              disabled={reading === step.id}
            >
              {reading === step.id ? "Reading…" : "Read defines from source"}
            </button>
          </div>
        </fieldset>
      ))}

      {readNote !== null && (
        <p className="inspector-note" data-testid="read-note">
          {readNote}
        </p>
      )}

      <button
        type="button"
        onClick={() => {
          // Named for the block it will most likely serve, and unique: two steps sharing an id
          // is a document the engine refuses.
          let n = current.steps.length + 1;
          while (current.steps.some((step) => step.id === `step${n}`)) n += 1;
          commit({ ...current, steps: [...current.steps, { id: `step${n}`, sources: [] }] });
        }}
      >
        Add a step
      </button>
    </div>
  );
}
