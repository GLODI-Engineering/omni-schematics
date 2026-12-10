/**
 * A subcircuit instance's body preview routes a wire the way the opened body does (#435).
 *
 * `tests/fixtures/gsim_sch/subckt.gsim_sch`'s `rc_leaf` body has one wire, from `Rin.n` to the
 * rotated `Cout.p`, with no waypoints. The two pins are not aligned. Opened, `WireEdge` draws it
 * with one elbow. The preview on the top sheet used to join the two pins with a straight
 * diagonal, because it drew port -> waypoints -> port as stored and never took the elbow.
 *
 * The test builds the opened body's route from the same port geometry the canvas places its
 * handles on (`getMetadataPortCenters`'s stub tips) and checks that the preview polyline is that
 * route, only scaled and shifted into the instance body.
 */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { deserialize } from "../file/deserializer";
import { loadCatalogFromManifest } from "../library/catalog";
import { buildWirePoints, wireRenderPoints } from "./edges/wire-path";
import { getMetadataPortCenters } from "./nodes/port-hit-test";
import { type StructuredSubcktDef, synthesizeSubcktMetadata } from "./subckt-metadata";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE = resolve(HERE, "../../../../tests/fixtures/gsim_sch/subckt.gsim_sch");

type Pt = [number, number];

function isOrthogonal(points: Pt[]): boolean {
  return points.every((p, i) => {
    const next = points[i + 1];
    return !next || p[0] === next[0] || p[1] === next[1];
  });
}

describe("the subcircuit body preview routes wires like the opened body (#435)", () => {
  const document = deserialize(readFileSync(FIXTURE, "utf8"));
  const catalog = loadCatalogFromManifest();
  const def = (document.model.subckt_defs ?? []).find((candidate) => candidate.id === "rc_leaf") as
    | StructuredSubcktDef
    | undefined;

  it("finds the fixture's body and its one wire", () => {
    expect(def?.blocks?.map((b) => b.id).sort()).toEqual(["Cout", "Rin"]);
    expect(def?.wires).toHaveLength(1);
  });

  it("draws the same orthogonal route, scaled into the instance", () => {
    if (!def?.blocks || !def.wires) throw new Error("rc_leaf has no structured body");
    const wire = def.wires[0];
    if (!wire) throw new Error("rc_leaf has no wire");

    const pin = (blockId: string, portId: string) => {
      const block = def.blocks?.find((b) => b.id === blockId);
      const metadata = block ? catalog[block.type] : undefined;
      if (!block || !metadata) throw new Error(`no catalog entry for ${blockId}`);
      const port = getMetadataPortCenters(block, metadata).find((p) => p.id === portId);
      if (!port) throw new Error(`no port ${blockId}.${portId}`);
      return port;
    };
    const from = pin(wire.from.block, wire.from.port);
    const to = pin(wire.to.block, wire.to.port);

    // The opened body: what WireEdge draws between the two handles, given the pins' sides as
    // the canvas passes them (#437).
    const body = wireRenderPoints(buildWirePoints(from.stubTip, wire.waypoints, to.stubTip), {
      from: from.rotatedSide,
      to: to.rotatedSide,
    });
    // The pins are not aligned, so the opened body bends.
    expect(body.length).toBeGreaterThanOrEqual(3);
    expect(isOrthogonal(body)).toBe(true);

    const preview = (synthesizeSubcktMetadata(def, catalog).symbol.primitives ?? []).filter(
      (p) => p.type === "polyline" && "color" in p && p.color !== undefined,
    );
    expect(preview).toHaveLength(1);
    const pts = (preview[0] as { pts: Pt[] }).pts;

    // Not a diagonal: the same number of corners, every segment horizontal or vertical.
    expect(pts).toHaveLength(body.length);
    expect(isOrthogonal(pts)).toBe(true);

    // And the same shape: one uniform scale and a shift map the body route onto the preview,
    // to within the preview's rounding to whole pixels.
    const [b0, b2] = [body[0] as Pt, body[body.length - 1] as Pt];
    const [p0, p2] = [pts[0] as Pt, pts[pts.length - 1] as Pt];
    const spanX = b2[0] - b0[0];
    const spanY = b2[1] - b0[1];
    const scale =
      Math.abs(spanX) >= Math.abs(spanY) ? (p2[0] - p0[0]) / spanX : (p2[1] - p0[1]) / spanY;
    expect(scale).toBeGreaterThan(0);
    body.forEach(([x, y], i) => {
      const [px, py] = pts[i] as Pt;
      expect(Math.abs(px - (p0[0] + (x - b0[0]) * scale))).toBeLessThanOrEqual(1);
      expect(Math.abs(py - (p0[1] + (y - b0[1]) * scale))).toBeLessThanOrEqual(1);
    });
  });
});
