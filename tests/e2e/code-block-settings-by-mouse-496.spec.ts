/**
 * #496: a C Script block's parameters and its build step, reached by mouse alone.
 *
 * Before this, double-click opened the source file (never the parameter dialog), the right-click
 * menu held only "Change fidelity", the Inspector hid behind F8 and the build plan behind Ctrl+B,
 * which VS Code also binds to its sidebar. Nothing on screen said any of it existed. Every step
 * below is a click: no chord, no palette, no store call.
 */

import { SchematicPage } from "./actions/schematic";
import { expect, test } from "./fixtures/build";

test("a C Script's output_names and build step are reachable by mouse", async ({ appPage }) => {
  const sheet = new SchematicPage(appPage);
  const block = await sheet.add("extensibility.cscript", 0.4, 0.4);
  const node = appPage.locator(`[data-block-id="${block.id}"]`);

  // Right-click, "Parameters…": the dialog shows output_names.
  await sheet.probe.click(node, { button: "right" });
  await sheet.probe.click(appPage.getByRole("menuitem", { name: "Parameters…" }));
  const dialog = appPage.getByTestId("component-params-modal");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("Output names", { exact: true })).toBeVisible();
  await sheet.probe.click(appPage.getByRole("button", { name: "Close component parameters" }));
  await expect(dialog).toHaveCount(0);

  // The toolbar's Build Plan entry, then "Add a step".
  await sheet.probe.click(appPage.getByRole("button", { name: "Build Plan" }));
  await sheet.probe.click(appPage.getByRole("button", { name: "Add a step" }));
  await sheet.probe.click(appPage.getByRole("button", { name: "Close build plan drawer" }));

  // Right-click, "Build settings…": the Inspector opens on the block's build step.
  await sheet.probe.click(node, { button: "right" });
  await sheet.probe.click(appPage.getByRole("menuitem", { name: "Build settings…" }));
  const picker = appPage.getByRole("combobox", { name: `Build step for ${block.id}` });
  await expect(picker).toBeVisible();
  const step = await picker.locator("option").nth(1).getAttribute("value");
  expect(step, "the step just added must be offered").toBeTruthy();
  await picker.selectOption(step as string);
  await expect
    .poll(async () => {
      const model = (await sheet.document()) as unknown as {
        blocks: Array<{ id: string; build?: string }>;
      };
      return model.blocks.find((candidate) => candidate.id === block.id)?.build ?? null;
    })
    .toBe(step);
});

test("the Inspector has a visible toggle", async ({ appPage }) => {
  const sheet = new SchematicPage(appPage);
  await sheet.closeInspector();
  const toggle = appPage.getByRole("button", { name: "Inspector" });
  await sheet.probe.click(toggle);
  await expect(appPage.locator("aside.inspector-slot")).toBeVisible();
  await sheet.probe.click(toggle);
  await expect(appPage.locator("aside.inspector-slot")).toHaveCount(0);
});
