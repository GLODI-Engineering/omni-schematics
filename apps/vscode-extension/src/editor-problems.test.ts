import { describe, expect, it } from "vitest";

import { producerOf, readEditorProblems, readReveal, revealQuery } from "./editor-problems";

describe("readEditorProblems (#409)", () => {
  it("keeps well-formed entries as they came", () => {
    const entries = [
      { id: "unknown-port:W1:GND.p", severity: "error", message: "wire W1 names GND.p" },
      { id: "compiler-note:0", severity: "info", message: "added a DC reference" },
      { id: "run-event:2", severity: "warning", message: "rule missed" },
    ];
    expect(readEditorProblems(entries)).toEqual(entries);
  });

  it("reads an unknown severity as an error, never as something quieter", () => {
    expect(readEditorProblems([{ id: "x:1", severity: "fatal", message: "m" }])).toEqual([
      { id: "x:1", severity: "error", message: "m" },
    ]);
  });

  it("drops what cannot be published, and reads a non-list as nothing", () => {
    expect(readEditorProblems([null, 3, { id: "x" }, { message: "  " }])).toEqual([]);
    expect(readEditorProblems(undefined)).toEqual([]);
    expect(readEditorProblems({ problems: [] })).toEqual([]);
  });
});

describe("producerOf", () => {
  it("is the id's prefix, or nothing", () => {
    expect(producerOf("unknown-port:W1:GND.p")).toBe("unknown-port");
    expect(producerOf("validation-1")).toBe("");
    expect(producerOf(":x")).toBe("");
  });
});

describe("a finding about a block (#555)", () => {
  it("keeps a block id of a block id's shape, and drops anything else", () => {
    const [kept, dropped] = readEditorProblems([
      { id: "unknown-port:w9:from", severity: "error", message: "m", blockId: "l1" },
      { id: "unknown-port:w9:to", severity: "error", message: "m", blockId: "../x?y=1" },
    ]);
    expect(kept?.blockId).toBe("l1");
    expect(dropped).not.toHaveProperty("blockId");
  });

  it("reads back the sheet and block its link was made with", () => {
    const sheet = "file:///work/my%20sheets/buck.gsim_sch";
    expect(readReveal("/reveal", revealQuery(sheet, "l1"))).toEqual({ sheet, blockId: "l1" });
  });

  it("refuses a link that is not a reveal, or names no usable block", () => {
    expect(readReveal("/other", revealQuery("file:///a.gsim_sch", "l1"))).toBeNull();
    expect(readReveal("/reveal", "sheet=file%3A%2F%2F%2Fa.gsim_sch")).toBeNull();
    expect(readReveal("/reveal", revealQuery("file:///a.gsim_sch", "a b"))).toBeNull();
  });
});
