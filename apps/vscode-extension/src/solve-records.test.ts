/**
 * #399 -- a solve record's `where.element`, lifted to the drawn block through the compile's map.
 *
 * The parity block is what keeps `blockPathOfElement` one mapping and not two: the webview's
 * `signal-origins.ts` already turns a run event's `target` into a block path, and this asserts
 * the extension's restatement answers every case the same way.
 */
import type { RunProvenance } from "@gensim/webview-protocol";
import { describe, expect, it } from "vitest";

import { blocksOfTarget, indexProvenance } from "../../frontend/src/results/signal-origins";
import type { Diagnostic } from "./diagnostic";
import { blockPathOfElement, instanceFaults, liftRecordsToBlocks } from "./solve-records";

const MAP: RunProvenance = {
  elements: [
    { element: "CTRL", blocks: ["ctrl"] },
    { element: "Rload", blocks: ["load"] },
    { element: "Rload", blocks: ["Rload"] },
    { element: "X1.TBL", blocks: ["X1", "TBL"] },
    { element: "EMPTY", blocks: [] },
  ],
  nets: [{ net: "out", ports: [{ blocks: ["load"], port: "p" }] }],
};

const record = (where: Diagnostic["where"], severity: "error" | "warning" = "warning") =>
  ({
    record: "diagnostic",
    stage: "solve",
    code: "some-code",
    severity,
    ...(where === undefined ? {} : { where }),
    message: "something happened",
  }) as Diagnostic;

describe("blockPathOfElement agrees with the webview's lookup", () => {
  const maps: Array<RunProvenance | undefined> = [
    MAP,
    undefined,
    {},
    { elements: [] },
    { nets: [{ net: "out", ports: [{ blocks: ["load"], port: "p" }] }] },
  ];
  const names = ["CTRL", "ctrl", " Ctrl ", "Rload", "RLOAD", "X1.TBL", "TBL", "EMPTY", "out", ""];

  for (const [i, provenance] of maps.entries()) {
    for (const name of names) {
      it(`map ${i}, ${JSON.stringify(name)}`, () => {
        expect(blockPathOfElement(provenance, name)).toEqual(
          blocksOfTarget(indexProvenance(provenance), name),
        );
      });
    }
  }
});

describe("liftRecordsToBlocks", () => {
  it("fills where.blocks from the map, keeping the element and the severity", () => {
    const [lifted] = liftRecordsToBlocks([record({ element: "CTRL" })], MAP);
    expect(lifted?.where).toEqual({ element: "CTRL", blocks: ["ctrl"] });
    expect(lifted?.severity).toBe("warning");
  });

  it("matches the element case-insensitively, as general-mna upper-cases names", () => {
    const [lifted] = liftRecordsToBlocks([record({ element: "RLOAD" })], MAP);
    // First claim wins, so the answer does not depend on which duplicate came last.
    expect(lifted?.where?.blocks).toEqual(["load"]);
  });

  it("leaves a record alone when the map does not name its element", () => {
    const unnamed = record({ element: "VCAP" });
    expect(liftRecordsToBlocks([unnamed], MAP)).toEqual([unnamed]);
  });

  it("leaves every record alone when there is no map, as for an imported deck", () => {
    const records = [record({ element: "CTRL" }), record(undefined, "error")];
    expect(liftRecordsToBlocks(records, undefined)).toEqual(records);
    expect(liftRecordsToBlocks(records, null)).toEqual(records);
  });

  it("names the instance for a card inside one, and never the inner block's bare id (#401)", () => {
    // `TBL` is an id on X1's definition body; on the top sheet it may be some other block
    // entirely. `X1` is drawn on the top sheet and contains the fault.
    const [lifted] = liftRecordsToBlocks([record({ element: "X1.TBL" })], MAP);
    expect(lifted?.where).toEqual({ element: "X1.TBL", blocks: ["X1"] });
  });

  it("keeps the blocks a producer already named", () => {
    const named = record({ element: "CTRL", blocks: ["other"] });
    expect(liftRecordsToBlocks([named], MAP)).toEqual([named]);
  });

  it("does not take a net for a block", () => {
    const onNet = record({ net: "out" });
    expect(liftRecordsToBlocks([onNet], MAP)).toEqual([onNet]);
  });

  it("does not crash on a map that did not come from this compiler", () => {
    const odd = {
      elements: [null, { element: 3 }, { element: "CTRL" }],
    } as unknown as RunProvenance;
    expect(liftRecordsToBlocks([record({ element: "CTRL" })], odd)[0]?.where).toEqual({
      element: "CTRL",
    });
  });
});

describe("instanceFaults (#401)", () => {
  it("carries the whole path for a card inside an instance, at the record's severity", () => {
    expect(instanceFaults([record({ element: "X1.TBL" }, "error")], MAP)).toEqual([
      { id: "X1", severity: "error", path: ["X1", "TBL"] },
    ]);
  });

  it("reads the element the way the lift does, before or after it ran", () => {
    const raw = record({ element: "x1.tbl" });
    const lifted = liftRecordsToBlocks([raw], MAP);
    expect(instanceFaults(lifted, MAP)).toEqual(instanceFaults([raw], MAP));
    expect(instanceFaults([raw], MAP)[0]?.path).toEqual(["X1", "TBL"]);
  });

  it("adds nothing for a top-level card, which faultedBlocks already marks by id", () => {
    expect(instanceFaults([record({ element: "CTRL" })], MAP)).toEqual([]);
  });

  it("adds nothing without a map, an element, or an element the map names", () => {
    expect(instanceFaults([record({ element: "X1.TBL" })], undefined)).toEqual([]);
    expect(instanceFaults([record({ net: "out" })], MAP)).toEqual([]);
    expect(instanceFaults([record({ element: "VCAP" })], MAP)).toEqual([]);
  });
});
