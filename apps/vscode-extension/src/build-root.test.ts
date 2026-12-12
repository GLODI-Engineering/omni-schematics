import * as path from "node:path";

import { describe, expect, it } from "vitest";

import { buildRootFor } from "./build-root";

const folder = { name: "control-lab", fsPath: path.join(path.sep, "work", "control-lab") };

describe("the build root a sheet is compiled in (#516)", () => {
  it("is the workspace folder, with the sheet's directory relative to it", () => {
    expect(buildRootFor(path.join(folder.fsPath, "exp", "a", "buck.gsim_sch"), folder)).toEqual({
      root: "control-lab",
      sheetDir: "exp/a",
    });
  });

  it("names the folder itself as an empty directory", () => {
    expect(buildRootFor(path.join(folder.fsPath, "buck.gsim_sch"), folder)).toEqual({
      root: "control-lab",
      sheetDir: "",
    });
  });

  it("is absent for a sheet outside every workspace folder", () => {
    expect(buildRootFor(path.join(path.sep, "tmp", "buck.gsim_sch"), undefined)).toBeUndefined();
    expect(buildRootFor(path.join(path.sep, "tmp", "buck.gsim_sch"), folder)).toBeUndefined();
  });
});
