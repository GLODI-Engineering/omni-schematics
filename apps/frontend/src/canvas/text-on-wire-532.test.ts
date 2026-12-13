/** #532: a text note that reads as a node's name, sitting on a wire, is found. */
import { describe, expect, it } from "vitest";

import type { Annotation, Wire } from "../model/types";
import { textsOnWires } from "./text-on-wire";

const wire = (id: string, kind = "physical-electrical"): Wire =>
  ({
    id,
    from: { block: "a", port: "p" },
    to: { block: "b", port: "n" },
    waypoints: [[200, 0]],
    pinned: false,
    net: null,
    kind,
  }) as Wire;
const ends = (): [[number, number], [number, number]] => [
  [0, 0],
  [200, 100],
];
const note = (id: string, text: string, position: [number, number]): Annotation =>
  ({ id, kind: "text", text, position }) as Annotation;

describe("a text note on a wire (#532)", () => {
  it("is found when it reads as a name and sits on a node's wire", () => {
    expect(textsOnWires([note("t1", "Vout", [100, -10])], [wire("w1")], ends)).toEqual([
      { annotationId: "t1", text: "Vout", wireId: "w1" },
    ]);
    // Near the wire's second segment, the one after the bend.
    expect(textsOnWires([note("t2", "sw", [210, 50])], [wire("w1")], ends)).toHaveLength(1);
  });

  it("is left alone far from any wire, as a sentence, or beside a signal wire", () => {
    expect(textsOnWires([note("t1", "Vout", [100, 200])], [wire("w1")], ends)).toEqual([]);
    expect(textsOnWires([note("t1", "output stage", [100, -10])], [wire("w1")], ends)).toEqual([]);
    expect(textsOnWires([note("t1", "Vout", [100, -10])], [wire("w1", "signal")], ends)).toEqual(
      [],
    );
  });
});
