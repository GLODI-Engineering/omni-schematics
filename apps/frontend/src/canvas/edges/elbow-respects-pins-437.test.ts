/**
 * #437: an auto-routed wire leaves and enters along its pins.
 *
 * A wire with no waypoints between two pins that do not line up used to get one elbow at
 * (target x, source y), whichever way the pins faced. When the target pin faced away from the
 * source, the last leg ran back across the target's own symbol. In `subckt.gsim_sch`'s `rc_leaf`,
 * that meant straight down through the capacitor to reach the pin on its top.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { deserialize } from "../../file/deserializer";
import { loadCatalogFromManifest } from "../../library/catalog";
import { SYMBOL_SCALE, getMetadataPortCenters } from "../nodes/port-hit-test";
import { type StructuredSubcktDef, synthesizeSubcktMetadata } from "../subckt-metadata";
import { wirePolyline } from "../wire-tap";
import { type WirePoint, wireRenderPoints } from "./wire-path";

type Pt = WirePoint;

/** Every corner-to-corner direction, with the way out of the source and into the target added. */
function hasUTurn(route: Pt[], out: Pt, into: Pt): boolean {
  const dirs: Pt[] = [out];
  for (let i = 0; i < route.length - 1; i += 1) {
    const [a, b] = [route[i] as Pt, route[i + 1] as Pt];
    dirs.push([Math.sign(b[0] - a[0]), Math.sign(b[1] - a[1])]);
  }
  dirs.push(into);
  return dirs.some((d, i) => {
    const next = dirs[i + 1];
    return next !== undefined && d[0] === -next[0] && d[1] === -next[1];
  });
}

describe("wireRenderPoints with the pins' sides (#437)", () => {
  it("keeps the old elbow when the caller does not know the sides", () => {
    expect(
      wireRenderPoints([
        [0, 0],
        [100, 50],
      ]),
    ).toEqual([
      [0, 0],
      [100, 0],
      [100, 50],
    ]);
  });

  it("keeps the old elbow when it already leaves and enters along the pins", () => {
    // Out of a right-facing pin, down into a top-facing pin below and to the right.
    expect(
      wireRenderPoints(
        [
          [0, 0],
          [100, 50],
        ],
        { from: "right", to: "top" },
      ),
    ).toEqual([
      [0, 0],
      [100, 0],
      [100, 50],
    ]);
  });

  it("takes the other elbow when that is the one that follows the pins", () => {
    // Down out of a bottom-facing pin, then right into a left-facing pin.
    expect(
      wireRenderPoints(
        [
          [0, 0],
          [100, 50],
        ],
        { from: "bottom", to: "left" },
      ),
    ).toEqual([
      [0, 0],
      [0, 50],
      [100, 50],
    ]);
  });

  it("joins a right-facing pin to a left-facing one with a Z turning halfway, not an L", () => {
    expect(
      wireRenderPoints(
        [
          [0, 0],
          [100, 50],
        ],
        { from: "right", to: "left" },
      ),
    ).toEqual([
      [0, 0],
      [50, 0],
      [50, 50],
      [100, 50],
    ]);
  });

  it("goes around when the target pin faces away: out, over, and in along its lead", () => {
    // Right-facing source, left-facing target *behind* it: no Z can work.
    const route = wireRenderPoints(
      [
        [100, 0],
        [0, 50],
      ],
      { from: "right", to: "left" },
    );
    expect(hasUTurn(route, [1, 0], [1, 0])).toBe(false);
    expect(route[1]).toEqual([120, 0]);
    expect(route[route.length - 2]).toEqual([-20, 50]);
  });

  it("reaches a top-facing pin above the source from above, not up through its block", () => {
    const route = wireRenderPoints(
      [
        [0, 100],
        [100, 0],
      ],
      { from: "right", to: "top" },
    );
    // The last leg comes down onto the pin, so nothing below the pin is drawn at its x.
    const last = route[route.length - 2] as Pt;
    expect(last[0]).toBe(100);
    expect(last[1]).toBeLessThan(0);
    expect(hasUTurn(route, [1, 0], [0, 1])).toBe(false);
  });
});

describe("hit-testing follows the same route (#437)", () => {
  it("wirePolyline is the drawn route, so a click lands on the wire where it is drawn", () => {
    const ends = {
      a: { x: 0, y: 100, side: "right" as const },
      b: { x: 100, y: 0, side: "top" as const },
    };
    const wire = {
      id: "w",
      from: { block: "a", port: "p" },
      to: { block: "b", port: "p" },
      waypoints: [],
      pinned: false,
      net: null,
      kind: "physical-electrical",
    } as never;
    const resolve = (endpoint: { block: string }) => ends[endpoint.block as "a" | "b"];
    expect(wirePolyline(wire, resolve)).toEqual(
      wireRenderPoints(
        [
          [0, 100],
          [100, 0],
        ],
        { from: "right", to: "top" },
      ),
    );
  });
});

describe("rc_leaf's one wire, in the opened body and in the preview (#437)", () => {
  const HERE = dirname(fileURLToPath(import.meta.url));
  const FIXTURE = resolve(HERE, "../../../../../tests/fixtures/gsim_sch/subckt.gsim_sch");
  const document = deserialize(readFileSync(FIXTURE, "utf8"));
  const catalog = loadCatalogFromManifest();
  const def = (document.model.subckt_defs ?? []).find((d) => d.id === "rc_leaf") as
    | StructuredSubcktDef
    | undefined;

  it("does not cross the capacitor it ends on", () => {
    const wire = def?.wires?.[0];
    const blocks = def?.blocks ?? [];
    if (!wire) throw new Error("rc_leaf has no wire");
    const pin = (blockId: string, portId: string) => {
      const block = blocks.find((b) => b.id === blockId);
      const metadata = block ? catalog[block.type] : undefined;
      const port =
        block && metadata && getMetadataPortCenters(block, metadata).find((p) => p.id === portId);
      if (!port) throw new Error(`no ${blockId}.${portId}`);
      return port;
    };
    const from = pin(wire.from.block, wire.from.port);
    const to = pin(wire.to.block, wire.to.port);
    const route = wireRenderPoints(
      [
        [from.stubTip.x, from.stubTip.y],
        [to.stubTip.x, to.stubTip.y],
      ],
      { from: from.rotatedSide, to: to.rotatedSide },
    );

    // The capacitor's drawn box, as the canvas sizes it.
    const cap = blocks.find((b) => b.id === wire.to.block);
    const bbox = cap ? catalog[cap.type]?.symbol.bbox : undefined;
    if (!cap || !bbox) throw new Error("no capacitor box");
    const turned = cap.rotation === 90 || cap.rotation === 270;
    const w = (turned ? bbox[1] : bbox[0]) * SYMBOL_SCALE;
    const h = (turned ? bbox[0] : bbox[1]) * SYMBOL_SCALE;
    const [x0, y0] = cap.position;
    const inside = ([x, y]: Pt) => x > x0 && x < x0 + w && y > y0 && y < y0 + h;
    // Sample every segment; no sample may fall strictly inside the box.
    for (let i = 0; i < route.length - 1; i += 1) {
      const [a, b] = [route[i] as Pt, route[i + 1] as Pt];
      for (let k = 0; k <= 20; k += 1) {
        const p: Pt = [a[0] + ((b[0] - a[0]) * k) / 20, a[1] + ((b[1] - a[1]) * k) / 20];
        expect(inside(p), `segment ${i} enters the capacitor at ${p}`).toBe(false);
      }
    }

    // And the preview draws the same number of corners.
    const preview = (
      synthesizeSubcktMetadata(def as StructuredSubcktDef, catalog).symbol.primitives ?? []
    ).filter((p) => p.type === "polyline" && "color" in p && p.color !== undefined);
    expect((preview[0] as { pts: Pt[] }).pts).toHaveLength(route.length);
  });
});
