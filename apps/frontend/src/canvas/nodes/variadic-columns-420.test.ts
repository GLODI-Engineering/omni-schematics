/**
 * #420: a variadic group can count a matrix's columns.
 *
 * gsim-core's `control.state_space` and `control.discrete_state_space` take one input per
 * column of `b`. Counting `b`'s entries gives its rows, so the schema grew `count_of: columns`.
 * These tests declare the group the way gsim-core#213 will, on the catalogue's own block.
 */
import { describe, expect, it } from "vitest";

import { loadCatalogFromManifest } from "../../library/catalog";
import { loadCatalog } from "../../library/catalog-core";
import type { BlockMetadata } from "../../model/types";
import { resolveBlockBbox, resolveBlockPorts, variadicCount } from "./resolve-ports";

const CATALOG = loadCatalogFromManifest();

/** The discrete state-space block, with its inputs declared as one per column of `b`. */
function stateSpace(countFrom = "b"): BlockMetadata {
  const base = CATALOG["control.discrete_state_space"];
  if (!base) throw new Error("no control.discrete_state_space in the catalogue");
  const metadata = structuredClone(base);
  metadata.ports = {
    ...metadata.ports,
    inputs: [],
    variadic_inputs: {
      count_from: countFrom,
      count_of: "columns",
      template: {
        id: "in",
        label: "",
        kind: { domain: "signal", dims: "scalar" },
        side: "left",
        offset: 0,
      },
    },
  } as BlockMetadata["ports"];
  return metadata;
}

describe("variadicCount with count_of columns (#420)", () => {
  it("counts a matrix's columns, not its rows", () => {
    expect(variadicCount([[1, 2, 3]], "columns")).toBe(3);
    expect(
      variadicCount(
        [
          [1, 2],
          [3, 4],
          [5, 6],
        ],
        "columns",
      ),
    ).toBe(2);
    // The default still counts entries, which for this matrix is its rows.
    expect(
      variadicCount([
        [1, 2],
        [3, 4],
        [5, 6],
      ]),
    ).toBe(3);
  });

  it("reads a flat array as one column, general-mna's single-input shorthand", () => {
    expect(variadicCount([0.1, 0.2] as never, "columns")).toBe(1);
  });

  it("reads a matrix still being typed as its literal", () => {
    expect(variadicCount("[[1, 2, 3], [4, 5, 6]]", "columns")).toBe(3);
    expect(variadicCount("[[1, 2", "columns")).toBe(0);
  });

  it("is 0 for an absent or empty matrix", () => {
    expect(variadicCount(undefined, "columns")).toBe(0);
    expect(variadicCount([], "columns")).toBe(0);
  });
});

describe("a 3-column b draws three input pins (#420)", () => {
  it("is accepted by the schema and the catalogue's type check", () => {
    const loaded = loadCatalog([stateSpace()]);
    expect(loaded["control.discrete_state_space"]?.ports.variadic_inputs?.count_of).toBe("columns");
  });

  it("refuses columns of a param that is not a matrix", () => {
    // `ts`, the sample time, is a number.
    expect(() => loadCatalog([stateSpace("ts")])).toThrow(/count_of columns must count a matrix/);
  });

  it("draws one input per column of b, and grows the block to fit them", () => {
    const metadata = stateSpace();
    const b = [
      [1, 2, 3],
      [4, 5, 6],
    ];
    const { inputs } = resolveBlockPorts(metadata, { b });
    expect(inputs.map((port) => port.id)).toEqual(["in0", "in1", "in2"]);
    const one = resolveBlockPorts(metadata, { b: [[0.1]] });
    expect(one.inputs.map((port) => port.id)).toEqual(["in0"]);
    expect(resolveBlockBbox(metadata, { b })[1]).toBeGreaterThanOrEqual(
      resolveBlockBbox(metadata, { b: [[0.1]] })[1],
    );
  });
});
