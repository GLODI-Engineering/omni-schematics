/**
 * Where a code block's source is, typed rather than guessed (#222).
 *
 * #263 states the acceptance plainly: the "looked for by convention" note appears **only** when
 * `source` is absent, and the build step is a picker over the sheet's own plan rather than free
 * text, because a step id typed by hand is a refusal waiting to happen.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { CodeBlockSource } from "./CodeBlockSource";

const CONVENTION = ["blocks/ctrl.c", "blocks/ctrl.cpp", "build/ctrl.c"];
const STEPS = [
  { id: "ctrl", summary: "code/cscript_ctrl.c, code/control_law.c" },
  { id: "mod", summary: "code/cscript_mod.c" },
];

function renderSection(overrides: Partial<Parameters<typeof CodeBlockSource>[0]> = {}) {
  const onCommit = vi.fn();
  render(
    <CodeBlockSource
      blockId="CTRL"
      blockType="extensibility.cscript"
      source={undefined}
      build={undefined}
      conventionCandidates={CONVENTION}
      inferred={true}
      steps={STEPS}
      onCommit={onCommit}
      {...overrides}
    />,
  );
  return onCommit;
}

describe("the convention note", () => {
  it("is shown, with the candidates, while the document says nothing", () => {
    renderSection();
    const note = screen.getByTestId("source-is-a-convention");
    expect(note.textContent).toContain("blocks/ctrl.c");
    expect(note.textContent).toContain("looked for by convention");
  });

  it("is gone once the document names the file", () => {
    // Driven by `inferred`, which `scriptedSourceFor` sets — not by a second rule here that
    // could disagree with the one the run uses.
    renderSection({ source: "firmware/control_law.c", inferred: false });
    expect(screen.queryByTestId("source-is-a-convention")).toBeNull();
  });
});

describe("the source field", () => {
  it("shows what the document says", () => {
    renderSection({ source: "firmware/control_law.c", inferred: false });
    const input = screen.getByLabelText("Source file for CTRL") as HTMLInputElement;
    expect(input.value).toBe("firmware/control_law.c");
  });

  it("offers the first convention candidate as its placeholder", () => {
    renderSection();
    const input = screen.getByLabelText("Source file for CTRL") as HTMLInputElement;
    expect(input.placeholder).toBe("blocks/ctrl.c");
    expect(input.value).toBe("");
  });

  it("commits on blur, not on every keystroke", () => {
    // A half-typed path must not reach the document, and must not make the sheet dirty per
    // letter.
    const onCommit = renderSection();
    const input = screen.getByLabelText("Source file for CTRL");
    fireEvent.change(input, { target: { value: "firmware/ctrl.c" } });
    expect(onCommit).not.toHaveBeenCalled();
    fireEvent.blur(input);
    expect(onCommit).toHaveBeenCalledWith("source", "firmware/ctrl.c");
  });

  it("commits on Enter", () => {
    const onCommit = renderSection();
    const input = screen.getByLabelText("Source file for CTRL");
    fireEvent.change(input, { target: { value: "firmware/ctrl.c" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onCommit).toHaveBeenCalledWith("source", "firmware/ctrl.c");
  });

  it("abandons the edit on Escape", () => {
    const onCommit = renderSection({ source: "kept.c", inferred: false });
    const input = screen.getByLabelText("Source file for CTRL") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "typed-then-regretted.c" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(onCommit).not.toHaveBeenCalled();
    expect(input.value).toBe("kept.c");
  });
});

describe("the build step", () => {
  it("is a picker over the sheet's own steps, each naming its sources", () => {
    renderSection();
    const select = screen.getByLabelText("Build step for CTRL") as HTMLSelectElement;
    const options = [...select.options].map((option) => option.textContent);
    expect(options[0]).toContain("not built by this sheet");
    expect(options.some((text) => text?.includes("ctrl — code/cscript_ctrl.c"))).toBe(true);
    expect(options.some((text) => text?.includes("mod"))).toBe(true);
  });

  it("commits the chosen step", () => {
    const onCommit = renderSection();
    fireEvent.change(screen.getByLabelText("Build step for CTRL"), { target: { value: "mod" } });
    expect(onCommit).toHaveBeenCalledWith("build", "mod");
  });

  it("commits an empty string for the no-step choice, which removes the field", () => {
    const onCommit = renderSection({ build: "ctrl" });
    fireEvent.change(screen.getByLabelText("Build step for CTRL"), { target: { value: "" } });
    expect(onCommit).toHaveBeenCalledWith("build", "");
  });

  it("says so, rather than offering an empty picker, when the sheet has no plan", () => {
    renderSection({ steps: [] });
    expect(screen.queryByLabelText("Build step for CTRL")).toBeNull();
    expect(screen.getByTestId("no-build-plan").textContent).toContain("no build steps");
  });

  it("is not offered for a block type that may not have one", () => {
    // The schema permits `build` only on a cscript block.
    renderSection({ blockType: "extensibility.pyblock", inferred: false, source: "ctrl.py" });
    expect(screen.queryByLabelText("Build step for CTRL")).toBeNull();
    expect(screen.queryByTestId("no-build-plan")).toBeNull();
  });

  it("flags a build step on a block that may not carry one", () => {
    renderSection({ blockType: "extensibility.pyblock", build: "ctrl", inferred: false });
    expect(screen.getByTestId("build-not-permitted").textContent).toContain("only a C Script");
  });
});

describe("a lib that will not travel (#222)", () => {
  it("says so, and shows the portable spelling", () => {
    // The engine resolves a stem to each platform's own library names, so the suffix is what
    // pins a sheet to one machine.
    renderSection({ lib: "build/ctrl.so" });
    const note = screen.getByTestId("lib-has-platform-suffix");
    expect(note.textContent).toContain("build/ctrl");
    expect(note.textContent).toContain(".dylib");
  });

  it("says nothing for a stem, which is already portable", () => {
    renderSection({ lib: "build/ctrl" });
    expect(screen.queryByTestId("lib-has-platform-suffix")).toBeNull();
  });

  it("says nothing for a block type that has no lib at all", () => {
    renderSection({ blockType: "extensibility.pyblock", lib: undefined, inferred: false });
    expect(screen.queryByTestId("lib-has-platform-suffix")).toBeNull();
  });
});
