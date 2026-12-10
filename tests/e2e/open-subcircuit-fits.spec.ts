/**
 * #426: opening a subcircuit instance frames its body.
 *
 * Entering a level kept the viewport the parent left, and the canvas's fit framed the top sheet's
 * bounds wherever the user was. The body of `subckt.gsim_sch`'s `X2` opened at the top-left corner,
 * half under the breadcrumb, with its top edge cut off. This opens it the way a user does, by a
 * double-click, and checks that every body block is drawn whole inside the canvas and below the
 * breadcrumb, and that going back up frames the top sheet again.
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures/build";

const SHEET = join(
  resolve(__dirname, "..", ".."),
  "tests",
  "fixtures",
  "gsim_sch",
  "subckt.gsim_sch",
);

/**
 * Each drawn block's id, whether its box lies whole inside the canvas and below the breadcrumb,
 * and whether the blocks together are framed: their union's centre within the middle third of the
 * canvas. The unframed body sat in the top-left corner, which the containment check alone misses
 * at some window sizes.
 */
const layout = (page: Page) =>
  page.evaluate(() => {
    const canvas = document
      .querySelector('[data-testid="canvas-surface"]')
      ?.getBoundingClientRect();
    const crumb = document.querySelector(".breadcrumb-nav");
    const top = Math.max(canvas?.top ?? 0, crumb?.getBoundingClientRect().bottom ?? 0);
    const boxes = [...document.querySelectorAll(".react-flow__node [data-block-id]")].map(
      (node) => ({
        id: node.getAttribute("data-block-id"),
        box: node.getBoundingClientRect(),
      }),
    );
    if (!canvas || boxes.length === 0) return { ids: [], inside: false, framed: false };
    const inside = boxes.every(
      ({ box }) =>
        box.left >= canvas.left &&
        box.right <= canvas.right &&
        box.top >= top &&
        box.bottom <= canvas.bottom,
    );
    const left = Math.min(...boxes.map(({ box }) => box.left));
    const right = Math.max(...boxes.map(({ box }) => box.right));
    const upper = Math.min(...boxes.map(({ box }) => box.top));
    const lower = Math.max(...boxes.map(({ box }) => box.bottom));
    const cx = (left + right) / 2 - (canvas.left + canvas.width / 2);
    const cy = (upper + lower) / 2 - (canvas.top + canvas.height / 2);
    const framed = Math.abs(cx) < canvas.width / 6 && Math.abs(cy) < canvas.height / 6;
    return { ids: boxes.map((b) => b.id).sort(), inside, framed };
  });

test("e2e #426: opening a subcircuit frames its body, and going back frames the sheet", async ({
  appPage,
}) => {
  const doc = JSON.parse(readFileSync(SHEET, "utf8"));
  await appPage.waitForFunction(
    () =>
      typeof (globalThis as { __gensim_load_document?: unknown }).__gensim_load_document ===
      "function",
  );
  await appPage.evaluate((d) => {
    (
      globalThis as unknown as { __gensim_load_document: (d: unknown) => void }
    ).__gensim_load_document(d);
  }, doc);

  await appPage.locator('[data-block-id="X2"]').first().dblclick();
  await expect.poll(async () => (await layout(appPage)).ids).toEqual(["Cout", "Rin"]);
  await expect
    .poll(async () => {
      const { inside, framed } = await layout(appPage);
      return { inside, framed };
    })
    .toEqual({ inside: true, framed: true });
  // The body's one wire is routed, not drawn as the red path of a rejected route.
  expect(await appPage.locator(".wire-edge.is-invalid").count()).toBe(0);

  await appPage.getByRole("button", { name: "Root" }).click();
  await expect.poll(async () => (await layout(appPage)).ids).toContain("X2");
  await expect.poll(async () => (await layout(appPage)).inside).toBe(true);
});
