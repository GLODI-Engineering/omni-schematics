/**
 * #584: a part is stored with the paradigm its catalogue entry gives it.
 *
 * Placement and the dialog's variant change both guessed the paradigm from the type name's
 * prefix and called every `passive.*` and `source.*` type signal-flow. A DC source switched to
 * SIN was saved as `signal-flow` and lost its designator, because `deriveDisplayLabels`
 * designates only `physical-network` blocks.
 */
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { ComponentParamsPanel } from "../inspector/ComponentParamsPanel";
import type { Block } from "../model/types";
import { useGraphStore, useLibraryStore, useUiStore } from "../store";
import { loadCatalogFromManifest } from "./catalog";
import { createBlockFromMetadata, paradigmOf } from "./insert";
import { deriveDisplayLabels } from "./refdes";

const CATALOG = loadCatalogFromManifest();

afterEach(cleanup);

describe("the paradigm a block is stored with (#584)", () => {
  it("is the catalogue's for every type it lists", () => {
    for (const [type, metadata] of Object.entries(CATALOG)) {
      expect([type, paradigmOf(metadata)]).toEqual([type, metadata.paradigm]);
    }
  });

  it("is physical-network for a resistor placed from the palette", () => {
    const metadata = CATALOG["passive.resistor"];
    if (!metadata) throw new Error("no resistor");
    expect(createBlockFromMetadata(metadata, [0, 0]).paradigm).toBe("physical-network");
  });

  it("stays physical-network, with the same designator, when DC is switched to SIN", () => {
    const dc = CATALOG["source.voltage.dc"];
    if (!dc) throw new Error("no DC source");
    const source = {
      ...createBlockFromMetadata(dc, [0, 0]),
      id: "source-voltage-dc-1234abcd",
      label: undefined,
    } as unknown as Block;
    const state = useGraphStore.getState();
    useGraphStore.setState({
      document: {
        ...state.document,
        model: { ...state.document.model, blocks: [source], wires: [] },
      },
    } as never);
    useLibraryStore.setState({ catalog: CATALOG, activeSimulator: "general-simulator" } as never);
    useUiStore.setState({ hierarchyPath: [] } as never);
    const before = deriveDisplayLabels([source]).get(source.id);
    expect(before).toBe("V1");

    const { getByLabelText } = render(
      <ComponentParamsPanel blockId={source.id} onClose={() => {}} />,
    );
    fireEvent.change(getByLabelText(/variant/i), { target: { value: "source.voltage.sin" } });

    const blocks = useGraphStore.getState().document.model.blocks;
    const sin = blocks.find((block) => block.type === "source.voltage.sin") as Block;
    expect(sin.paradigm).toBe("physical-network");
    expect(deriveDisplayLabels(blocks).get(sin.id)).toBe(before);
  });
});
