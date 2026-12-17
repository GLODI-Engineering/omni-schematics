/**
 * #522: the Measurements panel's signal list is not clipped by the dialog. It is drawn in the
 * page's body, fixed at the field's rectangle (under it, or above it when there is more room
 * there), instead of inside the dialog's scrolling content.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { initEngine, resetEngineForTests } from "../engine/engine";
import type { ModelDocument } from "../model/types";
import { resetReadoutForTests } from "../params/readout";
import { useGraphStore, useIpcStore } from "../store";
import { placeList } from "./MeasurementsEditor";
import { SimulationEditor } from "./SimulationEditor";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const WASM = join(REPO_ROOT, "packages", "gsim-wasm", "pkg", "gsim_wasm_bg.wasm");

describe("where the signal list sits (#522)", () => {
  const field = { left: 100, width: 140, top: 480, bottom: 504 };

  it("opens under the field when the list fits there", () => {
    expect(placeList(field, 1000)).toEqual({ left: 100, width: 140, top: 506, maxHeight: 220 });
  });

  it("opens above the field when there is more room above", () => {
    const low = { ...field, top: 880, bottom: 904 };
    expect(placeList(low, 1000)).toEqual({ left: 100, width: 140, bottom: 122, maxHeight: 220 });
  });

  it("stays under the field, shortened, when below is the roomier side", () => {
    const high = { ...field, top: 60, bottom: 84 };
    expect(placeList(high, 250)).toEqual({ left: 100, width: 140, top: 86, maxHeight: 156 });
  });
});

describe("the signal list is drawn outside the dialog (#522)", () => {
  beforeAll(async () => {
    resetEngineForTests();
    resetReadoutForTests();
    await initEngine(new Uint8Array(readFileSync(WASM)));
  }, 30_000);

  beforeEach(() => {
    useGraphStore.setState(useGraphStore.getInitialState());
    const doc: ModelDocument = JSON.parse(
      readFileSync(join(REPO_ROOT, "examples", "buck_converter.gsim_sch"), "utf8"),
    );
    useGraphStore.getState().loadDocument(doc);
    useIpcStore.getState().setRunMeasurements(null);
    render(<SimulationEditor />);
    fireEvent.click(screen.getByRole("tab", { name: "Measurements" }));
    fireEvent.click(screen.getByRole("button", { name: "Add measurement" }));
  });

  afterEach(cleanup);

  it("is a child of the body, fixed at the field, and a pick still sets the row", () => {
    fireEvent.focus(screen.getByLabelText("m1 out"));
    const list = screen.getByLabelText("m1 out signals");
    expect(list.parentElement).toBe(document.body);
    expect(document.querySelector(".simulation-editor")?.contains(list)).toBe(false);
    expect(list.style.top).not.toBe("");
    fireEvent.mouseDown(screen.getByRole("button", { name: "I(L1) I(l1)" }));
    expect(useGraphStore.getState().document.model.simulation.measurements?.[0]?.out).toBe("I(l1)");
    expect(screen.queryByLabelText("m1 out signals")).toBeNull();
  });
});
