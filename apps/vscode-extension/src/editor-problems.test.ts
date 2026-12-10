import { describe, expect, it } from "vitest";

import { producerOf, readEditorProblems } from "./editor-problems";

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
