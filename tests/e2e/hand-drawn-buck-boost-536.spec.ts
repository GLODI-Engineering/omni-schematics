/**
 * #536: a buck-boost drawn by hand folds like the textbook drawing.
 *
 * The case the issue calls the one that matters. A person places each part, turns it with the
 * keyboard, drags it where it belongs, and draws every wire pin to pin with the mouse. Nothing
 * here writes the document: placement, rotation, flipping and wiring all go through the probe.
 * The parts are put where the gallery's reference drawing has them
 * (`tests/fixtures/gallery/buck_boost_inverting.gsim_sch`), turned the same way, so the only
 * thing under test is what the editor does with the wires a person draws.
 *
 * The drawing is then measured by the same `sheetMetrics` the gallery is held to, on the
 * document the editor would save.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { sheetMetrics } from "../../apps/frontend/src/canvas/quality/sheet-metrics";
import type { BlockMetadata, ModelDocument } from "../../apps/frontend/src/model/types";
import { type BlockHandle, SchematicPage } from "./actions/schematic";
import { expect, test } from "./fixtures/build";

const ROOT = resolve(__dirname, "..", "..");

const catalog: Record<string, BlockMetadata> = Object.fromEntries(
  (
    JSON.parse(
      readFileSync(resolve(ROOT, "apps/frontend/src/library/engine-catalog.json"), "utf8"),
    ) as { metadata: BlockMetadata }[]
  ).map((entry) => [entry.metadata.name, entry.metadata]),
);

test.use({ viewport: { width: 1600, height: 1000 } });

/** Where the canvas draws model point (0, 0), and at what zoom. */
async function viewport(sheet: SchematicPage) {
  return sheet.page.evaluate(() => {
    const pane = document.querySelector(".react-flow__viewport") as HTMLElement | null;
    const flow = document.querySelector(".react-flow")?.getBoundingClientRect();
    if (!pane || !flow) return null;
    const m = new DOMMatrixReadOnly(getComputedStyle(pane).transform);
    return { x: flow.x + m.e, y: flow.y + m.f, zoom: m.a };
  });
}

/**
 * Drag a block until its position is `at`, in model units.
 *
 * A drag is in screen pixels and the canvas snaps to its grid, so one drag lands within a grid
 * step; a second corrects what is left. Both are real drags.
 */
async function dragTo(sheet: SchematicPage, block: BlockHandle, at: [number, number]) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const now = (await sheet.blockState(block)).position as [number, number];
    const dx = at[0] - now[0];
    const dy = at[1] - now[1];
    if (dx === 0 && dy === 0) return;
    const view = await viewport(sheet);
    if (!view) throw new Error("the canvas has no viewport");
    await sheet.moveBlockBy(block, dx * view.zoom, dy * view.zoom);
  }
  const final = (await sheet.blockState(block)).position;
  expect(final, `${block.id} lands where it was dragged`).toEqual(at);
}

/** Turn a block a quarter at a time with the keyboard, and flip it if asked. */
async function turn(sheet: SchematicPage, block: BlockHandle, rotation: number, flip = false) {
  if (!(await sheet.selection()).includes(block.id)) await sheet.selectBlock(block);
  for (let quarter = 0; quarter < rotation / 90; quarter += 1) await sheet.rotateSelection("cw");
  if (flip) await sheet.flipSelection();
  const state = await sheet.blockState(block);
  expect(state.rotation, `${block.id} is turned`).toBe(rotation);
  expect(state.mirror, `${block.id} is flipped`).toBe(flip ? "x" : "none");
}

test("a buck-boost drawn by mouse has no fault the gallery is held to (#536)", async ({
  appPage,
}) => {
  test.setTimeout(240_000);
  const sheet = new SchematicPage(appPage, { jitterPx: 0 });
  const startup = appPage.getByTestId("startup-modal");
  if (await startup.isVisible().catch(() => false)) {
    await appPage.getByRole("button", { name: /new model/i }).click();
  }

  // The reference drawing's parts, rotations and places.
  const parts: Array<{
    name: string;
    type: string;
    at: [number, number];
    rotation: number;
    flip?: boolean;
  }> = [
    { name: "vin", type: "source.voltage.dc", at: [60, 280], rotation: 90 },
    { name: "gate", type: "source.pulsewave", at: [280, 240], rotation: 0 },
    { name: "drive", type: "source.voltage.signal", at: [480, 240], rotation: 90, flip: true },
    { name: "l1", type: "passive.inductor", at: [600, 420], rotation: 90 },
    { name: "dout", type: "ideal.diode", at: [760, 60], rotation: 180 },
    { name: "cout", type: "passive.capacitor", at: [880, 280], rotation: 270 },
    { name: "rload", type: "passive.resistor", at: [1020, 280], rotation: 270 },
    { name: "gnd", type: "routing.ground", at: [60, 660], rotation: 0 },
    // Last: new parts land near its place, and one dropped on top of it cannot be dragged off.
    { name: "sw", type: "ideal.switch", at: [460, 40], rotation: 270 },
  ];

  // Zoom the empty sheet out until the reference drawing's extent fits, then pan with the Pan
  // tool so model (0, 0) sits near the canvas's top left.
  for (let step = 0; step < 8; step += 1) {
    const view = await viewport(sheet);
    if (view && view.zoom <= 0.65) break;
    await sheet.probe.click(appPage.getByRole("button", { name: "Zoom Out", exact: true }));
    await appPage.waitForTimeout(150);
  }
  const flow = await sheet.canvas.boundingBox();
  const view = await viewport(sheet);
  if (!flow || !view) throw new Error("the canvas is not on screen");
  await sheet.probe.click(appPage.getByRole("button", { name: "Pan", exact: true }));
  const grab = { x: flow.x + flow.width / 2, y: flow.y + flow.height / 2 };
  await sheet.probe.drag(grab, {
    x: grab.x + (flow.x + 80 - view.x),
    y: grab.y + (flow.y + 80 - view.y),
  });
  await sheet.probe.click(appPage.getByRole("button", { name: "Select", exact: true }));

  // Each part is inserted, turned while it is still selected, and dragged to its place before
  // the next one is inserted, so no two ever land on one another.
  const placed: Record<string, BlockHandle> = {};
  for (const part of parts) {
    const block = await sheet.insertType(part.type);
    if (part.rotation || part.flip) await turn(sheet, block, part.rotation, part.flip);
    await dragTo(sheet, block, part.at);
    placed[part.name] = block;
  }

  // Pin to pin, the way a person draws: a branch starts again at the pin it shares.
  const p = (name: string, port: string) => ({ block: placed[name] as BlockHandle, port });
  const wires: Array<[ReturnType<typeof p>, ReturnType<typeof p>]> = [
    [p("vin", "p"), p("sw", "d")],
    [p("sw", "s"), p("dout", "k")],
    [p("sw", "s"), p("l1", "p")],
    [p("gate", "out"), p("drive", "u")],
    [p("drive", "p"), p("sw", "g")],
    [p("drive", "n"), p("l1", "p")],
    [p("dout", "a"), p("cout", "n")],
    [p("cout", "n"), p("rload", "n")],
    [p("vin", "n"), p("gnd", "gnd")],
    [p("l1", "n"), p("vin", "n")],
    [p("cout", "p"), p("l1", "n")],
    [p("rload", "p"), p("cout", "p")],
  ];
  for (const [from, to] of wires) await sheet.wire(from, to);

  await sheet.fitView();
  await sheet.screenshot(test.info().outputPath("hand-drawn-buck-boost.png"));

  const model = (await sheet.document()) as unknown as ModelDocument["model"];
  writeFileSync(
    test.info().outputPath("hand-drawn-buck-boost.gsim_sch"),
    `${JSON.stringify({ schema_version: 2, model }, null, 2)}\n`,
  );
  // A new sheet's grid is 10 and the gallery's is 20; "closer than two grid steps" is held at
  // the gallery's 40, so a hand-drawn sheet meets the same bar and not half of it.
  const metrics = sheetMetrics(model, (block) => catalog[block.type] ?? null, {
    parallelGap: 40,
  });
  const summary = {
    bodyCrossings: metrics.bodyCrossings.length,
    wrongWayLeads: metrics.wrongWayLeads.length,
    unmergedRuns: metrics.unmergedRuns.length,
    crossings: metrics.netCrossings.filter((c) => c.kind === "cross").length,
    overlaps: metrics.netCrossings.filter((c) => c.kind === "overlap").length,
  };
  test.info().annotations.push({ type: "metrics", description: JSON.stringify(summary) });
  expect(summary, JSON.stringify(metrics, null, 2)).toEqual({
    bodyCrossings: 0,
    wrongWayLeads: 0,
    unmergedRuns: 0,
    crossings: 0,
    overlaps: 0,
  });
});
