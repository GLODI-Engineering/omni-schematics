/** #404: a completed run's L4 records in the webview's Problems tab. */
import type { Diagnostic } from "@gensim/webview-protocol";
import { beforeEach, describe, expect, it } from "vitest";

import { useIpcStore } from "../store";
import { publishRunRecords, runRecordProblems } from "./run-records";

const warning: Diagnostic = {
  record: "diagnostic",
  stage: "solve",
  code: "table-input-out-of-range",
  severity: "warning",
  where: { element: "lut", blocks: ["lut"] },
  message: "block 'lut' was read at x = 4",
};

beforeEach(() => {
  useIpcStore.setState(useIpcStore.getInitialState());
});

describe("runRecordProblems", () => {
  it("keeps each record's own severity, leads with its code, and says where", () => {
    expect(runRecordProblems([warning, { ...warning, severity: "error", code: "lcp" }])).toEqual([
      {
        id: "run-record:0",
        severity: "warning",
        message:
          "table-input-out-of-range: block 'lut' was read at x = 4\n\nAffects block lut, element lut.",
        blockId: "lut",
      },
      expect.objectContaining({ id: "run-record:1", severity: "error" }),
    ]);
  });

  it("names the block a click selects only when the record is about one block (#555)", () => {
    const pair = { ...warning, where: { blocks: ["a", "b"] } };
    const none = { ...warning, where: { element: "lut" } };
    const [twoBlocks, noBlocks] = runRecordProblems([pair, none]);
    expect(twoBlocks).not.toHaveProperty("blockId");
    expect(noBlocks).not.toHaveProperty("blockId");
  });
});

describe("publishRunRecords", () => {
  it("leaves other producers' entries alone", () => {
    const port = { id: "unknown-port:w3", severity: "error" as const, message: "no such port" };
    useIpcStore.getState().setProblems([port]);
    publishRunRecords([warning]);
    expect(useIpcStore.getState().problems.map((problem) => problem.id)).toEqual([
      "unknown-port:w3",
      "run-record:0",
    ]);
  });

  it("clears the last run's records when this run wrote none", () => {
    publishRunRecords([warning]);
    publishRunRecords([]);
    expect(useIpcStore.getState().problems).toEqual([]);
  });
});
