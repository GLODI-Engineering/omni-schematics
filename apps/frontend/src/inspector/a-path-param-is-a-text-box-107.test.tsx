/**
 * #107's first step: the catalogue can say a param is a filesystem path.
 *
 * The step is only the schema's `type` enum — nothing emits `path` yet, and the picker is two
 * steps away. What has to be true before it lands is that the inspector does something sensible
 * with a type it has no arm for, because the engine's drift gate reads this schema from `main`
 * and a catalogue could carry a `path` param before the editor renders one specially.
 *
 * It does: `BlockInspector`'s `default:` arm is a `StringInput`, which is exactly what #107 says
 * must keep working — "a path typed by hand must keep working: a capture on a server, or a path
 * written before the file exists". The Browse… button is step 3 and is not here.
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// The generated validator, so the schema itself answers rather than this test's idea of it.
// @ts-expect-error -- generated JavaScript, no declarations emitted for it
import { validateBlockMetadataSchema } from "../generated/validators/block-metadata.js";

import type { Block } from "../model/types";
import { useGraphStore, useLibraryStore, useUiStore } from "../store";
import { BlockInspector } from "./BlockInspector";

const BLOCK: Block = {
  id: "cap1",
  type: "source.file",
  position: [0, 0],
  rotation: 0,
  mirror: "none",
  params: { path: "captures/run-3.csv" },
} as never;

beforeEach(() => {
  useGraphStore.setState(
    (state) =>
      ({
        ...state,
        document: {
          ...state.document,
          model: { ...state.document.model, blocks: [BLOCK] },
        },
      }) as never,
  );
  useLibraryStore.setState({
    catalog: {
      "source.file": {
        name: "source.file",
        label: "File source",
        params: [{ name: "path", label: "Capture", type: "path" }],
      },
    },
    activeSimulator: "general-simulator",
  } as never);
  useUiStore.setState({ selection: new Set(["cap1"]) } as never);
});

afterEach(cleanup);

/** One block's catalogue entry, with its `path` param, in both places a param type appears. */
const entry = (type: string) => ({
  name: "source.file",
  label: "File source",
  paradigm: "signal-flow",
  domain: "signal",
  params: [{ name: "path", label: "Capture", type }],
  fidelities: [
    {
      tier: "ideal",
      doc: "Replays a captured waveform.",
      // A fidelity's params key by `id`, not `name` -- a different shape for the same idea, and
      // the reason the enum is written twice in the schema and so twice in the generated union.
      params: [{ id: "path", type }],
    },
  ],
});

describe("a param the catalogue types as a path (#107)", () => {
  it("is admitted by the schema, and a made-up type is not", () => {
    // The whole of step 1. Asserted against the generated validator rather than by reading the
    // enum, and paired with a type nobody added so it cannot pass by admitting everything.
    expect(validateBlockMetadataSchema(entry("path"))).toBe(true);
    expect(validateBlockMetadataSchema(entry("colour"))).toBe(false);
  });

  it("is a text box holding what the document says, not an empty or broken editor", () => {
    const { getByLabelText } = render(
      <BlockInspector
        blockId="cap1"
        metadata={useLibraryStore.getState().catalog["source.file"] as never}
        params={BLOCK.params as never}
      />,
    );
    const field = getByLabelText("Capture") as HTMLInputElement;
    expect(field.value).toBe("captures/run-3.csv");
  });
});
