/**
 * The number beside a field is the engine's answer, through the panel that shows it.
 *
 * `readout.test.ts` asserts the module's contract and `params/engine-agreement.test.ts` holds
 * the two engine routes to each other. Neither notices if the **panel** stops asking: before
 * this file, deleting the sheet-table resolution outright failed two tests, both of them in
 * `readout.test.ts`, and every inspector test stayed green. A readout nothing renders is the
 * failure a user would actually see, so it is asserted here, through `BlockInspector`, from the
 * store's own `model.params` to the text on screen.
 */

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { act, render, screen } from "@testing-library/react";
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { initEngine, resetEngineForTests } from "../engine/engine";
import type { BlockMetadata } from "../model/types";
import { useGraphStore } from "../store";
import { BlockInspector } from "./BlockInspector";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const WASM = join(REPO_ROOT, "packages", "gsim-wasm", "pkg", "gsim_wasm_bg.wasm");

beforeAll(async () => {
  resetEngineForTests();
  await initEngine(new Uint8Array(readFileSync(WASM)));
}, 30_000);

/** Put one declaration on the sheet the panel reads its table from. */
function sheetDeclares(params: { name: string; value: string | number }[]): void {
  // Through `act`, because a mounted panel re-renders on this: the store write is the
  // equivalent of the user editing the sheet's parameter table.
  act(() => {
    useGraphStore.setState((state) => ({
      ...state,
      document: { ...state.document, model: { ...state.document.model, params } },
    }));
  });
}

const numberField = {
  params: [{ name: "R", type: "number", label: "R" }],
} as unknown as BlockMetadata;

beforeEach(() => sheetDeclares([]));
afterEach(() => sheetDeclares([]));

describe("the inspector's resolved-value readout", () => {
  it("resolves a block parameter against the sheet's table", () => {
    // Two resolutions in one render, and both are the engine's: the sheet's `Rload` becomes
    // 1000, and this field's `{Rload / 2}` becomes 500 against it.
    sheetDeclares([{ name: "Rload", value: 1000 }]);

    render(
      React.createElement(BlockInspector, {
        blockId: "r1",
        blockType: "passive.resistor",
        params: { R: "{Rload / 2}" },
        metadata: numberField,
      }),
    );

    expect(screen.getByText("500")).toBeTruthy();
  });

  it("resolves a chain the sheet declares out of order", () => {
    // The panel hands the engine the declarations exactly as the document carries them, so the
    // topological order is the engine's problem and not a loop in the editor.
    sheetDeclares([
      { name: "Rhalf", value: "{Rload / 2}" },
      { name: "Rload", value: 1000 },
    ]);

    render(
      React.createElement(BlockInspector, {
        blockId: "r1",
        blockType: "passive.resistor",
        params: { R: "Rhalf" },
        metadata: numberField,
      }),
    );

    expect(screen.getByText("500")).toBeTruthy();
  });

  it("shows nothing beside a parameter that does not resolve, and still renders the field", () => {
    sheetDeclares([{ name: "Rload", value: 1000 }]);

    render(
      React.createElement(BlockInspector, {
        blockId: "r1",
        blockType: "passive.resistor",
        params: { R: "{Rmissing * 2}" },
        metadata: numberField,
      }),
    );

    // The box itself is there with the text the user wrote -- a refusal greys out the readout,
    // it does not take the field away.
    expect((screen.getByRole("textbox") as HTMLInputElement).value).toBe("{Rmissing * 2}");
    expect(screen.queryByText("2000")).toBeNull();
  });
});
