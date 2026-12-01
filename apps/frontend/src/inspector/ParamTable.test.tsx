/**
 * FE-60: ParamTable tests
 *
 * Acceptance:
 * - test_param_table_add: clicking 'Add row' appends a new entry with placeholder name.
 * - test_param_table_duplicate_name: entering an existing name shows inline error and does not commit.
 * - test_param_table_cycle: typing `b` into row a's value when b references a shows cycle error.
 */

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import React from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { initEngine, resetEngineForTests } from "../engine/engine";
import { ParamTable } from "./ParamTable";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const WASM = join(REPO_ROOT, "packages", "gsim-wasm", "pkg", "gsim_wasm_bg.wasm");

// Since omni#330 the inline refusal is the compiler's, so these render against the real engine.
// The panel used to decide for itself what a cycle was, with a regex that could not see one
// written as an expression.
beforeAll(async () => {
  resetEngineForTests();
  await initEngine(new Uint8Array(readFileSync(WASM)));
}, 30_000);

afterEach(cleanup);

describe("FE-60: ParamTable", () => {
  it("test_param_table_add: clicking 'Add row' appends a new entry with placeholder name", () => {
    const onChange = vi.fn();
    render(React.createElement(ParamTable, { params: [], onChange }));

    fireEvent.click(screen.getByRole("button", { name: /add.?row|add.?param/i }));

    expect(screen.getByPlaceholderText(/param name/i)).toBeTruthy();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("test_param_table_duplicate_name: entering an existing name shows inline error and does not commit", () => {
    const onChange = vi.fn();
    render(
      React.createElement(ParamTable, {
        params: [{ name: "Rload", value: 1000 }],
        onChange,
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: /add.?row|add/i }));
    const pendingName = screen.getByPlaceholderText(/param name/i);
    fireEvent.change(pendingName, { target: { value: "Rload" } });
    fireEvent.blur(pendingName);

    expect(screen.getByText(/name already in use|already in use|duplicate/i)).toBeTruthy();
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getAllByText("Rload").length).toBe(1);
  });

  it("test_param_table_cycle: typing `b` into row a's value when b references a shows the cycle error", () => {
    const onChange = vi.fn();
    render(
      React.createElement(ParamTable, {
        params: [
          { name: "a", value: 1 },
          { name: "b", value: "a" },
        ],
        onChange,
      }),
    );

    const rowA = screen.getByText("a").closest("tr");
    expect(rowA).toBeTruthy();
    const aValueInput = rowA?.querySelector("td.param-row__value input") as HTMLInputElement;
    expect(aValueInput).toBeTruthy();

    fireEvent.change(aValueInput, { target: { value: "b" } });
    fireEvent.blur(aValueInput);

    // The engine's own sentence, not a phrasing of ours: it names every parameter in the loop
    // and prints the loop itself, which is what a user has to see to know which edge to cut.
    expect(screen.getByText(/defined in terms of each other/i).textContent).toMatch(/a -> b -> a/);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("a cycle written as an expression is refused too (#330)", () => {
    // The hole this issue was filed for. `{a + 1}` is not a bare identifier, so the old
    // dependency map had no edge for it and this edit was committed to the sheet in silence --
    // measured, with `onChange` carrying the loop. The user then met it at Run.
    const onChange = vi.fn();
    render(
      React.createElement(ParamTable, {
        params: [
          { name: "a", value: 1 },
          { name: "b", value: "{a + 1}" },
        ],
        onChange,
      }),
    );

    const rowA = screen.getByText("a").closest("tr");
    const aValue = rowA?.querySelector("td.param-row__value input") as HTMLInputElement;
    fireEvent.change(aValue, { target: { value: "{b + 1}" } });
    fireEvent.blur(aValue);

    expect(screen.getByText(/defined in terms of each other/i).textContent).toMatch(/a -> b -> a/);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("an expression naming nothing is refused, with the reason", () => {
    // Not a cycle, and the point is that it no longer has to be one: the check is "does this
    // table still resolve", which is the question the compiler answers.
    const onChange = vi.fn();
    render(
      React.createElement(ParamTable, {
        params: [{ name: "a", value: 1 }],
        onChange,
      }),
    );

    const rowA = screen.getByText("a").closest("tr");
    const aValue = rowA?.querySelector("td.param-row__value input") as HTMLInputElement;
    fireEvent.change(aValue, { target: { value: "{Rmissing * 2}" } });
    fireEvent.blur(aValue);

    expect(screen.getByText(/Rmissing/)).toBeTruthy();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("an edit that resolves is committed, so the refusal is not refusing everything", () => {
    const onChange = vi.fn();
    render(
      React.createElement(ParamTable, {
        params: [
          { name: "a", value: 1 },
          { name: "b", value: "{a + 1}" },
        ],
        onChange,
      }),
    );

    const rowA = screen.getByText("a").closest("tr");
    const aValue = rowA?.querySelector("td.param-row__value input") as HTMLInputElement;
    fireEvent.change(aValue, { target: { value: "7" } });
    fireEvent.blur(aValue);

    expect(onChange).toHaveBeenCalled();
    const committed = onChange.mock.calls[0]?.[0] as Array<{ name: string; value: unknown }>;
    expect(committed.find((row) => row.name === "a")?.value).toBe(7);
  });
});
