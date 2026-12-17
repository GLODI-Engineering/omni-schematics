/**
 * #586: a sheet saved before #584 has its parts' paradigm repaired when it is opened.
 *
 * Placement and the variant change used to store `signal-flow` on every passive part and
 * source. `deserialize` now gives each block the paradigm its catalogue entry states, at every
 * depth, without touching the file: the sheet is not marked modified until the user edits it.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { beforeEach, describe, expect, it, vi } from "vitest";

const postToHost = vi.fn();
vi.mock("../ipc/vscode-host", () => ({
  postToHost: (message: unknown) => postToHost(message),
  getWebviewInit: () => undefined,
  onHostMessage: () => () => {},
}));

import { deriveDisplayLabels } from "../library/refdes";
import type { Block } from "../model/types";
import { useGraphStore } from "../store";
import { lastSynced, loadDocumentText, resetDocumentLoadState } from "../vscode/document-load";
import { deserialize } from "./deserializer";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");

/** The buck example as a pre-#584 editor saved it: every part marked signal-flow. */
function savedBefore584(): string {
  const doc = JSON.parse(readFileSync(join(ROOT, "examples", "buck_converter.gsim_sch"), "utf8"));
  for (const block of doc.model.blocks as Block[]) {
    if (block.paradigm === "physical-network") {
      block.paradigm = "signal-flow";
      block.label = undefined;
    }
  }
  // One copy inside a subsystem, so the repair is shown to reach a group's body.
  const inner = structuredClone(doc.model.blocks.find((b: Block) => b.id === "l1"));
  inner.id = "inner_l";
  doc.model.blocks.push({
    id: "grp",
    type: "hierarchy.subsystem.virtual",
    paradigm: "hierarchy",
    domain: "mixed",
    fidelity: "n_a",
    position: [900, 900],
    rotation: 0,
    mirror: "none",
    params: {},
    ic: {},
    subsystem: { ...structuredClone(doc.model), blocks: [inner], wires: [] },
  });
  return `${JSON.stringify(doc, null, 2)}\n`;
}

beforeEach(() => {
  postToHost.mockClear();
  resetDocumentLoadState();
});

describe("a stored paradigm the catalogue disagrees with (#586)", () => {
  it("is repaired on load, at every depth, so the parts get their designators back", () => {
    const text = savedBefore584();
    const doc = deserialize(text);
    const l1 = doc.model.blocks.find((block) => block.id === "l1");
    expect(l1?.paradigm).toBe("physical-network");
    const inner = doc.model.blocks.find((block) => block.id === "grp")?.subsystem?.blocks[0];
    expect(inner?.paradigm).toBe("physical-network");
    expect(deriveDisplayLabels(doc.model.blocks).get("l1")).toBe("L1");
  });

  it("leaves a type the catalogue does not list as it is", () => {
    const doc = JSON.parse(savedBefore584());
    doc.model.blocks.push({
      ...doc.model.blocks[0],
      id: "mystery",
      type: "vendor.thing",
      paradigm: "signal-flow",
    });
    const loaded = deserialize(JSON.stringify(doc));
    expect(loaded.model.blocks.find((block) => block.id === "mystery")?.paradigm).toBe(
      "signal-flow",
    );
  });

  it("does not mark the sheet modified: the host's text stays the last synced text", () => {
    const text = savedBefore584();
    loadDocumentText(text);
    expect(lastSynced()).toBe(text);
    expect(
      useGraphStore.getState().document.model.blocks.find((b) => b.id === "l1")?.paradigm,
    ).toBe("physical-network");
    expect(
      postToHost.mock.calls.some(
        ([message]) => (message as { type?: string })?.type === "gsim/documentChanged",
      ),
    ).toBe(false);
  });
});
