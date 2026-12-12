/**
 * #492, by mouse and keyboard: the Simulation editor's Measurements panel and its text view stay
 * in step both ways. Add a row in the panel and see its line in the text; delete the line in the
 * text and see the row go; type a bad line and read gsim-core's message and column.
 *
 * The browser harness has no solver, so the result in a row after a run is the VS Code
 * integration suite's ("a run's results show in the Measurements panel's rows").
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures/build";

const ROOT = resolve(__dirname, "..", "..");

async function loadBuck(page: Page) {
  const doc = JSON.parse(readFileSync(join(ROOT, "examples", "buck_converter.gsim_sch"), "utf8"));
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

test("e2e #492: a measurement added in the panel is in the text, and deleted in the text leaves the panel", async ({
  appPage,
}) => {
  await loadBuck(appPage);
  await appPage.getByRole("button", { name: "Simulation", exact: true }).click();
  await appPage.getByRole("tab", { name: "Measurements" }).click();

  const text = appPage.getByLabel("Measurements as text");
  const rows = appPage.locator(".measurements-row");
  await expect(rows).toHaveCount(0);

  // Add in the panel, and pick the signal from the sheet's own list.
  await appPage.getByRole("button", { name: "Add measurement" }).click();
  await expect(rows).toHaveCount(1);
  // The signal is picked from a dropdown of what the sheet produces, narrowed by typing.
  const signal = appPage.getByLabel("m1 out", { exact: true });
  await signal.fill("");
  await signal.click();
  const list = appPage.getByLabel("m1 out signals");
  await expect(list).toBeVisible();
  await expect(list.getByRole("button", { name: "I(l1)" })).toBeVisible();
  // Every element current is a produced signal since gsim-core 0.20.0 (#291), the capacitor's too.
  await expect(list.getByRole("button", { name: "I(cout)" })).toBeVisible();
  await signal.pressSequentially("n_cout");
  await expect(list.getByRole("button")).toHaveText(["V(n_cout_p)"]);
  await list.getByRole("button", { name: "V(n_cout_p)" }).click();
  await expect(signal).toHaveValue("V(n_cout_p)");
  await appPage.getByLabel("m1 from").fill("4m");
  await appPage.getByLabel("m1 to").fill("5m");
  await expect(text).toHaveValue("m1 type=avg out=V(n_cout_p) from=4m to=5m");

  // A second one typed in the text becomes a row.
  await text.click();
  await appPage.keyboard.press("Control+End");
  await appPage.keyboard.type("\nil_max type=max out=I(l1)");
  await expect(rows).toHaveCount(2);
  await expect(appPage.locator('[data-measurement="il_max"]')).toBeVisible();

  // A bad line: gsim-core's message and column, and both rows stay.
  await appPage.keyboard.type("\nbad type=bogus");
  await expect(appPage.getByRole("alert")).toContainText("Line 3, column 10");
  await expect(appPage.getByRole("alert")).toContainText("has type 'bogus'");
  await expect(rows).toHaveCount(2);

  // Delete lines in the text: the bad one, then m1's. Its row goes.
  await text.fill("il_max type=max out=I(l1)");
  await expect(appPage.getByRole("alert")).toHaveCount(0);
  await expect(rows).toHaveCount(1);
  await expect(appPage.locator('[data-measurement="m1"]')).toHaveCount(0);
  await expect(appPage.locator('[data-measurement="il_max"]')).toBeVisible();
});
