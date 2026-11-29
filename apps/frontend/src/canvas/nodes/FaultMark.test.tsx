/**
 * A block the last run found fault with is marked on the canvas (#256).
 *
 * The Problems panel answers "where is the error"; this answers "which block", which is the
 * question a user asks first. What is asserted here is the contract the issue sets: the mark
 * says *which*, reveals the real panel rather than showing a second copy of it, and does not
 * move the block's ports.
 */
import { render } from "@testing-library/react";
import { ReactFlowProvider } from "reactflow";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { loadCatalogFromManifest } from "../../library/catalog";
import type { Block } from "../../model/types";
import { useFaultStore } from "../../store/faults";
import BlockNode from "./BlockNode";

// The real catalog: a block with no metadata renders as the "broken" box instead of a symbol,
// which would make this test assert nothing about a working block.
const CATALOG = loadCatalogFromManifest();
const METADATA = CATALOG["passive.resistor"];

const posted: unknown[] = [];
vi.mock("../../ipc/vscode-host", () => ({
  isVsCodeHost: () => true,
  postToHost: (message: unknown) => {
    posted.push(message);
  },
}));

const BLOCK: Block = {
  id: "CTRL",
  type: "passive.resistor",
  paradigm: "physical-network",
  domain: "physical-electrical",
  fidelity: "ideal",
  position: [100, 100],
  rotation: 0,
  mirror: "none",
  params: { R: 1000 },
  ic: {},
};

function renderNode(block: Block = BLOCK) {
  const metadata = METADATA;
  return render(
    <ReactFlowProvider>
      <BlockNode
        id={block.id}
        type="block"
        data={{ block, metadata }}
        selected={false}
        zIndex={0}
        isConnectable={false}
        xPos={block.position[0]}
        yPos={block.position[1]}
        dragging={false}
      />
    </ReactFlowProvider>,
  );
}

describe("a block's fault mark", () => {
  beforeEach(() => {
    posted.length = 0;
    useFaultStore.getState().clearFaults();
  });
  afterEach(() => {
    useFaultStore.getState().clearFaults();
  });

  it("is absent on a block the run said nothing about", () => {
    const { container } = renderNode();
    expect(container.querySelector(".canvas-node__fault")).toBeNull();
    expect(container.querySelector(".canvas-node--faulted")).toBeNull();
  });

  it("appears on the block the run named, and not on another", () => {
    useFaultStore.getState().setFaults([{ id: "CTRL", severity: "error" }]);
    const { container } = renderNode();
    expect(container.querySelector(".canvas-node--faulted")).not.toBeNull();
    expect(container.querySelector(".canvas-node__fault")).not.toBeNull();

    const other = renderNode({ ...BLOCK, id: "GAIN" });
    expect(other.container.querySelector(".canvas-node--faulted")).toBeNull();
  });

  it("distinguishes a warning from an error", () => {
    useFaultStore.getState().setFaults([{ id: "CTRL", severity: "warning" }]);
    const { container } = renderNode();
    expect(container.querySelector(".canvas-node--warned")).not.toBeNull();
    expect(container.querySelector(".canvas-node--faulted")).toBeNull();
    expect(container.querySelector(".canvas-node")?.getAttribute("data-fault")).toBe("warning");
  });

  it("reveals the Problems panel when clicked, and shows no message of its own", () => {
    // Invariant 0: the canvas must not grow a second copy of the Problems panel. The mark
    // carries no message -- only a title, and the panel has the words.
    useFaultStore.getState().setFaults([{ id: "CTRL", severity: "error" }]);
    const { container } = renderNode();
    const mark = container.querySelector(".canvas-node__fault") as HTMLButtonElement;
    expect(mark.textContent?.trim()).toBe("×");
    mark.click();
    expect(posted).toEqual([{ type: "gsim/showProblems" }]);
  });

  it("does not move the block's ports, so the wires do not appear to shift", () => {
    // The whole reason the mark is an `outline` and an absolutely-positioned badge.
    const clean = renderNode();
    const before = [...clean.container.querySelectorAll(".react-flow__handle")].map(
      (handle) => (handle as HTMLElement).style.cssText,
    );
    useFaultStore.getState().setFaults([{ id: "CTRL", severity: "error" }]);
    const marked = renderNode();
    const after = [...marked.container.querySelectorAll(".react-flow__handle")].map(
      (handle) => (handle as HTMLElement).style.cssText,
    );
    expect(after).toEqual(before);
    expect(after.length).toBeGreaterThan(0);
  });

  it("is gone once the fault is", () => {
    useFaultStore.getState().setFaults([{ id: "CTRL", severity: "error" }]);
    const { container, rerender } = renderNode();
    expect(container.querySelector(".canvas-node__fault")).not.toBeNull();
    useFaultStore.getState().setFaults([]);
    rerender(
      <ReactFlowProvider>
        <BlockNode
          id={BLOCK.id}
          type="block"
          data={{ block: BLOCK, metadata: METADATA }}
          selected={false}
          zIndex={0}
          isConnectable={false}
          xPos={BLOCK.position[0]}
          yPos={BLOCK.position[1]}
          dragging={false}
        />
      </ReactFlowProvider>,
    );
    expect(container.querySelector(".canvas-node__fault")).toBeNull();
  });
});
