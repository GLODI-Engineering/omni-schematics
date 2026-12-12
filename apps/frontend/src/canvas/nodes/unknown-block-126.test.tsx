/**
 * #126: a block whose type the library does not have stays unsupported (no
 * alias), and its placeholder carries the engine's own `unknown-type` hint.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { render, waitFor } from "@testing-library/react";
import { ReactFlowProvider } from "reactflow";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { initEngine, resetEngineForTests } from "../../engine/engine";
import { clearUnknownTypeHints } from "../../engine/unknown-type-hint";
import { loadCatalogFromManifest } from "../../library/catalog";
import type { Block } from "../../model/types";
import { resetReadoutForTests } from "../../params/readout";
import BlockNode from "./BlockNode";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..", "..");
const WASM = join(REPO, "packages", "gsim-wasm", "pkg", "gsim_wasm_bg.wasm");

function block(type: string): Block {
  return {
    id: "old",
    type,
    paradigm: "signal-flow",
    domain: "signal",
    fidelity: "ideal",
    position: [0, 0],
    rotation: 0,
    mirror: "none",
    params: {},
    ic: {},
  } as Block;
}

function renderUnknown(type: string) {
  const b = block(type);
  return render(
    <ReactFlowProvider>
      <BlockNode
        id={b.id}
        type="block"
        data={{ block: b, metadata: null } as never}
        selected={false}
        zIndex={0}
        isConnectable={false}
        xPos={0}
        yPos={0}
        dragging={false}
      />
    </ReactFlowProvider>,
  );
}

describe("an unknown block type (#126)", () => {
  beforeAll(async () => {
    resetEngineForTests();
    resetReadoutForTests();
    clearUnknownTypeHints();
    await initEngine(new Uint8Array(readFileSync(WASM)));
  }, 30_000);
  afterAll(() => {
    resetEngineForTests();
    resetReadoutForTests();
    clearUnknownTypeHints();
  });

  it("is a placeholder that shows the engine's suggestion", async () => {
    const { container } = renderUnknown("source.voltage.quantum");
    const node = container.querySelector(".canvas-node--broken");
    expect(node?.textContent).toContain('unknown block "source.voltage.quantum"');
    // The engine's own nearest types, whichever they are: naming one here broke
    // when gsim-core#245 added `source.voltage.signal`, which is nearer than `.sin`.
    await waitFor(() =>
      expect(container.querySelector(".canvas-node__hint")?.textContent).toMatch(
        /closest compilable types(?: are)?: 'source\.voltage\./,
      ),
    );
  });

  it("is not resolved by an alias: the old spellings stay unknown", () => {
    const catalog = loadCatalogFromManifest();
    for (const old of [
      "signal.constant",
      "converter.physical_signal_to_signal",
      "converter.signal_to_physical_signal",
    ]) {
      expect(catalog[old], old).toBeUndefined();
    }
  });
});

describe("comprehensive.gsim_sch (#126)", () => {
  it("names only types the catalogue has, and says what it covers", () => {
    const catalog = loadCatalogFromManifest();
    const doc = JSON.parse(
      readFileSync(join(REPO, "tests", "fixtures", "gsim_sch", "comprehensive.gsim_sch"), "utf8"),
    );
    const types: string[] = [];
    const walk = (blocks: Block[]) => {
      for (const b of blocks) {
        types.push(b.type);
        if (b.subsystem?.blocks) walk(b.subsystem.blocks);
      }
    };
    walk(doc.model.blocks);
    expect(types.filter((type) => !catalog[type])).toEqual([]);
    expect(doc.model.metadata.description).toContain("What this fixture covers");
  });
});
