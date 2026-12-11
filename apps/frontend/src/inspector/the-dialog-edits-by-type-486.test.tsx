/**
 * The double-click parameter dialog edits each parameter with its type's editor (#486).
 *
 * It had one single-line text box for everything. A list parameter showed its catalogue
 * default instead of the sheet's names and saved what was typed as one string, which then
 * compiled to the wrong number of outputs; an enum took free text, so a typo reached the
 * compiler. These run the dialog over the shipped catalogue and the engine itself.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { cleanup, fireEvent, render } from "@testing-library/react";
import React from "react";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { compileSchematic, initEngine, resetEngineForTests } from "../engine/engine";
import type { Engine } from "../engine/engine";
import { loadCatalogFromManifest } from "../library/catalog";
import type { Block } from "../model/types";
import { resetReadoutForTests } from "../params/readout";
import { useGraphStore, useLibraryStore, useUiStore } from "../store";
import { ComponentParamsPanel } from "./ComponentParamsPanel";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const WASM = join(REPO, "packages", "gsim-wasm", "pkg", "gsim_wasm_bg.wasm");

const CATALOG = loadCatalogFromManifest();

function block(id: string, type: string, params: Block["params"]): Block {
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
    params: {
      ...Object.fromEntries(metadata.params.map((param) => [param.name, param.default])),
      ...params,
    },
    ic: {},
  } as Block;
}

function seed(blocks: Block[]) {
  const state = useGraphStore.getState();
  useGraphStore.setState({
    document: {
      ...state.document,
      model: { ...state.document.model, blocks, wires: [] },
    },
  } as never);
  useLibraryStore.setState({ catalog: CATALOG, activeSimulator: "general-simulator" } as never);
  useUiStore.setState({ hierarchyPath: [] } as never);
}

function field(container: HTMLElement, name: string): HTMLElement {
  const node = container.querySelector(`[data-param-name="${name}"]`);
  if (!node) throw new Error(`the dialog shows no ${name}`);
  return node as HTMLElement;
}

function stored(id: string, name: string): unknown {
  return useGraphStore.getState().document.model.blocks.find((b) => b.id === id)?.params[name];
}

let engine: Engine;

beforeAll(async () => {
  resetEngineForTests();
  resetReadoutForTests();
  engine = await initEngine(new Uint8Array(readFileSync(WASM)));
}, 30_000);

afterAll(() => {
  resetEngineForTests();
  resetReadoutForTests();
});

afterEach(cleanup);

describe("the parameter dialog", () => {
  it("shows a file source's output names from the sheet, and saves an edit as a list", () => {
    seed([block("cap", "source.file", { path: "scope.csv", output_names: ["gh", "gl"] })]);
    const { container } = render(
      React.createElement(ComponentParamsPanel, { blockId: "cap", onClose: () => {} }),
    );

    const input = field(container, "output_names").querySelector("input");
    if (!input) throw new Error("output_names has no input");
    // Both names, not the catalogue's default `y`.
    expect(input.value).toBe("gh, gl");

    fireEvent.change(input, { target: { value: "a, b" } });
    fireEvent.blur(input);
    expect(stored("cap", "output_names")).toEqual(["a", "b"]);

    // And the engine reads it as two outputs, not one per character group.
    const document = useGraphStore.getState().document;
    const { netlist } = compileSchematic(engine, JSON.parse(JSON.stringify(document)));
    const card = netlist.split("\n").find((line) => line.startsWith("cap "));
    expect(card, netlist).toBeDefined();
    // The engine names the first output after the block and the rest `<block>_<name>`.
    expect(card).toMatch(/ outputs=cap,cap_b(\s|$)/);
  });

  it("offers an enum as a dropdown limited to its choices", () => {
    seed([block("cap", "source.file", { path: "scope.csv", output_names: ["y"] })]);
    const { container } = render(
      React.createElement(ComponentParamsPanel, { blockId: "cap", onClose: () => {} }),
    );

    const select = field(container, "interp").querySelector("select");
    if (!select) throw new Error("interp is not a dropdown");
    expect([...select.options].map((option) => option.value)).toEqual(
      CATALOG["source.file"]?.params.find((param) => param.name === "interp")?.choices,
    );
    expect(select.value).toBe("linear");
    fireEvent.change(select, { target: { value: "hold" } });
    expect(stored("cap", "interp")).toBe("hold");
  });

  it("edits a matrix as a matrix and a bool as a choice of true or false (source.pwc)", () => {
    seed([
      block("stairs", "source.pwc", {
        points: [
          [0, 0],
          [0.001, 1],
        ],
        repeat: false,
      }),
    ]);
    const { container } = render(
      React.createElement(ComponentParamsPanel, { blockId: "stairs", onClose: () => {} }),
    );

    const points = field(container, "points").querySelector("input");
    if (!points) throw new Error("points has no input");
    expect(points.value).toBe("[[0, 0], [0.001, 1]]");
    fireEvent.change(points, { target: { value: "[[0, 0], [0.001, 1], [0.002, 0.5]]" } });
    fireEvent.blur(points);
    expect(stored("stairs", "points")).toEqual([
      [0, 0],
      [0.001, 1],
      [0.002, 0.5],
    ]);

    const repeat = field(container, "repeat").querySelector("select");
    if (!repeat) throw new Error("repeat is not a dropdown");
    expect([...repeat.options].map((option) => option.value)).toEqual(["true", "false"]);
    expect(repeat.value).toBe("false");
    fireEvent.change(repeat, { target: { value: "true" } });
    expect(stored("stairs", "repeat")).toBe(true);
  });

  it("keeps a number a number", () => {
    seed([block("cap", "source.file", { path: "scope.csv", output_names: ["y"] })]);
    const { container } = render(
      React.createElement(ComponentParamsPanel, { blockId: "cap", onClose: () => {} }),
    );
    const input = field(container, "scale").querySelector("input");
    if (!input) throw new Error("scale has no input");
    fireEvent.change(input, { target: { value: "10" } });
    fireEvent.blur(input);
    expect(stored("cap", "scale")).toBe(10);
  });
});
