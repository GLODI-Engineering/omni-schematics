/**
 * #497: a current is picked by the part's drawn name, not typed as its netlist name.
 *
 * `converter.phys2sig` reads a branch current only through `branch`, which holds a compiled
 * element name, and only V, L, E and H cards have one the solver can read. The Inspector's
 * `branch` is now a picker over the sheet's parts that do, by designator; a part renamed by a
 * variant change keeps the probe reading it.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { compileSchematic, initEngine, resetEngineForTests } from "../engine/engine";
import { loadCatalogFromManifest } from "../library/catalog";
import type { Block, Model } from "../model/types";
import { resetReadoutForTests } from "../params/readout";
import { useGraphStore, useLibraryStore, useUiStore } from "../store";
import { BranchPicker, branchChoicesOf } from "./BranchPicker";
import { ComponentParamsPanel } from "./ComponentParamsPanel";
import { SOLVED_CURRENT_LETTERS, branchAfterRename } from "./branch-choices";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const CATALOG = loadCatalogFromManifest();

type Engine = Awaited<ReturnType<typeof initEngine>>;
let engine: Engine;

function sheet(name: string): Model {
  return JSON.parse(readFileSync(join(ROOT, "examples", name), "utf8")).model as Model;
}

function phys2sig(branch: string): Block {
  const metadata = CATALOG["converter.phys2sig"];
  if (!metadata) throw new Error("converter.phys2sig is not in the catalogue");
  return {
    id: "meas",
    type: "converter.phys2sig",
    paradigm: metadata.paradigm,
    domain: metadata.domain,
    fidelity: "ideal",
    position: [0, 0],
    rotation: 0,
    mirror: "none",
    params: { node: "", branch },
    ic: {},
  } as Block;
}

beforeAll(async () => {
  resetEngineForTests();
  resetReadoutForTests();
  engine = await initEngine(
    new Uint8Array(readFileSync(join(ROOT, "packages", "gsim-wasm", "pkg", "gsim_wasm_bg.wasm"))),
  );
}, 30_000);

afterAll(() => {
  resetEngineForTests();
  resetReadoutForTests();
});

afterEach(cleanup);

describe("which currents branch can read (#497)", () => {
  it("is the manifest's solved-current letters: V, L, E and H", () => {
    expect([...SOLVED_CURRENT_LETTERS].sort()).toEqual(["E", "H", "L", "V"]);
  });

  it("offers the buck's source, inductor and gate drive, by designator, and no R, C or diode", () => {
    const model = sheet("buck_converter.gsim_sch");
    const choices = branchChoicesOf(engine, model);
    expect(choices?.map((choice) => choice.element)).toEqual(["vin", "Vgate_drive", "l1"]);
    // Labels are the drawn designators, not the netlist names.
    for (const choice of choices ?? []) expect(choice.label).not.toBe(choice.element);
  });

  it("offers a transformer winding with a solved current, named after its winding", () => {
    const choices = branchChoicesOf(engine, sheet("llc_converter.gsim_sch")) ?? [];
    const winding = choices.find((choice) => choice.element === "Etx_sec");
    expect(winding?.label).toMatch(/\(sec\)$/);
    expect(choices.some((choice) => choice.element === "Ftx_pri")).toBe(false);
  });
});

describe("the Inspector's branch field (#497)", () => {
  it("is a picker that stores the element name the compiler writes on the card", () => {
    const model = sheet("buck_converter.gsim_sch");
    model.blocks.push(phys2sig(""));
    const state = useGraphStore.getState();
    useGraphStore.setState({ document: { ...state.document, model } } as never);
    useLibraryStore.setState({ catalog: CATALOG, activeSimulator: "general-simulator" } as never);
    useUiStore.setState({ hierarchyPath: [] } as never);

    const { container } = render(<ComponentParamsPanel blockId="meas" onClose={() => {}} />);
    const select = container.querySelector("[data-branch-picker] select") as HTMLSelectElement;
    expect(select).not.toBeNull();
    const l1 = [...select.options].find((option) => option.value === "l1");
    expect(l1?.textContent).toBe("L1");
    fireEvent.change(select, { target: { value: "l1" } });

    const written = useGraphStore.getState().document.model;
    expect(written.blocks.find((block) => block.id === "meas")?.params.branch).toBe("l1");
    const { netlist } = compileSchematic(engine, written);
    expect(netlist).toMatch(/^meas kind=phys2sig branch=l1$/m);
  });

  it("says so when branch names nothing on the sheet", () => {
    const model = sheet("buck_converter.gsim_sch");
    const state = useGraphStore.getState();
    useGraphStore.setState({ document: { ...state.document, model } } as never);
    const { getByRole } = render(<BranchPicker label="Branch" value="rload" onCommit={() => {}} />);
    expect(getByRole("alert").textContent).toContain("0 V source in series");
  });
});

describe("a renamed part keeps the probe (#497)", () => {
  it("follows a variant rename, keeping the letter the compiler put in front", () => {
    expect(branchAfterRename("l1", "l1", "l2")).toBe("l2");
    expect(
      branchAfterRename("Vsource-voltage-dc-1", "source-voltage-dc-1", "source-voltage-sin-1"),
    ).toBe("Vsource-voltage-sin-1");
    expect(branchAfterRename("vin", "l1", "l2")).toBe("vin");
    expect(branchAfterRename("X1.l1", "l1", "l2")).toBe("X1.l1");
  });

  it("reads the same source after the dialog switches it from DC to SIN", () => {
    const model = sheet("buck_converter.gsim_sch");
    const dcId = "source-voltage-dc-1234abcd";
    const vin = model.blocks.find((block) => block.id === "vin") as Block;
    vin.id = dcId;
    for (const wire of model.wires) {
      if (wire.from.block === "vin") wire.from = { ...wire.from, block: dcId };
      if (wire.to.block === "vin") wire.to = { ...wire.to, block: dcId };
    }
    const before = branchChoicesOf(engine, model)?.find((choice) => choice.element.endsWith(dcId));
    expect(before).toBeDefined();
    model.blocks.push(phys2sig(before?.element ?? ""));
    const state = useGraphStore.getState();
    useGraphStore.setState({ document: { ...state.document, model } } as never);
    useLibraryStore.setState({ catalog: CATALOG, activeSimulator: "general-simulator" } as never);
    useUiStore.setState({ hierarchyPath: [] } as never);

    const { getByLabelText } = render(<ComponentParamsPanel blockId={dcId} onClose={() => {}} />);
    fireEvent.change(getByLabelText(/variant/i), { target: { value: "source.voltage.sin" } });

    const after = useGraphStore.getState().document.model;
    const source = after.blocks.find((block) => block.type === "source.voltage.sin") as Block;
    expect(source.id).not.toBe(dcId);
    const branch = after.blocks.find((block) => block.id === "meas")?.params.branch;
    // The compile says `branch` is the renamed source's element, and the picker still shows it
    // under the same designator (a variant change keeps the paradigm since #584).
    const { provenance } = compileSchematic(engine, after);
    const owner = (
      provenance as { elements: Array<{ element: string; blocks: string[] }> }
    ).elements.find((entry) => entry.element === branch);
    expect(owner?.blocks).toEqual([source.id]);
    const now = branchChoicesOf(engine, after)?.find((choice) => choice.element === branch);
    expect(now?.label).toBe(before?.label);
  });
});
