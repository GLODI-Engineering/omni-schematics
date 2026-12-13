import { describe, expect, it } from "vitest";

import type { ProblemEntry } from "../store/ipc";
import { editorOwnProblems, forwardEditorProblems } from "./forward-to-host";

const wire: ProblemEntry = { id: "unknown-port:W1:GND.p", severity: "error", message: "W1" };
const note: ProblemEntry = { id: "compiler-note:0", severity: "info", message: "DC reference" };
const event: ProblemEntry = { id: "run-event:0", severity: "warning", message: "rule" };
const record: ProblemEntry = { id: "run-record:0", severity: "error", message: "from host" };
const failure: ProblemEntry = { id: "solver-1", severity: "error", message: "from host" };

describe("editorOwnProblems (#409)", () => {
  it("keeps the webview's own findings and drops what the host published itself", () => {
    expect(editorOwnProblems([wire, record, note, failure, event])).toEqual([wire, note, event]);
  });

  it("carries the block a finding is about to the host, so VS Code's entry can select it (#555)", () => {
    const onBlock: ProblemEntry = { ...wire, blockId: "GND" };
    expect(editorOwnProblems([onBlock, note])).toEqual([onBlock, note]);
  });

  it("keeps the refusal to run a sheet whose ports disagree, which only the webview knows", () => {
    const refusal: ProblemEntry = { id: "validation-1", severity: "error", message: "ports" };
    expect(editorOwnProblems([refusal])).toEqual([refusal]);
  });
});

describe("forwardEditorProblems", () => {
  function harness(initial: ProblemEntry[]) {
    let listener: (problems: readonly ProblemEntry[]) => void = () => {};
    const sent: ProblemEntry[][] = [];
    forwardEditorProblems(
      (next) => {
        listener = next;
        return () => {};
      },
      () => initial,
      (problems) => sent.push(problems),
    );
    return { sent, change: (problems: ProblemEntry[]) => listener(problems) };
  }

  it("reports at install, so a sheet that opens broken is counted before any edit", () => {
    expect(harness([wire]).sent).toEqual([[wire]]);
  });

  it("sends the whole list on a change, including the empty list that clears the panel", () => {
    const { sent, change } = harness([wire]);
    change([wire, note]);
    change([]);
    expect(sent).toEqual([[wire], [wire, note], []]);
  });

  it("does not re-send when only the host's own entries changed", () => {
    const { sent, change } = harness([wire]);
    change([wire, record]);
    change([wire, record, failure]);
    expect(sent).toEqual([[wire]]);
  });
});
