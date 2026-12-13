/**
 * #528 and #535: the waveform viewer's plot toolbar, and exporting a figure from it or from a
 * right-click, by mouse and by real downloads.
 */

import { readFileSync } from "node:fs";

import { expect, test } from "./fixtures/build";

type AppPage = Parameters<Parameters<typeof test>[1]>[0]["appPage"];

/** 1 ms at 50 ns of an inductor current: a start-up and a 100 kHz ripple. */
async function loadInductorCurrent(page: AppPage) {
  await page.evaluate(() => {
    const x: number[] = [];
    const y: number[] = [];
    for (let k = 0; k <= 20000; k++) {
      const t = k * 50e-9;
      const phase = (t * 100e3) % 1;
      const ripple = phase < 0.4 ? phase / 0.4 - 0.5 : 0.5 - (phase - 0.4) / 0.6;
      x.push(t);
      y.push(4 * (1 - Math.exp(-t / 1e-4)) + 0.8 * ripple);
    }
    (window as never as { __gensim_load_waveform: (d: unknown) => void }).__gensim_load_waveform({
      simId: "run-528",
      signals: [{ name: "I(l1)", unit: "A", quantity: "current", x, y }],
      figures: [{ name: "Buck", rows: 1, cols: 1, axes: [{ row: 0, col: 0, signals: ["I(l1)"] }] }],
    });
  });
  await expect(page.getByRole("toolbar", { name: "Plot toolbar" })).toBeVisible();
  await page.waitForTimeout(800);
}

/** The chart's time span. */
async function span(page: AppPage): Promise<[number, number]> {
  return page.evaluate(() => {
    type Chart = { scales: Record<string, { min: number; max: number }> };
    const chart = [
      ...((globalThis as { __gensim_charts?: Map<string, Chart> }).__gensim_charts?.values() ?? []),
    ][0];
    if (!chart) throw new Error("no chart");
    return [chart.scales.x.min, chart.scales.x.max] as [number, number];
  });
}

async function plotBox(page: AppPage) {
  const box = await page.locator(".u-over").first().boundingBox();
  if (!box) throw new Error("no plot area");
  return box;
}

const FULL: [number, number] = [0, 1e-3];

function expectSpan(actual: [number, number], expected: [number, number], digits = 9) {
  expect(actual[0]).toBeCloseTo(expected[0], digits);
  expect(actual[1]).toBeCloseTo(expected[1], digits);
}

test("the plot toolbar: wheel out and in, the buttons, a zoom box, Home, Back and Forward (#528)", async ({
  appPage,
}) => {
  await loadInductorCurrent(appPage);
  const toolbar = appPage.getByRole("toolbar", { name: "Plot toolbar" });

  // Every button: a 24 px icon on a target of at least 32 px, named with its key.
  const sizes = await toolbar.locator("button").evaluateAll((buttons) =>
    buttons.map((button) => {
      const icon = button.querySelector("svg")?.getBoundingClientRect();
      const own = button.getBoundingClientRect();
      return {
        name: button.getAttribute("aria-label"),
        title: button.getAttribute("title"),
        icon: [icon?.width ?? 0, icon?.height ?? 0],
        target: [own.width, own.height],
      };
    }),
  );
  expect(sizes.length).toBeGreaterThanOrEqual(14);
  for (const size of sizes) {
    expect(size.icon, `${size.name}'s icon`).toEqual([24, 24]);
    expect(Math.min(...size.target), `${size.name}'s target`).toBeGreaterThanOrEqual(32);
    expect(size.title, `${size.name} has a tooltip`).toBeTruthy();
  }

  await appPage.getByRole("button", { name: /^Home/ }).click();
  expectSpan(await span(appPage), FULL);

  // Zoom in, then out by the wheel past the whole run: it stops at the run, and the wheel and
  // the buttons zoom back in from there.
  const box = await plotBox(appPage);
  await appPage.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let i = 0; i < 4; i++) await appPage.mouse.wheel(0, -200);
  await appPage.waitForTimeout(200);
  const wheeledIn = await span(appPage);
  expect(wheeledIn[1] - wheeledIn[0]).toBeLessThan(0.9e-3);
  for (let i = 0; i < 12; i++) await appPage.mouse.wheel(0, 300);
  await appPage.waitForTimeout(200);
  expectSpan(await span(appPage), FULL);
  for (let i = 0; i < 3; i++) await appPage.mouse.wheel(0, -200);
  await appPage.waitForTimeout(200);
  const again = await span(appPage);
  expect(again[1] - again[0], "the wheel zooms in from the full run").toBeLessThan(0.95e-3);

  await appPage.getByRole("button", { name: /^Home/ }).click();
  await appPage.getByRole("button", { name: "Zoom in", exact: true }).click();
  await appPage.waitForTimeout(150);
  const buttoned = await span(appPage);
  expect(buttoned[1] - buttoned[0]).toBeCloseTo(0.5e-3, 9);

  // A box from a quarter to a half of the plot's width, drawn across its whole height.
  await appPage.waitForTimeout(500);
  const plot = await plotBox(appPage);
  await appPage.mouse.move(plot.x + plot.width * 0.25, plot.y + 5);
  await appPage.mouse.down();
  await appPage.mouse.move(plot.x + plot.width * 0.4, plot.y + plot.height * 0.5, { steps: 4 });
  await appPage.mouse.move(plot.x + plot.width * 0.5, plot.y + plot.height - 5, { steps: 4 });
  await appPage.mouse.up();
  await appPage.waitForTimeout(500);
  const boxed = await span(appPage);
  expect(boxed[1] - boxed[0]).toBeLessThan(0.2e-3);
  expect(boxed[0]).toBeGreaterThan(buttoned[0]);

  await appPage.getByRole("button", { name: /^Home/ }).click();
  await appPage.waitForTimeout(500);
  expectSpan(await span(appPage), FULL);

  // Back walks the views just taken, newest first; Forward returns.
  await appPage.getByRole("button", { name: "Back", exact: true }).click();
  await appPage.waitForTimeout(150);
  expectSpan(await span(appPage), boxed);
  await appPage.waitForTimeout(700);
  await appPage.getByRole("button", { name: "Back", exact: true }).click();
  await appPage.waitForTimeout(150);
  expectSpan(await span(appPage), buttoned);
  await appPage.waitForTimeout(700);
  await appPage.getByRole("button", { name: "Forward", exact: true }).click();
  await appPage.waitForTimeout(150);
  expectSpan(await span(appPage), boxed);

  // The keys, once the viewer has the focus: H is Home.
  await appPage.mouse.click(plot.x + plot.width / 2, plot.y + plot.height / 2);
  await appPage.keyboard.press("h");
  await appPage.waitForTimeout(150);
  expectSpan(await span(appPage), FULL);

  // Cursors: A and B on the plot, the strip measures between them and gives Δt and 1/Δt.
  await appPage.getByRole("button", { name: "Cursors A and B", exact: true }).click();
  await expect(appPage.getByLabel("Cursor A", { exact: true })).toBeVisible();
  await expect(appPage.getByTestId("cursor-readout")).toContainText("Δt 333.3 µs");
  await expect(appPage.getByTestId("cursor-readout")).toContainText("1/Δt 3 kHz");
});

test("right-click a figure: PNG at 2x, SVG and PDF are saved and decode (#535)", async ({
  appPage,
}) => {
  await loadInductorCurrent(appPage);
  const plot = await plotBox(appPage);
  const size = await appPage.evaluate(() => {
    const grid = document.querySelector(".figure-manager .figure-grid")?.getBoundingClientRect();
    return { width: Math.round(grid?.width ?? 0), height: Math.round(grid?.height ?? 0) + 32 };
  });

  async function exportBy(name: RegExp | string): Promise<Buffer> {
    await appPage.mouse.click(plot.x + plot.width / 2, plot.y + plot.height / 2, {
      button: "right",
    });
    const menu = appPage.getByRole("menu", { name: "Export" });
    await expect(menu).toBeVisible();
    const [download] = await Promise.all([
      appPage.waitForEvent("download"),
      menu.getByRole("menuitem", { name }).click(),
    ]);
    const path = await download.path();
    if (!path) throw new Error("the download has no file");
    return readFileSync(path);
  }

  const png = await exportBy("Export figure as PNG at 2x");
  expect(png.subarray(1, 4).toString("latin1")).toBe("PNG");
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([size.width * 2, size.height * 2]);

  const svg = (await exportBy("Export figure as SVG")).toString("utf8");
  expect(svg).toContain("<svg");
  expect(svg).toMatch(/<polyline class="trace" data-signal="I\(l1\)"/);
  expect(svg).toContain(">Buck</text>");

  const pdf = (await exportBy("Export figure as PDF")).toString("latin1");
  expect(pdf.startsWith("%PDF")).toBe(true);
  expect(pdf.match(/\/Type \/Page\b(?!s)/g)).toHaveLength(1);

  const csv = (await exportBy("Export data as CSV: full run")).toString("utf8");
  expect(csv.split("\n")[0]).toBe("time (s),I(l1) (A)");
  expect(csv.trim().split("\n")).toHaveLength(20002);
});

test("the toolbar's Export button opens the same menu (#535)", async ({ appPage }) => {
  await loadInductorCurrent(appPage);
  await appPage.getByRole("button", { name: "Export", exact: true }).click();
  const menu = appPage.getByRole("menu", { name: "Export" });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "Export figure as SVG" })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "Copy figure to clipboard" })).toBeVisible();
  await appPage.keyboard.press("Escape");
  await expect(menu).toBeHidden();
});
