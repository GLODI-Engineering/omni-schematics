/**
 * #473: a wire starts and ends exactly at the tip of the lead it is wired to.
 *
 * Every port handle was classed as a bottom one, because the side was guessed from where its tip
 * sat against the body and a tip is a lead's length outside it. ReactFlow reads a bottom handle's
 * point off its box's bottom edge, so every wire on every sheet began and ended one unit below its
 * lead and drew a small step at each pin. On a file source with two outputs the pins were also off
 * the grid (13 and 27 on a 40-tall box), so a wire to an aligned input stepped again.
 *
 * This compares, in screen pixels, each wire's two ends with the lead tips drawn on the sheet.
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures/build";

const ROOT = resolve(__dirname, "..", "..");

const FILE_SOURCE_SHEET = {
  schema_version: 2,
  model: {
    id: "file-source-pins",
    name: "file-source-pins",
    grid: 10,
    params: [],
    blocks: [
      {
        id: "src",
        type: "source.file",
        paradigm: "signal-flow",
        domain: "signal",
        fidelity: "ideal",
        position: [100, 100],
        rotation: 0,
        mirror: "none",
        params: { path: "capture.csv", output_names: ["va", "vb"] },
        ic: {},
      },
      {
        id: "k",
        type: "control.gain",
        paradigm: "signal-flow",
        domain: "signal",
        fidelity: "ideal",
        position: [360, 100],
        rotation: 0,
        mirror: "none",
        params: { k: 2 },
        ic: {},
      },
    ],
    wires: [
      {
        id: "w1",
        from: { block: "src", port: "out0" },
        to: { block: "k", port: "in" },
        waypoints: [],
        pinned: false,
        net: null,
        kind: "signal",
      },
    ],
    lines: [],
    nets: [],
  },
};

async function load(page: Page, doc: unknown) {
  await page.waitForFunction(
    () =>
      typeof (globalThis as { __gensim_load_document?: unknown }).__gensim_load_document ===
      "function",
  );
  await page.evaluate((d) => {
    (
      globalThis as unknown as { __gensim_load_document: (d: unknown) => void }
    ).__gensim_load_document(d);
  }, doc);
}

/**
 * For each wire, how far (in screen px) each of its ends is from the nearest drawn lead tip, and
 * the zoom, so the caller can state the tolerance in sheet units.
 */
const misses = (page: Page) =>
  page.evaluate(() => {
    const tips: Array<[number, number]> = [];
    for (const line of document.querySelectorAll<SVGLineElement>("[data-port-id] > line")) {
      const m = line.getScreenCTM();
      if (!m) continue;
      const p = new DOMPoint(line.x2.baseVal.value, line.y2.baseVal.value).matrixTransform(m);
      tips.push([p.x, p.y]);
    }
    const out: Array<{ wire: string; end: string; miss: number; zoom: number }> = [];
    for (const path of document.querySelectorAll<SVGPathElement>(".wire-edge__path")) {
      const m = path.getScreenCTM();
      if (!m) continue;
      const length = path.getTotalLength();
      const wire = path.closest("[data-testid^='rf__edge-']")?.getAttribute("data-testid") ?? "?";
      for (const [end, at] of [
        ["from", 0],
        ["to", length],
      ] as const) {
        const local = path.getPointAtLength(at);
        const p = new DOMPoint(local.x, local.y).matrixTransform(m);
        const miss = Math.min(...tips.map(([x, y]) => Math.hypot(x - p.x, y - p.y)));
        out.push({ wire, end, miss, zoom: m.a });
      }
    }
    return out;
  });

for (const [name, doc] of [
  [
    "the buck converter",
    () =>
      JSON.parse(
        readFileSync(
          join(ROOT, "tests", "fixtures", "gsim_sch", "buck_converter.gsim_sch"),
          "utf8",
        ),
      ),
  ],
  ["a two-output file source wired to a gain", () => FILE_SOURCE_SHEET],
] as const) {
  test(`e2e #473: every wire of ${name} ends on a lead tip`, async ({ appPage }) => {
    await load(appPage, doc());
    await expect.poll(async () => (await misses(appPage)).length).toBeGreaterThan(0);
    const ends = await misses(appPage);
    // A quarter of a sheet unit: rounding, never the whole unit the bottom-handle guess cost.
    const off = ends.filter(({ miss, zoom }) => miss / zoom > 0.25);
    expect(off, JSON.stringify(off)).toEqual([]);
  });
}
