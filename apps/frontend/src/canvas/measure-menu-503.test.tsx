/**
 * #503: the sheet's right-click menu measures what was clicked, and the viewer's menus measure a
 * trace, against the buck compiled by the real engine.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { initEngine, resetEngineForTests } from "../engine/engine";
import { loadCatalogFromManifest } from "../library/catalog";
import type { Model } from "../model/types";
import { useGraphStore, useLibraryStore, useUiStore } from "../store";
import { MeasureMenuItems } from "../waveform/MeasureMenuItems";
import { ContextMenu } from "./ContextMenu";
import { measureMenuItems } from "./measure-menu";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const WASM = join(REPO_ROOT, "packages", "gsim-wasm", "pkg", "gsim_wasm_bg.wasm");
const CATALOG = loadCatalogFromManifest();

beforeAll(async () => {
  resetEngineForTests();
  await initEngine(new Uint8Array(readFileSync(WASM)));
});
afterAll(() => resetEngineForTests());
afterEach(cleanup);

let model: Model;
beforeEach(() => {
  model = JSON.parse(
    readFileSync(join(REPO_ROOT, "examples", "buck_converter.gsim_sch"), "utf8"),
  ).model;
  useLibraryStore.setState({ catalog: CATALOG } as never);
  useGraphStore.setState({ document: { ...useGraphStore.getState().document, model } } as never);
  useUiStore.setState({ simulationDialog: null, hierarchyPath: [] } as never);
});

const measurements = () => useGraphStore.getState().document.model.simulation.measurements ?? [];

function wireAt(block: string, port: string): string {
  const wire = model.wires.find(
    (w) =>
      (w.from.block === block && w.from.port === port) ||
      (w.to.block === block && w.to.port === port),
  );
  if (!wire) throw new Error(`no wire on ${block}.${port}`);
  return wire.id;
}

describe("the sheet's Measure menu", () => {
  it("measures a wire's node: Measure ▸ RMS adds the row and opens the panel on it", () => {
    const items = measureMenuItems({ kind: "wire", wireId: wireAt("rload", "p") }, []);
    expect(items.map((item) => item.label)).toEqual(["Measure V(out)"]);
    const { getByText } = render(
      <ContextMenu
        open
        items={items}
        x={0}
        y={0}
        tiers={[]}
        currentTier=""
        onSelectTier={() => {}}
        onClose={() => {}}
      />,
    );
    fireEvent.mouseEnter(getByText("Measure V(out)"));
    fireEvent.click(getByText("RMS"));
    expect(measurements()).toContainEqual({ name: "rms_v_out", type: "rms", out: "V(out)" });
    expect(useUiStore.getState().simulationDialog).toEqual({
      tab: "measurements",
      flag: { measurement: "rms_v_out", added: true },
    });
  });

  it("measures a part's current", () => {
    expect(measureMenuItems({ kind: "block", blockId: "l1" }, []).map((i) => i.label)).toEqual([
      "Measure I(l1)",
    ]);
  });

  it("is greyed out with the reason on the ground node", () => {
    const [item] = measureMenuItems({ kind: "wire", wireId: wireAt("gnd", "gnd") }, []);
    expect(item).toMatchObject({ disabled: true, title: expect.stringMatching(/ground/) });
  });

  it("is greyed out inside a subsystem", () => {
    expect(measureMenuItems({ kind: "block", blockId: "l1" }, ["sub"])[0]).toMatchObject({
      disabled: true,
    });
  });
});

describe("the viewer's Measure entries", () => {
  it("add the row with the trace's window, in the browser build", async () => {
    const { getByText } = render(
      <MeasureMenuItems signalName="I(l1)" window={{ from: 0.004, to: 0.005 }} onDone={() => {}} />,
    );
    fireEvent.click(getByText("Peak-to-peak"));
    await waitFor(() =>
      expect(measurements()).toContainEqual({
        name: "pp_i_l1",
        type: "pp",
        out: "I(l1)",
        from: 0.004,
        to: 0.005,
      }),
    );
  });
});
