/**
 * #450: a variadic group can count the members of the bus type a param names.
 *
 * gsim-core#226 will declare `routing.bus_creator`'s inputs this way; these
 * tests declare the group on the catalogue's own block, as #431's did for the
 * state-space blocks before gsim-core#213.
 */
import { afterEach, describe, expect, it } from "vitest";

import { loadCatalogFromManifest } from "../../library/catalog";
import { loadCatalog } from "../../library/catalog-core";
import type { BlockMetadata } from "../../model/types";
import { useGraphStore } from "../../store";
import { registerBusTypesSource } from "./bus-types-source";
import { resolveBlockBbox, resolveBlockPorts, variadicCount } from "./resolve-ports";

const CATALOG = loadCatalogFromManifest();

function creator(countFrom = "bus_type"): BlockMetadata {
  const base = CATALOG["routing.bus_creator"];
  if (!base) throw new Error("no routing.bus_creator in the catalogue");
  const metadata = structuredClone(base);
  metadata.ports = {
    ...metadata.ports,
    variadic_inputs: {
      count_from: countFrom,
      count_of: "bus_members",
      template: { id: "in", label: "", kind: { domain: "signal" }, side: "left", offset: 0 },
    },
  } as BlockMetadata["ports"];
  return metadata;
}

const meas = { name: "meas", members: ["v_out", "i_l", "i_c"] };

afterEach(() => {
  // Back to the store, which is what the app registers.
  registerBusTypesSource(() => useGraphStore.getState().document.model.bus_types);
});

describe("count_of bus_members (#450)", () => {
  it("is accepted by the schema and the catalogue's type check", () => {
    const loaded = loadCatalog([creator()]);
    expect(loaded["routing.bus_creator"]?.ports.variadic_inputs?.count_of).toBe("bus_members");
  });

  it("must count a string param", () => {
    const metadata = creator();
    metadata.params = [
      ...metadata.params,
      { name: "n", label: "N", type: "integer", default: 2, description: "" } as never,
    ];
    if (metadata.ports.variadic_inputs) metadata.ports.variadic_inputs.count_from = "n";
    expect(() => loadCatalog([metadata])).toThrow(/count_of bus_members must count a string/);
  });

  it("draws in0..in{n-1} labelled with the members, in declared order", () => {
    registerBusTypesSource(() => [meas]);
    const { inputs } = resolveBlockPorts(creator(), { bus_type: "meas" });
    expect(inputs.map((port) => [port.id, port.label])).toEqual([
      ["in0", "v_out"],
      ["in1", "i_l"],
      ["in2", "i_c"],
    ]);
    expect(resolveBlockBbox(creator(), { bus_type: "meas" })[1]).toBeGreaterThanOrEqual(48);
  });

  it("draws none for an empty or undeclared name", () => {
    registerBusTypesSource(() => [meas]);
    expect(variadicCount("", "bus_members")).toBe(0);
    expect(variadicCount("gone", "bus_members")).toBe(0);
    expect(resolveBlockPorts(creator(), { bus_type: "gone" }).inputs).toEqual([]);
  });

  it("follows the document: reordering the type's members redraws the pins", () => {
    const state = useGraphStore.getState();
    useGraphStore.setState({
      document: { ...state.document, model: { ...state.document.model, bus_types: [meas] } },
    });
    const before = resolveBlockPorts(creator(), { bus_type: "meas" }).inputs.map((p) => p.label);
    const now = useGraphStore.getState();
    useGraphStore.setState({
      document: {
        ...now.document,
        model: { ...now.document.model, bus_types: [{ name: "meas", members: ["i_c", "v_out"] }] },
      },
    });
    const after = resolveBlockPorts(creator(), { bus_type: "meas" }).inputs.map((p) => p.label);
    expect(before).toEqual(["v_out", "i_l", "i_c"]);
    expect(after).toEqual(["i_c", "v_out"]);
  });
});
