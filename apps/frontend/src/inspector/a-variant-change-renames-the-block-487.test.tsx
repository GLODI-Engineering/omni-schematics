/**
 * #487: changing a block's variant gives it an id named after the new type, and the sheet keeps
 * pointing at it.
 *
 * A DC source switched to SIN kept `source-voltage-dc-<uuid>`, so the dialog titled a SIN source
 * with a DC id and anything reading the prefix saw a DC source.
 */
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { loadCatalogFromManifest } from "../library/catalog";
import type { Block, Model, Wire } from "../model/types";
import { useGraphStore, useLibraryStore, useUiStore } from "../store";
import { ComponentParamsPanel } from "./ComponentParamsPanel";
import { idForVariant, renameBlockId } from "./variant-id";

const CATALOG = loadCatalogFromManifest();
const DC_ID = "source-voltage-dc-1234abcd";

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
    label: "V1",
  } as Block;
}

function wire(id: string, from: string, to: string): Wire {
  return {
    id,
    from: { block: from, port: "p" },
    to: { block: to, port: "n" },
    waypoints: [],
  } as unknown as Wire;
}

afterEach(cleanup);

describe("idForVariant", () => {
  it("swaps the type part of a library-made id and keeps the unique part", () => {
    expect(idForVariant(DC_ID, "source.voltage.dc", "source.voltage.sin", new Set())).toBe(
      "source-voltage-sin-1234abcd",
    );
  });

  it("leaves an id someone chose as it is", () => {
    expect(idForVariant("vin", "source.voltage.dc", "source.voltage.sin", new Set())).toBe("vin");
  });

  it("does not take an id another block already has", () => {
    const taken = new Set(["source-voltage-sin-1234abcd"]);
    expect(idForVariant(DC_ID, "source.voltage.dc", "source.voltage.sin", taken)).toBe(
      "source-voltage-sin-1234abcd-2",
    );
  });
});

describe("renameBlockId", () => {
  it("moves the block, both wire ends, subsystem ports and clicked probes", () => {
    const model = {
      blocks: [block(DC_ID, "source.voltage.dc"), block("r1", "passive.resistor")],
      wires: [wire("w1", DC_ID, "r1"), wire("w2", "r1", DC_ID)],
      ports: [{ id: "p", direction: "in", kind: "electrical", boundary_block: DC_ID }],
      metadata: {
        probes: [{ id: "pr", kind: "I", label: "I(V1)", position: [0, 0], blockId: DC_ID }],
      },
    } as unknown as Model;
    renameBlockId(model, DC_ID, "new-id");
    expect(model.blocks.map((b) => b.id)).toEqual(["new-id", "r1"]);
    expect(model.wires.map((w) => [w.from.block, w.to.block])).toEqual([
      ["new-id", "r1"],
      ["r1", "new-id"],
    ]);
    expect(model.ports?.[0]?.boundary_block).toBe("new-id");
    expect((model.metadata?.probes as Array<{ blockId: string }>)[0]?.blockId).toBe("new-id");
  });
});

describe("the dialog's Variant menu", () => {
  it("renames a DC source switched to SIN, keeps its wires, and follows it", () => {
    const state = useGraphStore.getState();
    useGraphStore.setState({
      document: {
        ...state.document,
        model: {
          ...state.document.model,
          blocks: [block(DC_ID, "source.voltage.dc"), block("r1", "passive.resistor")],
          wires: [wire("w1", DC_ID, "r1")],
        },
      },
    } as never);
    useLibraryStore.setState({ catalog: CATALOG, activeSimulator: "general-simulator" } as never);
    useUiStore.setState({ hierarchyPath: [] } as never);
    useUiStore.getState().setSelection([DC_ID]);
    useUiStore.getState().openParamPanel(DC_ID);

    const { getByLabelText } = render(<ComponentParamsPanel blockId={DC_ID} onClose={() => {}} />);
    const select = getByLabelText(/variant/i) as HTMLSelectElement;
    fireEvent.change(select, { target: { value: "source.voltage.sin" } });

    const model = useGraphStore.getState().document.model;
    const renamed = model.blocks.find((b) => b.type === "source.voltage.sin");
    expect(renamed?.id).toBe("source-voltage-sin-1234abcd");
    expect(model.wires[0]?.from.block).toBe("source-voltage-sin-1234abcd");
    expect([...useUiStore.getState().selection]).toEqual(["source-voltage-sin-1234abcd"]);
    expect(useUiStore.getState().paramPanelBlockId).toBe("source-voltage-sin-1234abcd");
  });
});
