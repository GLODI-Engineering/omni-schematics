/**
 * #93: a rating is written in the editor.
 *
 * gsim-core#37 lets a block carry a `ratings` map the compiler writes onto its element card, and
 * the engine's manifest declares which fields each type takes. Nothing in the editor wrote that
 * map. The component dialog and the Property Inspector now have a Ratings section rendered from
 * the manifest, writing to `ratings`, never to `params`.
 */
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { loadCatalogFromManifest } from "../library/catalog";
import capabilities from "../library/engine-capabilities.json";
import type { Block } from "../model/types";
import { useGraphStore, useLibraryStore, useUiStore } from "../store";
import { ComponentParamsPanel } from "./ComponentParamsPanel";
import { orphanModifiers, ratingValueFrom, ratingsSpecFor } from "./ratings";

const CATALOG = loadCatalogFromManifest();
const MANIFEST = capabilities as unknown as {
  ratings: { on_violation: string[]; severity: string[] };
  types: Array<{ type: string; ratings?: string[] }>;
};

function block(id: string, type: string): Block {
  const metadata = CATALOG[type];
  if (!metadata) throw new Error(`${type} is not in the catalogue`);
  return {
    id,
    type,
    paradigm: metadata.paradigm,
    domain: metadata.domain,
    fidelity: "ideal",
    position: [0, 0],
    rotation: 0,
    mirror: "none",
    params: Object.fromEntries(metadata.params.map((param) => [param.name, param.default])),
    ic: {},
  } as Block;
}

const inductor = () => useGraphStore.getState().document.model.blocks[0] as Block;

beforeEach(() => {
  const state = useGraphStore.getState();
  useGraphStore.setState({
    document: {
      ...state.document,
      model: { ...state.document.model, blocks: [block("l1", "passive.inductor")], wires: [] },
    },
    undoStack: [],
    redoStack: [],
  } as never);
  useLibraryStore.setState({ catalog: CATALOG, activeSimulator: "general-simulator" } as never);
  useUiStore.setState({ hierarchyPath: [] } as never);
});

afterEach(cleanup);

describe("what the Ratings section offers (#93)", () => {
  it("is the manifest's list for the type, and nothing for a type it gives none", () => {
    const declared = MANIFEST.types.find((entry) => entry.type === "passive.inductor")?.ratings;
    expect(ratingsSpecFor("passive.inductor")?.fields).toEqual(declared);
    expect(ratingsSpecFor("passive.inductor")?.onViolation).toEqual(MANIFEST.ratings.on_violation);
    expect(ratingsSpecFor("passive.inductor")?.severity).toEqual(MANIFEST.ratings.severity);
    expect(ratingsSpecFor("control.gain")).toBeNull();
  });

  it("takes the netlist's number grammar and stores it as typed", () => {
    expect(ratingValueFrom("60m")).toBe("60m");
    expect(ratingValueFrom("6e1")).toBe(60);
    expect(ratingValueFrom(".5")).toBe(0.5);
    expect(ratingValueFrom("  ")).toBeUndefined();
    expect(ratingValueFrom("1k*2")).toBeNull();
    expect(ratingValueFrom("Imax")).toBeNull();
  });

  it("names a modifier with no limit beside it", () => {
    const spec = ratingsSpecFor("passive.inductor");
    if (!spec) throw new Error("no spec");
    expect(orphanModifiers({ on_violation: "stop" }, spec)).toEqual(["on_violation"]);
    expect(orphanModifiers({ i_max: 2, on_violation: "stop" }, spec)).toEqual([]);
    expect(orphanModifiers(undefined, spec)).toEqual([]);
  });
});

describe("the component dialog writes a rating (#93)", () => {
  it("writes a limit to ratings as typed, leaves params alone, and unlocks the modifiers", () => {
    const paramsBefore = structuredClone(inductor().params);
    const { getByRole } = render(<ComponentParamsPanel blockId="l1" onClose={() => {}} />);
    const section = within(getByRole("region", { name: "Ratings" }));
    const onViolation = section
      .getByText("on_violation")
      .closest("label")
      ?.querySelector("select") as HTMLSelectElement;
    expect(onViolation.disabled).toBe(true);

    const iMax = section
      .getByText("i_max")
      .closest("label")
      ?.querySelector("input") as HTMLInputElement;
    fireEvent.change(iMax, { target: { value: "60m" } });
    fireEvent.blur(iMax);
    expect(inductor().ratings).toEqual({ i_max: "60m" });
    expect(inductor().params).toEqual(paramsBefore);

    expect(onViolation.disabled).toBe(false);
    fireEvent.change(onViolation, { target: { value: "stop" } });
    expect(inductor().ratings).toEqual({ i_max: "60m", on_violation: "stop" });
  });

  it("refuses text that is not one number, and keeps the stored value", () => {
    const { getByRole } = render(<ComponentParamsPanel blockId="l1" onClose={() => {}} />);
    const section = within(getByRole("region", { name: "Ratings" }));
    const iMax = section
      .getByText("i_max")
      .closest("label")
      ?.querySelector("input") as HTMLInputElement;
    fireEvent.change(iMax, { target: { value: "2*Imax" } });
    fireEvent.blur(iMax);
    expect(inductor().ratings).toBeUndefined();
    expect(section.getByRole("alert").textContent).toContain("one number");
  });

  it("removes the map when its last entry is cleared, and undo brings it back", () => {
    const graph = useGraphStore.getState();
    graph.transact("set", () => graph.setRating("l1", "v_max", 400));
    graph.transact("clear", () => graph.setRating("l1", "v_max", undefined));
    expect("ratings" in inductor()).toBe(false);
    useGraphStore.getState().undo();
    expect(inductor().ratings).toEqual({ v_max: 400 });
  });

  it("says so when a document holds a modifier with no limit", () => {
    const graph = useGraphStore.getState();
    graph.transact("set", () => graph.setRating("l1", "on_violation", "stop"));
    const { getByRole } = render(<ComponentParamsPanel blockId="l1" onClose={() => {}} />);
    const section = within(getByRole("region", { name: "Ratings" }));
    expect(section.getByRole("alert").textContent).toContain("will not compile");
  });
});

describe("what the dialog writes reaches the card (#93)", () => {
  it("compiles a limit typed as 60m onto the element line, and the engine refuses an orphan", async () => {
    const { readFileSync } = await import("node:fs");
    const { dirname, join } = await import("node:path");
    const { fileURLToPath } = await import("node:url");
    const { compileSchematic, initEngine, resetEngineForTests } = await import("../engine/engine");
    const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
    resetEngineForTests();
    const engine = await initEngine(
      new Uint8Array(readFileSync(join(root, "packages", "gsim-wasm", "pkg", "gsim_wasm_bg.wasm"))),
    );
    const doc = JSON.parse(readFileSync(join(root, "examples", "buck_converter.gsim_sch"), "utf8"));
    const l1 = doc.model.blocks.find((candidate: Block) => candidate.id === "l1");
    l1.ratings = { i_max: ratingValueFrom("60m"), on_violation: "stop" };
    const { netlist } = compileSchematic(engine, doc);
    expect(netlist).toMatch(/^l1 sw out 0\.0001 i_max=60m on_violation=stop$/m);

    l1.ratings = { on_violation: "stop" };
    expect(() => compileSchematic(engine, doc)).toThrow(/write a limit/);
    resetEngineForTests();
  }, 30_000);
});
