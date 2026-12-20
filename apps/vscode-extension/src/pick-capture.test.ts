import { describe, expect, it } from "vitest";

import { openDialogAsk, pickedPath } from "./pick-capture";

/**
 * #107's third step, host side: what the file dialog is asked for, and what a
 * cancellation means.
 *
 * `host.ts` cannot be unit tested -- it imports `vscode`, which exists only
 * inside the Electron harness -- so the two lines that call VS Code are
 * verified by hand in a real editor and everything that is a decision lives
 * here.
 */
describe("asking for a file for a path parameter (#107)", () => {
  it("names the field in the title, so a sheet with two paths is unambiguous", () => {
    expect(openDialogAsk("Capture").title).toBe("Choose a file for Capture");
  });

  it("asks for one file and not a folder", () => {
    const ask = openDialogAsk("Capture");
    expect(ask.canSelectMany).toBe(false);
    expect(ask.canSelectFolders).toBe(false);
    expect(ask.canSelectFiles).toBe(true);
  });

  it("opens beside the sheet, where a capture usually sits", () => {
    expect(openDialogAsk("Capture", "/work/bench").defaultUri).toBe("/work/bench");
  });

  it("names no directory for an untitled sheet rather than guessing one", () => {
    // VS Code then opens wherever it last did, which beats sending a user to a
    // workspace root their document may not be inside.
    expect(openDialogAsk("Capture").defaultUri).toBeUndefined();
    expect(openDialogAsk("Capture", "").defaultUri).toBeUndefined();
  });

  it("does not say `for File` when the field is already called File", () => {
    // The engine labels `source.file`'s parameter `File`, and "Choose a file for
    // File" is a stutter. Dropped on the word, not on the component.
    expect(openDialogAsk("File").title).toBe("Choose a file");
    expect(openDialogAsk("file").title).toBe("Choose a file");
    // And the long form still arrives for a label that carries information.
    expect(openDialogAsk("Library").title).toBe("Choose a file for Library");
  });

  it("still says something when the parameter has no label", () => {
    expect(openDialogAsk("").title).toBe("Choose a file");
    expect(openDialogAsk("   ").title).toBe("Choose a file");
  });

  it("sets no file filters, because `path` is a type and not a format", () => {
    // A filter guessed from the one component that uses `path` today would hide
    // the file somebody came to pick from the next one. Asserted so that adding
    // filters is a decision somebody makes rather than a line somebody adds.
    expect(Object.keys(openDialogAsk("Capture"))).not.toContain("filters");
  });

  it("reads back the chosen file's path", () => {
    expect(pickedPath([{ fsPath: "/data/bench/run-7.csv" }])).toBe("/data/bench/run-7.csv");
  });

  it("reads a cancellation as nothing chosen, in each shape a dialog reports it", () => {
    // The field keeps what it held: a dialog opened to look around must not
    // clear a path somebody typed.
    expect(pickedPath(undefined)).toBeNull();
    expect(pickedPath(null)).toBeNull();
    expect(pickedPath([])).toBeNull();
    expect(pickedPath([{ fsPath: "" }])).toBeNull();
  });

  it("takes the first file when a dialog returns several anyway", () => {
    // `canSelectMany: false` is an ask, not a guarantee about every platform's
    // dialog, and a parameter holds one path.
    expect(pickedPath([{ fsPath: "/a.csv" }, { fsPath: "/b.csv" }])).toBe("/a.csv");
  });
});
