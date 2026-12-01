/**
 * FE-60: ParamExpressionInput
 *
 * Acceptance:
 * - typing '1000' commits value=1000 (number).
 * - typing 'Rload' commits value='Rload' (string) and shows the resolved 1000.
 * - typing '{Rload * 2}' commits value='{Rload * 2}' and shows 2000.
 *
 * The readout is the engine's answer since #329, so these render against the real WebAssembly
 * module rather than a hand-written evaluator. That is the point: the number this component
 * shows and the number the netlist carries now come from one implementation, and a test that
 * stubbed the engine out would be asserting the plumbing and not the claim.
 */

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import React from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { initEngine, resetEngineForTests } from "../engine/engine";
import { ParamExpressionInput } from "./ParamExpressionInput";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const WASM = join(REPO_ROOT, "packages", "gsim-wasm", "pkg", "gsim_wasm_bg.wasm");

beforeAll(async () => {
  resetEngineForTests();
  await initEngine(new Uint8Array(readFileSync(WASM)));
}, 30_000);

afterEach(cleanup);

describe("FE-60: ParamExpressionInput", () => {
  it("test_param_expression_input_number: typing '1000' commits value=1000 (number)", () => {
    const onChange = vi.fn();
    render(React.createElement(ParamExpressionInput, { params: {}, onChange }));

    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "1000" } });
    fireEvent.blur(input);

    expect(onChange).toHaveBeenCalledWith(1000);
  });

  it("test_param_expression_input_reference: typing 'Rload' commits value='Rload' (string) and shows the resolved 1000", () => {
    const onChange = vi.fn();
    render(React.createElement(ParamExpressionInput, { params: { Rload: 1000 }, onChange }));

    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "Rload" } });
    fireEvent.blur(input);

    expect(onChange).toHaveBeenCalledWith("Rload");
    expect(screen.getByText("1000")).toBeTruthy();
  });

  it("test_param_expression_input_expr: typing '{Rload * 2}' commits value='{Rload * 2}' and shows 2000", () => {
    const onChange = vi.fn();
    render(React.createElement(ParamExpressionInput, { params: { Rload: 1000 }, onChange }));

    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "{Rload * 2}" } });
    fireEvent.blur(input);

    expect(onChange).toHaveBeenCalledWith("{Rload * 2}");
    expect(screen.getByText("2000")).toBeTruthy();
  });

  it("shows no readout for a half-typed expression, and keeps taking input", () => {
    // The state the user is in for most of the time they are typing one. It has to be
    // indistinguishable from "nothing to show": before #329 the component reached that by
    // catching its own parser's exception, and now by the engine reporting that §5.1 gives the
    // text no meaning. What must not happen is `{3 +` appearing beside the box as a value.
    render(React.createElement(ParamExpressionInput, { params: { Rload: 1000 } }));

    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "{Rload /" } });
    expect(screen.queryByText("{Rload /")).toBeNull();
    expect(screen.queryByText("1000")).toBeNull();

    // Finish the expression and the readout arrives, from the same component state.
    fireEvent.change(input, { target: { value: "{Rload / 4}" } });
    expect(screen.getByText("250")).toBeTruthy();
  });
});
