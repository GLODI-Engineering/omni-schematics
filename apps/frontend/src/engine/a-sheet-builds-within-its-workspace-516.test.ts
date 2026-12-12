/**
 * #516: the webview's compile names the workspace folder as the build root, so a sheet's build
 * plan may use a shared library elsewhere in the folder, and is refused, naming the folder, when
 * a path leaves it. With no root (a sheet outside every folder) the old rule holds.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { beforeAll, describe, expect, it } from "vitest";

import type { Engine } from "@gensim/gsim-wasm/compile";
import { compileSchematic, initEngine, resetEngineForTests } from "./engine";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const WASM = join(REPO_ROOT, "packages", "gsim-wasm", "pkg", "gsim_wasm_bg.wasm");
const ROOT = { buildRoot: { root: "control-lab", sheetDir: "exp/a" } };

/** The code-block fixture, with its one C block reading `source`. */
function sheetReading(source: string) {
  const document = JSON.parse(
    readFileSync(
      join(REPO_ROOT, "tests", "vscode-ui", "fixtures", "code-block-journey.gsim_sch"),
      "utf8",
    ),
  );
  document.model.code_build.steps[0].sources = [source];
  const block = document.model.blocks.find((b: { id: string }) => b.id === "GAIN");
  block.source = source;
  return document;
}

describe("a sheet's build within its workspace folder (#516)", () => {
  let engine: Engine;

  beforeAll(async () => {
    resetEngineForTests();
    engine = await initEngine(new Uint8Array(readFileSync(WASM)));
  }, 30_000);

  it("reaches a shared library inside the folder", () => {
    const { codeBuild } = compileSchematic(engine, sheetReading("../../lib/src/law.c"), ROOT);
    expect(codeBuild?.steps[0]?.sources).toEqual(["../../lib/src/law.c"]);
  });

  it("is refused, naming the folder and where the sheet sits in it, when a path leaves it", () => {
    expect(() => compileSchematic(engine, sheetReading("../../../outside.c"), ROOT)).toThrow(
      /climbs out of the workspace root 'control-lab'.*'exp\/a'/,
    );
  });

  it("keeps the old rule with no root: no `..` at all", () => {
    expect(() => compileSchematic(engine, sheetReading("../../lib/src/law.c"))).toThrow(
      /climbs out of the schematic's own directory/,
    );
  });
});
