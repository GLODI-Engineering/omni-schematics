/**
 * #502: the Voltage and Current probe tools, by mouse.
 *
 * The browser has no solver, so this is the sheet's half: the toolbar tools, a click on a wire and
 * on a part placing a probe each, the tool staying armed between clicks, Esc putting it down, and
 * a probe placed before any run saying it is remembered. That a probe's trace lands on the
 * selected axes after a run is checked in the VS Code integration suite, where a solver runs.
 */

import type { Page } from "@playwright/test";
import { type BlockHandle, SchematicPage } from "./actions/schematic";
import { expect, test } from "./fixtures/build";

/** The middle of a wire's drawn path, in page pixels: where a person clicks it. */
async function wireMiddle(page: Page, wireId: string): Promise<{ x: number; y: number }> {
  return page.evaluate((id) => {
    const path = document.querySelector(
      `g.wire-edge[data-wire-id="${id}"] path.wire-edge__hit`,
    ) as SVGPathElement | null;
    if (!path) throw new Error(`no drawn path for wire ${id}`);
    const point = path.getPointAtLength(path.getTotalLength() / 2);
    const matrix = path.getScreenCTM();
    if (!matrix) throw new Error("the wire has no screen transform");
    return {
      x: point.x * matrix.a + point.y * matrix.c + matrix.e,
      y: point.x * matrix.b + point.y * matrix.d + matrix.f,
    };
  }, wireId);
}

async function blockMiddle(page: Page, block: BlockHandle): Promise<{ x: number; y: number }> {
  const box = await page.locator(`.react-flow__node[data-id="${block.id}"]`).boundingBox();
  if (!box) throw new Error(`no drawn block ${block.id}`);
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

test("the probe tools place probes by click, stay armed, and Esc puts them down", async ({
  appPage,
}) => {
  const sheet = new SchematicPage(appPage);
  const source = await sheet.add("source.voltage.dc", 0.15, 0.45);
  const r1 = await sheet.add("passive.resistor", 0.45, 0.25);
  const r2 = await sheet.add("passive.resistor", 0.75, 0.45);
  const ground = await sheet.add("routing.ground", 0.45, 0.8);
  await sheet.closeInspector();
  await sheet.wire({ block: source, port: "p" }, { block: r1, port: "p" });
  const mid = await sheet.wire({ block: r1, port: "n" }, { block: r2, port: "p" });
  await sheet.wire({ block: r2, port: "n" }, { block: ground, port: "gnd" });
  await sheet.wire({ block: source, port: "n" }, { block: ground, port: "gnd" });

  // The tools are on the toolbar at this width, not behind the overflow menu.
  const voltage = appPage.getByRole("button", { name: "Voltage probe", exact: true });
  const current = appPage.getByRole("button", { name: "Current probe", exact: true });
  await expect(voltage).toBeVisible();
  await expect(current).toBeVisible();
  await expect(appPage.getByRole("button", { name: "Label", exact: true })).toBeVisible();

  await sheet.probe.click(voltage);
  await expect(appPage.getByTestId("canvas-surface")).toHaveAttribute(
    "data-canvas-tool",
    "probe-v",
  );
  await sheet.probe.click(await wireMiddle(appPage, mid.id));
  // No run yet: the probe is kept, and says when it will plot.
  await expect(
    appPage.getByText(/remembered\. It is plotted when the next run finishes/),
  ).toBeVisible();
  await expect(appPage.locator(".probe-label--v")).toHaveText("V(R1.n)");
  // Still armed after the click.
  await expect(appPage.getByTestId("canvas-surface")).toHaveAttribute(
    "data-canvas-tool",
    "probe-v",
  );

  await sheet.probe.click(current);
  await sheet.probe.click(await blockMiddle(appPage, r1));
  await expect(appPage.locator(".probe-label--i")).toHaveText("I(R1)");

  await sheet.probe.press("Escape");
  await expect(appPage.getByTestId("canvas-surface")).toHaveAttribute("data-canvas-tool", "select");

  // Both probes are in the document, anchored to what was clicked.
  const model = (await sheet.document()) as unknown as {
    metadata?: { probes?: Array<{ kind: string; wires?: string[]; blockId?: string }> };
  };
  const probes = model.metadata?.probes ?? [];
  expect(probes.map((probe) => probe.kind)).toEqual(["V", "I"]);
  expect(probes[0]?.wires).toEqual([mid.id]);
  expect(probes[1]?.blockId).toBe(r1.id);
});
