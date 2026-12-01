import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
/**
 * An unset value shows what it will be worth (#291).
 *
 * Found while verifying #275 in a real VS Code window: a composite's promoted parameter that an
 * instance does not set showed an **empty box**, so the one thing the outer block exists to
 * tell you — what is this capacitance, then? — was the one thing not on screen, and the user
 * had to open the composite to find out.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { initEngine, resetEngineForTests } from "../engine/engine";
import { ParamExpressionInput } from "./ParamExpressionInput";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const WASM = join(REPO_ROOT, "packages", "gsim-wasm", "pkg", "gsim_wasm_bg.wasm");

// The inherited hint is a resolved value like any other, and since #329 that means the engine
// resolves it -- so these render against the real module. Without it the hint still says
// `inherited`, which is the half of #291 that does not need a number; the number is the other
// half and it is what these assert.
beforeAll(async () => {
  resetEngineForTests();
  await initEngine(new Uint8Array(readFileSync(WASM)));
}, 30_000);

describe("a field with nothing typed in it", () => {
  it("shows the inherited value, and says that it is inherited", () => {
    // Both, deliberately: the placeholder fills the box so it does not read as "unset, and
    // nobody knows", and the word says it is not this instance's own.
    render(<ParamExpressionInput ariaLabel="C" inherited={1e-12} />);
    const input = screen.getByLabelText("C") as HTMLInputElement;
    expect(input.value).toBe("");
    expect(input.placeholder).toBe("1e-12");
    expect(screen.getByTestId("inherited-value").textContent).toContain("inherited");
    expect(screen.getByTestId("inherited-value").textContent).toContain("1e-12");
  });

  it("says nothing when there is nothing to inherit", () => {
    render(<ParamExpressionInput ariaLabel="C" />);
    expect(screen.queryByTestId("inherited-value")).toBeNull();
    expect((screen.getByLabelText("C") as HTMLInputElement).placeholder).toBe("");
  });

  it("resolves an inherited parameter reference, like any other value", () => {
    render(<ParamExpressionInput ariaLabel="C" inherited="{C_BASE}" params={{ C_BASE: 4.7e-6 }} />);
    expect(screen.getByTestId("inherited-value").textContent).toContain("0.0000047");
  });
});

describe("a field the instance sets", () => {
  it("shows no inherited hint, because the value is its own", () => {
    render(<ParamExpressionInput ariaLabel="C" value={2.2e-9} inherited={1e-12} />);
    expect(screen.queryByTestId("inherited-value")).toBeNull();
  });

  it("still shows none when the typed value happens to equal the inherited one", () => {
    // The two differ the moment the definition changes underneath, so a value this instance
    // typed is its own whatever it currently equals.
    render(<ParamExpressionInput ariaLabel="C" value={1e-12} inherited={1e-12} />);
    expect(screen.queryByTestId("inherited-value")).toBeNull();
  });
});

describe("clearing a value", () => {
  it("returns to the inherited display rather than to a blank", () => {
    // #291's "done when" asks for exactly this: a user who types a value and then changes
    // their mind must be told what they are falling back to.
    const onChange = vi.fn();
    render(
      <ParamExpressionInput ariaLabel="C" value={2.2e-9} inherited={1e-12} onChange={onChange} />,
    );
    const input = screen.getByLabelText("C") as HTMLInputElement;
    expect(screen.queryByTestId("inherited-value")).toBeNull();

    fireEvent.change(input, { target: { value: "" } });
    expect(screen.getByTestId("inherited-value").textContent).toContain("1e-12");
    expect(input.placeholder).toBe("1e-12");
  });

  it("does not commit an empty box as a value", () => {
    // Clearing means "inherit", not "zero" -- and committing `0` for a capacitance would be a
    // short circuit the author never drew.
    const onChange = vi.fn();
    render(
      <ParamExpressionInput ariaLabel="C" value={2.2e-9} inherited={1e-12} onChange={onChange} />,
    );
    const input = screen.getByLabelText("C");
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.blur(input);
    expect(onChange).not.toHaveBeenCalled();
  });
});
