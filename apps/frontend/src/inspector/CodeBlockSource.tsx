/**
 * Where a code block's source is, and which build step produces its artifact (#222, #263).
 *
 * `extensibility.cscript` names a **compiled library** in its `lib` parameter. Nothing in the
 * document used to say what that library was compiled from, so the editor looked for a source by
 * convention — `blocks/ctrl.c`, then beside the binary, then the sheet's folder, then `src/` —
 * and said so, because "we guessed" is information the user needs.
 *
 * §20 gives the document somewhere to answer, and this is where the answer is typed. Once it is
 * present the guessing stops: `scriptedSourceFor` returns the one file and `inferred` is false,
 * so the note below disappears on its own rather than being hidden by a second rule.
 *
 * Both fields are **typed fields on `Block`**, siblings of `params` rather than entries in it,
 * for the reason `ratings` is one: neither is a model parameter, and a fidelity swap rewrites
 * the parameter table. The file a user edits must survive that.
 */
import { useEffect, useState } from "react";

interface BuildStepOption {
  id: string;
  /** The sources it compiles, to tell two steps apart in the list. */
  summary: string;
}

/** A platform's own library suffixes, which a portable `lib=` should not carry. */
const PLATFORM_SUFFIX = /\.(so|dylib|dll)$/i;

export interface CodeBlockSourceProps {
  blockId: string;
  blockType: string;
  /** The block's `lib` parameter as written, to say when it will not travel. */
  lib?: string;
  /** The document's own `source`, when it has one. */
  source: string | undefined;
  /** The document's own `build`, when it has one. */
  build: string | undefined;
  /** Where this editor would look, in order, when the document says nothing. */
  conventionCandidates: readonly string[];
  /** True while the candidates above are a convention rather than a statement. */
  inferred: boolean;
  /** The steps in `model.code_build.steps`, for the picker. */
  steps: readonly BuildStepOption[];
  onCommit: (field: "source" | "build", value: string) => void;
}

export function CodeBlockSource({
  blockId,
  blockType,
  lib,
  source,
  build,
  conventionCandidates,
  inferred,
  steps,
  onCommit,
}: CodeBlockSourceProps) {
  // Local while typing, committed on blur or Enter — the same shape the parameter editors use,
  // so a half-typed path never reaches the document and never makes the sheet dirty per letter.
  const [draft, setDraft] = useState(source ?? "");
  useEffect(() => {
    setDraft(source ?? "");
  }, [source]);

  const isCscript = blockType === "extensibility.cscript";

  return (
    <div className="inspector-section" data-testid="code-block-source">
      <h4>Source</h4>
      <label className="inspector-field">
        <span>File</span>
        <input
          type="text"
          value={draft}
          placeholder={conventionCandidates[0] ?? "blocks/ctrl.c"}
          aria-label={`Source file for ${blockId}`}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={() => onCommit("source", draft)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              onCommit("source", draft);
              event.currentTarget.blur();
            } else if (event.key === "Escape") {
              setDraft(source ?? "");
              event.currentTarget.blur();
            }
          }}
        />
      </label>

      {inferred && (
        // Only while the document stays silent. This used to be the whole of what the editor
        // could say about a `cscript` block's source; now it is what it says until someone
        // answers the question above it.
        <p className="inspector-note" data-testid="source-is-a-convention">
          This block's parameter names a compiled library, so its source is looked for by
          convention: {conventionCandidates.join(", ")}. Name the file above to say which it is.
        </p>
      )}

      {isCscript && lib !== undefined && PLATFORM_SUFFIX.test(lib) && (
        // #222 asks this question outright: a sheet carrying `build/ctrl.so` does not open on a
        // machine that builds `.dylib`. The engine already resolves a stem to each platform's
        // own names -- `lib=./gain` tries `libgain.so` and `gain.so` on Linux -- so the stem is
        // the portable spelling and the suffix is the one that pins the sheet to one machine.
        <p className="inspector-note" data-testid="lib-has-platform-suffix">
          <code>{lib}</code> names one platform's library. Dropping the suffix —{" "}
          <code>{lib.replace(PLATFORM_SUFFIX, "")}</code> — lets the engine resolve it to{" "}
          <code>.so</code>, <code>.dylib</code> or <code>.dll</code> on whichever machine opens this
          sheet.
        </p>
      )}

      {isCscript && steps.length > 0 && (
        <label className="inspector-field">
          <span>Build step</span>
          {/* A picker over the sheet's own steps, never free text: a step id typed by hand is a
              refusal waiting to happen, and the list is right here. */}
          <select
            value={build ?? ""}
            aria-label={`Build step for ${blockId}`}
            onChange={(event) => onCommit("build", event.target.value)}
          >
            <option value="">(not built by this sheet)</option>
            {steps.map((step) => (
              <option key={step.id} value={step.id}>
                {step.summary === "" ? step.id : `${step.id} — ${step.summary}`}
              </option>
            ))}
          </select>
        </label>
      )}

      {isCscript && steps.length === 0 && (
        <p className="inspector-note" data-testid="no-build-plan">
          This sheet has no build steps, so nothing here compiles this block's library. Its{" "}
          <code>lib</code> has to name one that already exists.{" "}
          {/* #496: the way to change that, one click away instead of behind Ctrl+B. */}
          <button
            type="button"
            className="inspector-link"
            onClick={() => globalThis.dispatchEvent(new CustomEvent("gensim:open-build-plan"))}
          >
            Open the Build Plan
          </button>
        </p>
      )}

      {build !== undefined && !isCscript && (
        // The schema permits `build` only on a cscript block, so a document carrying one
        // elsewhere is already wrong; saying so is better than drawing a field that implies it
        // is allowed.
        <p className="inspector-note" data-testid="build-not-permitted">
          This block carries a build step, which only a C Script block may have.
        </p>
      )}
    </div>
  );
}
