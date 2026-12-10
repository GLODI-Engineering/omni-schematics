/**
 * #367: loading a sheet routes the wires into a bus creator's member pins.
 *
 * `loadDocument` routes every wire before the store holds the document. The creator's
 * pins come from `model.bus_types`, which the port resolver read from the store, so at
 * routing time it saw the previous document's types: no pins, and the three wires into
 * the creator were routed to nowhere and drawn as broken, red and dashed.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { loadCatalogFromManifest } from "../library/catalog";
import type { ModelDocument } from "../model/types";
import { portCenterForWireEndpoint } from "./graph";
import { useGraphStore, useLibraryStore } from "./index";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const SHEET = join(REPO_ROOT, "tests", "fixtures", "gsim_sch", "bus_creator.gsim_sch");

describe("loading a sheet with a bus creator (#367)", () => {
  it("routes each member wire orthogonally onto its own pin", () => {
    useLibraryStore.getState().setCatalog(loadCatalogFromManifest());
    useGraphStore.getState().loadDocument(JSON.parse(readFileSync(SHEET, "utf8")) as ModelDocument);
    const { model } = useGraphStore.getState().document;
    for (const id of ["w1", "w2", "w3"]) {
      const wire = model.wires.find((w) => w.id === id);
      if (!wire) throw new Error(`no wire ${id}`);
      const from = portCenterForWireEndpoint(model, wire.from);
      const to = portCenterForWireEndpoint(model, wire.to);
      expect(to, `${id} lands on a pin`).not.toBeNull();
      const points = [from, ...wire.waypoints, to] as [number, number][];
      for (let i = 1; i < points.length; i++) {
        const [a, b] = [points[i - 1], points[i]] as [[number, number], [number, number]];
        expect(a[0] === b[0] || a[1] === b[1], `${id} segment ${i} is orthogonal`).toBe(true);
      }
    }
  });
});
