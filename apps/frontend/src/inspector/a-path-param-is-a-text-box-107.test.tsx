import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
/**
 * #107: the catalogue can say a param is a filesystem path, and the editor offers to find it.
 *
 * Step 1 was the schema's `type` enum; step 2 was gsim-core emitting `path` for `source.file`;
 * this file covers both of those and step 3, the editor.
 *
 * Two things #107 insists on, and both are asserted here:
 *
 *   - **the text box never goes away.** "A path typed by hand must keep working: a capture on a
 *     server, or a path written before the file exists." A dialog refuses all of those.
 *   - **the button is absent where no dialog can open**, rather than present and inert. In the
 *     browser harness and in vitest there is no host to ask and no filesystem to ask about.
 *
 * Rendered through `renderParamEditor`, which is what the Property Inspector and the
 * double-click dialog both call (#486). An earlier version of this test rendered
 * `BlockInspector`, which has a switch of its own and is imported by nothing but its tests --
 * so it asserted the behaviour of a component the application never mounts. Filed as #628.
 */
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The generated validator, so the schema itself answers rather than this test's idea of it.
// @ts-expect-error -- generated JavaScript, no declarations emitted for it
import { validateBlockMetadataSchema } from "../generated/validators/block-metadata.js";

import type { Block } from "../model/types";
import { useGraphStore, useLibraryStore, useUiStore } from "../store";
import { renderParamEditor } from "./param-editors";

const { isVsCodeHost, requestFilePick } = vi.hoisted(() => ({
  isVsCodeHost: vi.fn(() => false),
  requestFilePick: vi.fn(async () => null as string | null),
}));
vi.mock("../ipc/vscode-host", () => ({ isVsCodeHost, requestFilePick }));

const BLOCK: Block = {
  id: "cap1",
  type: "source.file",
  position: [0, 0],
  rotation: 0,
  mirror: "none",
  params: { path: "captures/run-3.csv" },
} as never;

const METADATA = {
  name: "source.file",
  label: "File source",
  params: [{ name: "path", label: "Capture", type: "path" }],
} as never;

beforeEach(() => {
  isVsCodeHost.mockReturnValue(false);
  requestFilePick.mockResolvedValue(null);
  useGraphStore.setState(
    (state) =>
      ({
        ...state,
        document: {
          ...state.document,
          model: { ...state.document.model, blocks: [structuredClone(BLOCK)] },
        },
      }) as never,
  );
  useLibraryStore.setState({
    catalog: { "source.file": METADATA },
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

const field = () =>
  renderParamEditor(["cap1"], METADATA, "path", "captures/run-3.csv", {}) as ReactElement;
const pathNow = () =>
  (useGraphStore.getState().document.model.blocks[0] as { params: Record<string, unknown> }).params
    .path;

describe("a param the catalogue types as a path (#107)", () => {
  it("is admitted by the schema, and a made-up type is not", () => {
    // Step 1. Asserted against the generated validator rather than by reading the enum, and
    // paired with a type nobody added so it cannot pass by admitting everything.
    expect(validateBlockMetadataSchema(entry("path"))).toBe(true);
    expect(validateBlockMetadataSchema(entry("colour"))).toBe(false);
  });

  it("is what the engine declares for the capture a file source reads", async () => {
    // Step 2, read from the generated catalogue rather than asserted about gsim-core from here:
    // if the engine ever goes back to `string`, the editor would quietly return to a plain text
    // box and this is the test that notices.
    const catalogue = (await import("../library/engine-catalog.json")).default as {
      filePath: string;
      metadata: { params?: { name: string; type: string }[] };
    }[];
    const source = catalogue.find((item) => item.filePath.endsWith("#source.file"));
    expect(source, "the catalogue has a file source").toBeDefined();
    const param = source?.metadata.params?.find((candidate) => candidate.name === "path");
    expect(param?.type).toBe("path");
  });

  it("is a text box holding what the document says, not an empty or broken editor", () => {
    const { getByLabelText } = render(field());
    expect((getByLabelText("Capture") as HTMLInputElement).value).toBe("captures/run-3.csv");
  });

  it("says where a relative path is resolved from, which is not the sheet's folder", () => {
    const { getByText } = render(field());
    expect(getByText(/resolved from the directory the simulation runs in/i)).toBeTruthy();
  });

  it("offers no Browse button where there is no host to open a dialog", () => {
    isVsCodeHost.mockReturnValue(false);
    const { queryByRole } = render(field());
    expect(queryByRole("button", { name: /choose a file/i })).toBeNull();
  });

  it("offers one in the editor, named for the field it fills", () => {
    isVsCodeHost.mockReturnValue(true);
    const { getByRole } = render(field());
    // Named, not just "Browse": an inspector can show several paths at once (#498's lesson).
    expect(getByRole("button", { name: "Choose a file for Capture" })).toBeTruthy();
  });

  it("writes the path the user chose into the document", async () => {
    isVsCodeHost.mockReturnValue(true);
    requestFilePick.mockResolvedValue("/data/bench/run-7.csv");
    const { getByRole, getByLabelText } = render(field());

    fireEvent.click(getByRole("button", { name: "Choose a file for Capture" }));

    await waitFor(() => {
      expect(pathNow()).toBe("/data/bench/run-7.csv");
    });
    // And the box shows it, rather than keeping the old text until something else redraws.
    expect((getByLabelText("Capture") as HTMLInputElement).value).toBe("/data/bench/run-7.csv");
  });

  it("leaves the path alone when the dialog is cancelled", async () => {
    isVsCodeHost.mockReturnValue(true);
    requestFilePick.mockResolvedValue(null);
    const { getByRole, getByLabelText } = render(field());

    fireEvent.click(getByRole("button", { name: "Choose a file for Capture" }));

    await waitFor(() => {
      expect(requestFilePick).toHaveBeenCalledWith("Capture");
    });
    // A dialog somebody opened to look around must not clear what they typed before it.
    expect(pathNow()).toBe("captures/run-3.csv");
    expect((getByLabelText("Capture") as HTMLInputElement).value).toBe("captures/run-3.csv");
  });

  it("still takes a path typed by hand, which is the case the dialog cannot serve", () => {
    isVsCodeHost.mockReturnValue(true);
    const { getByLabelText } = render(field());
    const box = getByLabelText("Capture") as HTMLInputElement;

    // A file that does not exist yet: the run that writes it has not happened.
    fireEvent.change(box, { target: { value: "out/tomorrow.csv" } });
    fireEvent.blur(box);

    expect(pathNow()).toBe("out/tomorrow.csv");
  });
});
