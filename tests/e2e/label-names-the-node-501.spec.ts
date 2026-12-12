/**
 * #501: the Label tool names the node.
 *
 * It used to write `wire.label`, a caption the compiler never reads, so a wire labelled `vout`
 * still compiled to a generated node name. The run's column for that node -- `V(vout)` -- is
 * checked in the VS Code integration suite, where a solver runs; the browser has none. Here: the
 * gesture, by mouse, and the netlist it compiles to.
 */

import type { Page } from "@playwright/test";
import { type BlockHandle, SchematicPage } from "./actions/schematic";
import { expect, test } from "./fixtures/build";

/** The middle of a wire's drawn path, in page pixels: where a person clicks it. */
async function wireMiddle(page: Page, wireId: string): Promise<{ x: number; y: number }> {
  return page.evaluate((id) => {
    const edge =
      document.querySelector(`[data-testid="rf__edge-${id}"]`) ??
      document.querySelector(`.react-flow__edge[data-id="${id}"]`);
    const path = edge?.querySelector("path.wire-edge__hit") as SVGPathElement | null;
    if (!path) throw new Error(`no drawn path for wire ${id}`);
    const length = path.getTotalLength();
    const point = path.getPointAtLength(length / 2);
    const matrix = path.getScreenCTM();
    if (!matrix) throw new Error("the wire has no screen transform");
    return {
      x: point.x * matrix.a + point.y * matrix.c + matrix.e,
      y: point.x * matrix.b + point.y * matrix.d + matrix.f,
    };
  }, wireId);
}

async function labelWire(sheet: SchematicPage, wireId: string, name: string): Promise<void> {
  const page = sheet.page;
  await sheet.probe.click(page.getByRole("button", { name: "Label", exact: true }));
  await sheet.probe.click(await wireMiddle(page, wireId));
  const input = page.locator("foreignObject input");
  await expect(input).toBeVisible();
  await input.fill(name);
  await sheet.probe.press("Enter");
  await sheet.probe.click(page.getByRole("button", { name: "Select", exact: true }));
}

async function divider(sheet: SchematicPage) {
  const source = await sheet.add("source.voltage.dc", 0.15, 0.45);
  const r1 = await sheet.add("passive.resistor", 0.45, 0.25);
  const r2 = await sheet.add("passive.resistor", 0.75, 0.45);
  const ground = await sheet.add("routing.ground", 0.45, 0.8);
  await sheet.closeInspector();
  const top = await sheet.wire({ block: source, port: "p" }, { block: r1, port: "p" });
  const mid = await sheet.wire({ block: r1, port: "n" }, { block: r2, port: "p" });
  await sheet.wire({ block: r2, port: "n" }, { block: ground, port: "gnd" });
  await sheet.wire({ block: source, port: "n" }, { block: ground, port: "gnd" });
  return { source, r1, r2, ground, top, mid } as {
    r1: BlockHandle;
    r2: BlockHandle;
    top: { id: string };
    mid: { id: string };
  };
}

test("a wire named with the Label tool names its node in the netlist", async ({ appPage }) => {
  const sheet = new SchematicPage(appPage);
  const { mid } = await divider(sheet);

  await labelWire(sheet, mid.id, "vmid");

  const { text, errors } = await sheet.netlist();
  expect(errors).toEqual([]);
  expect(text, "both resistors meet at the named node").toMatch(/\bvmid\b/);
  expect(text.match(/\bvmid\b/g)?.length).toBeGreaterThanOrEqual(2);
});

test("a second node cannot take the same name", async ({ appPage }) => {
  const sheet = new SchematicPage(appPage);
  const { top, mid } = await divider(sheet);

  await labelWire(sheet, mid.id, "vmid");
  await labelWire(sheet, top.id, "vmid");

  await expect(appPage.getByText(/Another node is already named "vmid"/)).toBeVisible();
  const model = (await sheet.document()) as unknown as {
    wires: Array<{ id: string; net: string | null }>;
  };
  expect(model.wires.find((wire) => wire.id === top.id)?.net ?? null).toBeNull();
});
