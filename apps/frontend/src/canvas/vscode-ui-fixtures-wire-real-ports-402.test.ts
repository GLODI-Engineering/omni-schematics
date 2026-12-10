/**
 * #402: every sheet the real-VS-Code scenarios open names only ports its blocks have.
 *
 * Eleven of `tests/vscode-ui/fixtures/` wired the ground through port `p`, which
 * `routing.ground` does not have (its one port is `gnd`). The engine compiled them then, because
 * it ignored the port name on a ground (gsim-core#201), so no scenario failed. Since
 * gsim-core#204 it refuses them with `unknown-port`. The canvas did not
 * ignore it: it drew those wires red and diagonal, and the webview's Problems tab listed them as
 * errors beside the finding each scenario was about (#404). A fixture is copied to make the next
 * one, so one bad wire became twenty-two.
 *
 * This runs the canvas's own check, the one behind those Problems entries, over every fixture.
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { loadCatalogFromManifest } from "../library/catalog";
import { findUnknownPortRefs } from "./topology";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURES = join(resolve(HERE, "../../../.."), "tests", "vscode-ui", "fixtures");
const SHEETS = readdirSync(FIXTURES).filter((name) => name.endsWith(".gsim_sch"));

/**
 * The one fixture whose broken wire is the point: `problems-agree.mjs` checks that the port
 * check's entry reaches both Problems views, then deletes the wire (#409). Named down to the
 * wire end, so a copy of this sheet that grows another bad wire still fails here.
 */
const DELIBERATE: Record<string, string[]> = {
  "problems-agree.gsim_sch": ["unknown-port:w8:to"],
};

describe("the vscode-ui fixtures wire only ports their blocks have (#402)", () => {
  const catalog = loadCatalogFromManifest();

  it("finds the fixtures", () => {
    expect(SHEETS.length).toBeGreaterThan(10);
  });

  it.each(SHEETS)("%s", (name) => {
    const document = JSON.parse(readFileSync(join(FIXTURES, name), "utf8"));
    const issues = findUnknownPortRefs(document.model, catalog);
    const deliberate = DELIBERATE[name] ?? [];
    expect(issues.map((issue) => issue.id)).toEqual(deliberate);
  });
});
