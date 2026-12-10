/**
 * Building a subcircuit the way a person does: select a few components,
 * press Ctrl+G, go inside, come back out.
 *
 * The part worth being careful about is the boundary. Grouping has to keep
 * wires that crossed the selection edge working, by synthesising inport and
 * outport blocks inside and rewiring the parent side to them. A grouping
 * that silently drops those wires leaves a sheet that looks right and no
 * longer connects.
 */

import { SchematicPage } from "./actions/schematic";
import { expect, test } from "./fixtures/build";

const RESISTOR = "passive.resistor";
const CAPACITOR = "passive.capacitor";

test.describe("grouping", () => {
  test("two selected components become one subsystem", async ({ appPage }) => {
    const sheet = new SchematicPage(appPage);
    await sheet.add(RESISTOR, 0.3, 0.35);
    await sheet.add(CAPACITOR, 0.55, 0.35);

    await sheet.marqueeSelect(
      await sheet.canvasPoint(0.1, 0.1),
      await sheet.canvasPoint(0.75, 0.65),
    );
    const subsystem = await sheet.groupSelection();

    const blocks = await sheet.blocks();
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.id).toBe(subsystem.id);
  });

  test("grouping one component does nothing", async ({ appPage }) => {
    // The handler returns early below two blocks. Worth pinning: it is the
    // difference between "nothing happened" and "something happened that
    // you cannot see".
    const sheet = new SchematicPage(appPage);
    const r = await sheet.add(RESISTOR, 0.4, 0.4);
    await sheet.selectBlock(r);
    await sheet.probe.press("Control+G");
    await appPage.waitForTimeout(400);

    expect(await sheet.blockCount()).toBe(1);
    expect((await sheet.blocks())[0]?.type).toBe(RESISTOR);
  });

  test("a wire crossing the boundary survives the grouping", async ({ appPage }) => {
    const sheet = new SchematicPage(appPage);
    const outside = await sheet.add(RESISTOR, 0.12, 0.25);
    const inA = await sheet.add(RESISTOR, 0.5, 0.3);
    const inB = await sheet.add(CAPACITOR, 0.78, 0.3);

    await sheet.wire({ block: outside, port: "n" }, { block: inA, port: "p" });
    await sheet.wire({ block: inA, port: "n" }, { block: inB, port: "p" });
    expect(await sheet.wireCount()).toBe(2);

    // Select only the two on the right.
    await sheet.marqueeSelect(
      await sheet.canvasPoint(0.33, 0.05),
      await sheet.canvasPoint(0.95, 0.6),
    );
    await sheet.groupSelection();

    const blocks = await sheet.blocks();
    expect(blocks).toHaveLength(2); // the outsider and the subsystem

    // The crossing wire is still there, now landing on the subsystem.
    const wires = await sheet.wires();
    expect(wires.length).toBeGreaterThanOrEqual(1);
    expect(wires.some((w) => w.from.block === outside.id || w.to.block === outside.id)).toBe(true);
  });
});

test.describe("navigating", () => {
  test("Enter goes inside and the contents are there", async ({ appPage }) => {
    const sheet = new SchematicPage(appPage);
    await sheet.add(RESISTOR, 0.3, 0.35);
    await sheet.add(CAPACITOR, 0.55, 0.35);
    await sheet.marqueeSelect(
      await sheet.canvasPoint(0.1, 0.1),
      await sheet.canvasPoint(0.75, 0.65),
    );
    const subsystem = await sheet.groupSelection();

    await sheet.selectBlock(subsystem);
    await sheet.enterSubsystem();

    // Inside, the two originals are on the canvas again. Asserted on what
    // is displayed, not on the saved document: Save writes the root sheet,
    // so `blocks()` still reports the root's contents from in here.
    const types = (await sheet.visibleBlocks()).map((b) => b.type);
    expect(types).toContain(RESISTOR);
    expect(types).toContain(CAPACITOR);
  });

  /**
   * Grouping replaces the boxed blocks with the subsystem and selects it. The rubber band's
   * group-drag box used to stay up, redrawn around the subsystem and on top of it, tinting it
   * (#385). React Flow drops that box whenever anything else replaces the selection it was drawn
   * for -- a click on a node, a click on the pane, its own delete -- and Ctrl+G, which deletes the
   * boxed blocks, did not. So the first press on the new block reached the box, not the block.
   */
  test("the selection box goes with the blocks grouped out of it", async ({ appPage }) => {
    const sheet = new SchematicPage(appPage);
    await sheet.add(RESISTOR, 0.3, 0.35);
    await sheet.add(CAPACITOR, 0.55, 0.35);
    await sheet.marqueeSelect(
      await sheet.canvasPoint(0.1, 0.1),
      await sheet.canvasPoint(0.75, 0.65),
    );
    // The rubber band leaves its group-drag box up, as React Flow means it to...
    const box = appPage.locator(".react-flow__nodesselection-rect");
    await expect(box).toHaveCount(1);
    const subsystem = await sheet.groupSelection();

    // ...until something else replaces the selection it was drawn for.
    await expect(box).toHaveCount(0);
    expect(await sheet.selection()).toEqual([subsystem.id]);

    // And a press in the middle of the block reaches the block, not something drawn over it.
    const node = sheet.canvas.locator(`[data-block-id="${subsystem.id}"]`);
    const reached = await node.evaluate((element) => {
      const r = element.getBoundingClientRect();
      const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return top ? element.contains(top) : false;
    });
    expect(reached).toBe(true);
    await sheet.selectBlock(subsystem);
    expect(await sheet.selection()).toEqual([subsystem.id]);
  });

  test("and coming back out shows the subsystem again", async ({ appPage }) => {
    const sheet = new SchematicPage(appPage);
    await sheet.add(RESISTOR, 0.3, 0.35);
    await sheet.add(CAPACITOR, 0.55, 0.35);
    await sheet.marqueeSelect(
      await sheet.canvasPoint(0.1, 0.1),
      await sheet.canvasPoint(0.75, 0.65),
    );
    const subsystem = await sheet.groupSelection();

    await sheet.selectBlock(subsystem);
    await sheet.enterSubsystem();
    expect((await sheet.visibleBlocks()).length).toBeGreaterThan(0);

    await sheet.leaveSubsystem();

    const outside = await sheet.visibleBlocks();
    expect(outside.map((b) => b.id)).toContain(subsystem.id);
  });
});

/**
 * What Ctrl+G leaves on the sheet, looked at as pixels (#358).
 *
 * For as long as the catalogue had no `hierarchy.subsystem.virtual` entry, grouping drew a red
 * dashed box reading `unknown block "hierarchy.subsystem.virtual"`, with no ports, so the wires
 * the grouping had just re-pointed at it were not drawn either. Every test above passed
 * throughout: they read the saved document, and the document was right. Only the picture was
 * wrong, so this one reads the picture.
 */
test.describe("what grouping draws", () => {
  test("a drawn block with its name and its ports, not a broken node", async ({
    appPage,
  }, testInfo) => {
    const sheet = new SchematicPage(appPage);
    const source = await sheet.add(RESISTOR, 0.12, 0.3);
    const inA = await sheet.add(RESISTOR, 0.45, 0.3);
    const inB = await sheet.add(CAPACITOR, 0.7, 0.3);
    await sheet.wire({ block: source, port: "n" }, { block: inA, port: "p" });
    await sheet.wire({ block: inA, port: "n" }, { block: inB, port: "p" });

    await sheet.marqueeSelect(
      await sheet.canvasPoint(0.3, 0.1),
      await sheet.canvasPoint(0.9, 0.55),
    );
    const subsystem = await sheet.groupSelection();
    expect(subsystem.type).toBe("hierarchy.subsystem.virtual");

    const canvas = appPage.locator(".react-flow");
    await expect(canvas.locator(".canvas-node--broken")).toHaveCount(0);

    // The promoted port is on the symbol, and the crossing wire is drawn to it.
    expect((await sheet.portsOf(subsystem)).map((p) => p.portId)).toEqual(["in1"]);
    await expect(canvas.locator(".react-flow__edge")).toHaveCount(await sheet.wireCount());

    // A wire can land on that port from outside, without opening the subsystem.
    const later = await sheet.add(RESISTOR, 0.12, 0.75);
    const wire = await sheet.wire({ block: later, port: "n" }, { block: subsystem, port: "in1" });
    expect(wire.to).toEqual({ block: subsystem.id, port: "in1" });

    // The label is drawn, once.
    const node = canvas.locator(`[data-block-id="${subsystem.id}"]`);
    await expect(node.locator("text", { hasText: /^Subsystem$/ })).toHaveCount(1);

    // And the pixels: an outlined part, with none of the broken node's red or pink in it.
    const png = await node.screenshot({ path: testInfo.outputPath("grouped-subsystem.png") });
    const ink = await appPage.evaluate(async (base64) => {
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
      const surface = new OffscreenCanvas(bitmap.width, bitmap.height);
      const context = surface.getContext("2d");
      if (!context) throw new Error("no 2d context");
      context.drawImage(bitmap, 0, 0);
      const { data } = context.getImageData(0, 0, bitmap.width, bitmap.height);
      let dark = 0;
      let broken = 0;
      for (let i = 0; i < data.length; i += 4) {
        const [r, g, b] = [data[i] ?? 0, data[i + 1] ?? 0, data[i + 2] ?? 0];
        if (r < 60 && g < 60 && b < 80) dark += 1;
        // The broken node's palette: #b91c1c / #7f1d1d strokes and text (red, green = blue)
        // and its rgba(254, 226, 226) wash. Green = blue is what tells them apart from the
        // orange-and-blue fringes of subpixel-antialiased black text.
        const red = r - g > 60 && Math.abs(g - b) < 24;
        const wash = r > 240 && r - g > 12 && r - g < 40 && Math.abs(g - b) < 12;
        if (red || wash) broken += 1;
      }
      return { dark, broken, pixels: data.length / 4 };
    }, png.toString("base64"));
    // The broken node was ~85% these colours; a drawn block has a stray fringe pixel or two.
    expect(ink.broken / ink.pixels).toBeLessThan(0.01);
    // A drawn outline is hundreds of dark pixels; the broken node had none.
    expect(ink.dark).toBeGreaterThan(200);
  });
});
