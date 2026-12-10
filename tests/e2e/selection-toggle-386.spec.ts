/**
 * #386: Ctrl+click toggles a block's membership of the selection, both ways.
 *
 * Ctrl+click on an unselected block added it, but Ctrl+click on a selected one left it
 * selected. Driven with real presses through the probe, as a user does it.
 */

import { SchematicPage } from "./actions/schematic";
import { expect, test } from "./fixtures/build";

const RESISTOR = "passive.resistor";

test("Ctrl+click adds an unselected block and removes a selected one", async ({ appPage }) => {
  const sheet = new SchematicPage(appPage);
  const r = await sheet.add(RESISTOR, 0.3, 0.3);
  const c = await sheet.add(RESISTOR, 0.65, 0.65);

  await sheet.selectBlock(r);
  expect((await sheet.selection()).sort()).toEqual([r.id]);

  await sheet.toggleBlock(c);
  await expect.poll(async () => (await sheet.selection()).sort()).toEqual([r.id, c.id].sort());

  await sheet.toggleBlock(c);
  await expect.poll(async () => (await sheet.selection()).sort()).toEqual([r.id]);

  // And the only selected block can be taken out too, leaving nothing selected.
  await sheet.toggleBlock(r);
  await expect.poll(async () => (await sheet.selection()).sort()).toEqual([]);
});
