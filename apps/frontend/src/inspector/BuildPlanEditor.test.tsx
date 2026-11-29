/**
 * The sheet's build plan, written in the editor rather than by hand (#263).
 *
 * The acceptance #263 sets: a plan can be created and edited without opening the `.gsim_sch` as
 * text; "Read defines from source" fills the list and pairs each with a model parameter; a
 * define whose `from` names no parameter is visibly wrong **with the same wording the Problems
 * entry uses**; and nothing here duplicates the Problems panel.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { type BuildPlan, BuildPlanEditor, underivable } from "./BuildPlanEditor";

const PARAMS = [{ name: "L_f" }, { name: "k_gain" }];

const SOURCE = `
#ifndef K_GAIN
#define K_GAIN 2.0
#endif
#ifndef F_SW
#define F_SW 250000.0
#endif
`;

function renderEditor(plan: BuildPlan | undefined, readSource = vi.fn().mockResolvedValue(SOURCE)) {
  const onChange = vi.fn();
  render(
    <BuildPlanEditor plan={plan} params={PARAMS} readSource={readSource} onChange={onChange} />,
  );
  return { onChange, readSource };
}

describe("a sheet with no plan", () => {
  it("says so, and offers to start one", () => {
    renderEditor(undefined);
    expect(screen.getByTestId("no-steps").textContent).toContain("No steps yet");
    expect(screen.getByRole("button", { name: "Add a step" })).toBeTruthy();
  });

  it("gains a step with a unique id", () => {
    const { onChange } = renderEditor(undefined);
    fireEvent.click(screen.getByRole("button", { name: "Add a step" }));
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ steps: [{ id: "step1", sources: [] }] }),
    );
  });

  it("gives a new step an id no existing step has", () => {
    // Two steps sharing an id is a document the engine refuses, and the obvious implementation
    // -- number by how many there are -- produces one as soon as a step has been removed.
    const { onChange } = renderEditor({
      steps: [
        { id: "step1", sources: ["a.c"] },
        { id: "step3", sources: ["b.c"] },
      ],
    });
    fireEvent.click(screen.getByRole("button", { name: "Add a step" }));
    const next = onChange.mock.calls[0]?.[0] as BuildPlan;
    const ids = next.steps.map((step) => step.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toHaveLength(3);
  });

  it("is left absent rather than written as an empty plan", () => {
    // A document carrying `"code_build": {"steps": []}` claims to describe a build and
    // describes none; §20 says an absent section means nothing builds this sheet's blocks.
    const { onChange } = renderEditor({ steps: [] });
    fireEvent.blur(screen.getByLabelText("Include directories"), { target: { value: "" } });
    expect(onChange).toHaveBeenCalledWith(undefined);
  });
});

describe("the sheet-wide fields", () => {
  it("take a comma-separated list", () => {
    const { onChange } = renderEditor({ steps: [] });
    fireEvent.blur(screen.getByLabelText("Include directories"), {
      target: { value: "code, code/generated" },
    });
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ includes: ["code", "code/generated"] }),
    );
  });

  it("show what the document already says", () => {
    renderEditor({ steps: [], libs: ["m"], flags: ["-ffast-math"] });
    expect((screen.getByLabelText("Libraries") as HTMLInputElement).value).toBe("m");
    expect((screen.getByLabelText("Compiler flags") as HTMLInputElement).value).toBe("-ffast-math");
  });
});

describe("a define whose parameter is missing", () => {
  const plan: BuildPlan = {
    steps: [{ id: "ctrl", sources: ["code/ctrl.c"], defines: [{ name: "F_SW", from: "f_sw" }] }],
  };

  it("is marked, in the engine's own words", () => {
    // #260 puts this sentence in the Problems panel at Run, and the same question answered two
    // different ways reads as two different problems.
    //
    // Written out literally rather than compared against `underivable()`, which would compare
    // the code with itself and pass however the wording drifted. This string is
    // `CompileError::UnderivableDefine`'s own `Display`, from
    // `gsim-core/crates/gsim-core/src/compile/mod.rs`, with its `absent` reason.
    renderEditor(plan);
    const note = screen.getByTestId("underivable-F_SW");
    expect(note.textContent).toBe(
      "define 'F_SW' is built from model parameter 'f_sw', and that parameter is absent. " +
        "Refusing to build rather than guess: a block compiled without this define would " +
        "disagree with the circuit it is wired into, and the run would report a confident " +
        "wrong answer",
    );
    // And the helper agrees with it, so the component and the sentence cannot part company.
    expect(underivable("F_SW", "f_sw")).toBe(note.textContent);
  });

  it("is marked when `from` is empty too, which is the same mistake unfinished", () => {
    renderEditor({
      steps: [{ id: "ctrl", sources: ["code/ctrl.c"], defines: [{ name: "F_SW", from: "" }] }],
    });
    const note = screen.getByTestId("underivable-F_SW");
    // Not the engine's sentence with an empty name in it: `model parameter ''` reads as a bug
    // in the editor rather than as a question the user has not answered yet.
    expect(note.textContent).toContain("names no model parameter");
    expect(note.textContent).not.toContain("parameter ''");
    // The consequence is the same one, word for word, because it is the same consequence.
    expect(note.textContent).toContain(
      "Refusing to build rather than guess: a block compiled without this define would " +
        "disagree with the circuit it is wired into, and the run would report a confident " +
        "wrong answer",
    );
  });

  it("is not marked once it names a parameter the sheet has", () => {
    renderEditor({
      steps: [
        { id: "ctrl", sources: ["code/ctrl.c"], defines: [{ name: "K_GAIN", from: "k_gain" }] },
      ],
    });
    expect(screen.queryByTestId("underivable-K_GAIN")).toBeNull();
  });

  it("can be bound by typing the parameter", () => {
    const { onChange } = renderEditor(plan);
    fireEvent.blur(screen.getByLabelText("Model parameter for F_SW"), {
      target: { value: "  k_gain  " },
    });
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        steps: [expect.objectContaining({ defines: [{ name: "F_SW", from: "k_gain" }] })],
      }),
    );
  });
});

describe("reading defines from a source", () => {
  const plan: BuildPlan = { steps: [{ id: "ctrl", sources: ["code/ctrl.c"] }] };

  it("offers each macro, paired with a parameter where the names match", async () => {
    const { onChange } = renderEditor(plan);
    fireEvent.click(screen.getByRole("button", { name: "Read defines from source" }));
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        steps: [
          expect.objectContaining({
            defines: [
              { name: "K_GAIN", from: "k_gain" },
              { name: "F_SW", from: "" },
            ],
          }),
        ],
      }),
    );
  });

  it("keeps a binding the user already made", async () => {
    // Merged, not replaced: reading the file again must not undo an answer.
    const bound: BuildPlan = {
      steps: [
        { id: "ctrl", sources: ["code/ctrl.c"], defines: [{ name: "F_SW", from: "k_gain" }] },
      ],
    };
    const { onChange } = renderEditor(bound);
    fireEvent.click(screen.getByRole("button", { name: "Read defines from source" }));
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    const next = onChange.mock.calls[0]?.[0] as BuildPlan;
    expect(next.steps[0]?.defines).toContainEqual({ name: "F_SW", from: "k_gain" });
    expect(next.steps[0]?.defines).toContainEqual({ name: "K_GAIN", from: "k_gain" });
  });

  it("says so when the source guards nothing, rather than doing nothing", async () => {
    const { onChange } = renderEditor(plan, vi.fn().mockResolvedValue("int main(void){return 0;}"));
    fireEvent.click(screen.getByRole("button", { name: "Read defines from source" }));
    await waitFor(() => expect(screen.getByTestId("read-note")).toBeTruthy());
    expect(screen.getByTestId("read-note").textContent).toContain("No overridable defines");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("says so outside VS Code, where there is no workspace to read", async () => {
    render(<BuildPlanEditor plan={plan} params={PARAMS} readSource={null} onChange={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Read defines from source" }));
    await waitFor(() => expect(screen.getByTestId("read-note")).toBeTruthy());
    expect(screen.getByTestId("read-note").textContent).toContain("outside VS Code");
  });
});

// ---------------------------------------------------------------------------
// A define may carry a literal instead of a parameter (§20)
// ---------------------------------------------------------------------------

describe("a define that carries a literal", () => {
  it("is not called underivable, because it has its value", () => {
    // Found by `check-types-cover-schema.mjs`: `CodeDefine.literal` was in the schema and
    // missing from the generated type, so this editor treated every define as parameter-bound
    // and would have marked a perfectly good one.
    renderEditor({
      steps: [
        { id: "ctrl", sources: ["code/ctrl.c"], defines: [{ name: "F_SW", literal: 250000 }] },
      ],
    });
    expect(screen.queryByTestId("underivable-F_SW")).toBeNull();
  });

  it("shows the literal where the author wrote it", () => {
    renderEditor({
      steps: [
        { id: "ctrl", sources: ["code/ctrl.c"], defines: [{ name: "F_SW", literal: 250000 }] },
      ],
    });
    expect((screen.getByLabelText("Literal for F_SW") as HTMLInputElement).value).toBe("250000");
  });

  it("keeps a number a number", () => {
    // §20 lets a literal be a number, a bool or a string. Writing `2.0` as `"2.0"` would put
    // quotes on a compile line where the author wrote a quantity.
    const { onChange } = renderEditor({
      steps: [{ id: "ctrl", sources: ["code/ctrl.c"], defines: [{ name: "F_SW" }] }],
    });
    fireEvent.blur(screen.getByLabelText("Literal for F_SW"), { target: { value: "250000" } });
    const next = onChange.mock.calls[0]?.[0] as BuildPlan;
    expect(next.steps[0]?.defines?.[0]?.literal).toBe(250000);
  });

  it("keeps a word a word", () => {
    const { onChange } = renderEditor({
      steps: [{ id: "ctrl", sources: ["code/ctrl.c"], defines: [{ name: "MODE" }] }],
    });
    fireEvent.blur(screen.getByLabelText("Literal for MODE"), { target: { value: "FAST" } });
    const next = onChange.mock.calls[0]?.[0] as BuildPlan;
    expect(next.steps[0]?.defines?.[0]?.literal).toBe("FAST");
  });

  it("is removed, not blanked, when the field is cleared", () => {
    const { onChange } = renderEditor({
      steps: [{ id: "ctrl", sources: ["code/ctrl.c"], defines: [{ name: "F_SW", literal: 1 }] }],
    });
    fireEvent.blur(screen.getByLabelText("Literal for F_SW"), { target: { value: "  " } });
    const next = onChange.mock.calls[0]?.[0] as BuildPlan;
    expect(next.steps[0]?.defines?.[0]).toEqual({ name: "F_SW" });
  });

  it("is refused alongside a parameter, rather than one being preferred silently", () => {
    // §20 refuses both. Preferring one would be this editor choosing which number a block is
    // compiled with — the decision the define mechanism exists to take away from guesswork.
    renderEditor({
      steps: [
        {
          id: "ctrl",
          sources: ["code/ctrl.c"],
          defines: [{ name: "K_GAIN", from: "k_gain", literal: 3 }],
        },
      ],
    });
    const note = screen.getByTestId("ambiguous-K_GAIN");
    expect(note.textContent).toContain("exactly one may carry the value");
    expect(screen.queryByTestId("underivable-K_GAIN")).toBeNull();
  });

  it("still marks a define that carries neither", () => {
    renderEditor({
      steps: [{ id: "ctrl", sources: ["code/ctrl.c"], defines: [{ name: "F_SW" }] }],
    });
    expect(screen.getByTestId("underivable-F_SW").textContent).toContain(
      "names no model parameter and carries no literal",
    );
  });
});
