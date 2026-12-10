/** The canvas's fault marks (#256). */
import { beforeEach, describe, expect, it } from "vitest";

import type { Model } from "../model/types";
import { drawnPath, faultFor, faultsAtLevel, useFaultStore } from "./faults";

describe("the fault store", () => {
  beforeEach(() => {
    useFaultStore.getState().clearFaults();
  });

  it("starts empty, which is the usual state of a sheet", () => {
    expect(useFaultStore.getState().faults).toEqual({});
    expect(faultFor(useFaultStore.getState().faults, "CTRL")).toBeUndefined();
  });

  it("keeps each block's severity", () => {
    useFaultStore.getState().setFaults([
      { id: "CTRL", severity: "error" },
      { id: "GAIN", severity: "warning" },
    ]);
    const { faults } = useFaultStore.getState();
    expect(faultFor(faults, "CTRL")).toBe("error");
    expect(faultFor(faults, "GAIN")).toBe("warning");
  });

  it("replaces rather than merges, so a fixed block stops being marked", () => {
    // The failure this lifecycle exists to prevent: a squiggle that survives the fix teaches
    // the user the fix did not work.
    useFaultStore.getState().setFaults([{ id: "CTRL", severity: "error" }]);
    useFaultStore.getState().setFaults([{ id: "GAIN", severity: "error" }]);
    expect(useFaultStore.getState().faults).toEqual({ GAIN: "error" });
  });

  it("treats an empty list as the answer it is: nothing is wrong any more", () => {
    useFaultStore.getState().setFaults([{ id: "CTRL", severity: "error" }]);
    useFaultStore.getState().setFaults([]);
    expect(useFaultStore.getState().faults).toEqual({});
  });
});

/**
 * The sheet the #401 tests read:
 *
 *   top:  X1 (instance of DEF_A), X2 (instance of DEF_A), TBL (a resistor), G (a group)
 *   G:    X3 (instance of DEF_A)
 *   DEF_A body: TBL, Y (instance of DEF_B)
 *   DEF_B body: GRP (a group) holding R5
 *
 * `TBL` is drawn three times on purpose: on the top sheet, and in DEF_A's body (so inside X1,
 * X2 and X3). Only the one the path names may be marked.
 */
const block = (id: string, extra: Record<string, unknown> = {}) => ({ id, ...extra });
const body = (blocks: unknown[]) => ({ blocks, wires: [] });
const ROOT = {
  id: "top",
  grid: 10,
  blocks: [
    block("X1", { subckt_ref: "DEF_A" }),
    block("X2", { subckt_ref: "DEF_A" }),
    block("TBL"),
    block("G", { subsystem: body([block("X3", { subckt_ref: "DEF_A" })]) }),
  ],
  wires: [],
  subckt_defs: [
    { id: "DEF_A", name: "A", ...body([block("TBL"), block("Y", { subckt_ref: "DEF_B" })]) },
    { id: "DEF_B", name: "B", ...body([block("GRP", { subsystem: body([block("R5")]) })]) },
  ],
} as unknown as Model;

describe("faultsAtLevel marks the block holding the fault at every level (#401)", () => {
  const inX1 = [{ id: "X1", severity: "error" as const, path: ["X1", "TBL"] }];

  it("marks the instance on the top sheet and never the top sheet's own TBL", () => {
    expect(faultsAtLevel(inX1, ROOT, [])).toEqual({ X1: "error" });
  });

  it("marks TBL inside X1 once X1 is opened, and nothing inside X2", () => {
    expect(faultsAtLevel(inX1, ROOT, ["X1"])).toEqual({ TBL: "error" });
    expect(faultsAtLevel(inX1, ROOT, ["X2"])).toEqual({});
  });

  it("follows a path at every depth, putting back the groups the compile flattened", () => {
    const deep = [{ id: "X1", severity: "warning" as const, path: ["X1", "Y", "R5"] }];
    expect(drawnPath(ROOT, ["X1", "Y", "R5"])).toEqual(["X1", "Y", "GRP", "R5"]);
    expect(faultsAtLevel(deep, ROOT, [])).toEqual({ X1: "warning" });
    expect(faultsAtLevel(deep, ROOT, ["X1"])).toEqual({ Y: "warning" });
    expect(faultsAtLevel(deep, ROOT, ["X1", "Y"])).toEqual({ GRP: "warning" });
    expect(faultsAtLevel(deep, ROOT, ["X1", "Y", "GRP"])).toEqual({ R5: "warning" });
  });

  it("marks the group on the top sheet for an instance inside it", () => {
    // The compile names X3 at the top: the group G was flattened before it named anything.
    const inX3 = [{ id: "X3", severity: "error" as const, path: ["X3", "TBL"] }];
    expect(faultsAtLevel(inX3, ROOT, [])).toEqual({ G: "error" });
    expect(faultsAtLevel(inX3, ROOT, ["G"])).toEqual({ X3: "error" });
    expect(faultsAtLevel(inX3, ROOT, ["G", "X3"])).toEqual({ TBL: "error" });
  });

  it("keeps the worst severity when one block holds several faults", () => {
    const two = [
      { id: "X1", severity: "warning" as const, path: ["X1", "Y", "R5"] },
      { id: "X1", severity: "error" as const, path: ["X1", "TBL"] },
      { id: "X1", severity: "warning" as const, path: ["X1", "TBL"] },
    ];
    expect(faultsAtLevel(two, ROOT, [])).toEqual({ X1: "error" });
  });

  it("marks a bare id wherever it is drawn, as before, and a top-level path as its block", () => {
    const bare = [{ id: "TBL", severity: "error" as const }];
    expect(faultsAtLevel(bare, ROOT, [])).toEqual({ TBL: "error" });
    expect(faultsAtLevel([{ id: "R5", severity: "error" as const }], ROOT, [])).toEqual({
      R5: "error",
    });
  });

  it("places nothing for a path the document no longer holds", () => {
    const stale = [{ id: "X9", severity: "error" as const, path: ["X9", "TBL"] }];
    expect(drawnPath(ROOT, ["X9", "TBL"])).toBeNull();
    expect(faultsAtLevel(stale, ROOT, [])).toEqual({});
    expect(faultsAtLevel(stale, ROOT, ["X1"])).toEqual({});
  });
});
