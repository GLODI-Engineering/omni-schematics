/**
 * #533: the measurement strip measures what the plot shows.
 *
 * The owner zoomed into the steady state of `I(l1)` and expected the strip's numbers to follow;
 * they were the whole run's, and the strip read "0 of 1 signal" with no values at all. Here the
 * zoom is a real drag across the chart, and each RMS the strip shows is checked against one
 * computed in the page from the same samples, over exactly the span the chart shows.
 */

import { expect, test } from "./fixtures/build";

type AppPage = Parameters<Parameters<typeof test>[1]>[0]["appPage"];

/** 1 ms at 50 ns: an inductor current with a start-up transient and a 100 kHz ripple. */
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
      simId: "run-533",
      signals: [{ name: "I(l1)", unit: "A", quantity: "current", x, y }],
      figures: [
        { name: "Simulation", rows: 1, cols: 1, axes: [{ row: 0, col: 0, signals: ["I(l1)"] }] },
      ],
    });
  });
  await page.waitForTimeout(1000);
}

/** The chart's x span, and the RMS of the loaded samples over exactly that span. */
async function viewAndReference(page: AppPage): Promise<{ span: [number, number]; rms: number }> {
  return page.evaluate(() => {
    type Chart = { scales: Record<string, { min: number; max: number }>; data: number[][] };
    const chart = [
      ...((globalThis as { __gensim_charts?: Map<string, Chart> }).__gensim_charts?.values() ?? []),
    ][0];
    if (!chart) throw new Error("no chart");
    const { min, max } = chart.scales.x;
    // Rebuilt rather than read from the chart, which holds a reduction of the samples.
    let sum = 0;
    let n = 0;
    for (let k = 0; k <= 20000; k++) {
      const t = k * 50e-9;
      if (t < min || t > max) continue;
      const phase = (t * 100e3) % 1;
      const ripple = phase < 0.4 ? phase / 0.4 - 0.5 : 0.5 - (phase - 0.4) / 0.6;
      const value = 4 * (1 - Math.exp(-t / 1e-4)) + 0.8 * ripple;
      sum += value * value;
      n += 1;
    }
    return { span: [min, max] as [number, number], rms: Math.sqrt(sum / n) };
  });
}

/** The strip's RMS for `I(l1)`, in amperes. */
async function stripRms(page: AppPage): Promise<number> {
  const table = page.locator(".measurements-bar__table");
  const headers = await table.locator("thead th").allTextContents();
  const column = headers.indexOf("RMS");
  const row = table.locator("tbody tr").filter({ hasText: "I(l1)" });
  const text = (await row.locator("th, td").nth(column).textContent()) ?? "";
  const match = /(-?[\d.]+)\s*(m?)A/.exec(text);
  if (!match) throw new Error(`no RMS in "${text}"`);
  return Number(match[1]) * (match[2] === "m" ? 1e-3 : 1);
}

/** Drag across the plot from fraction `a` to fraction `b` of its width: uPlot's zoom gesture. */
async function dragZoom(page: AppPage, a: number, b: number) {
  const over = page.locator(".u-over").first();
  const box = await over.boundingBox();
  if (!box) throw new Error("no plot area");
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width * a, y);
  await page.mouse.down();
  await page.mouse.move(box.x + (box.width * (a + b)) / 2, y, { steps: 5 });
  await page.mouse.move(box.x + box.width * b, y, { steps: 5 });
  await page.mouse.up();
}

/** Wait until the strip's RMS matches `reference` to the four figures it prints. */
async function expectRms(page: AppPage, reference: number) {
  await expect
    .poll(async () => Math.abs((await stripRms(page)) - reference) / reference, { timeout: 5000 })
    .toBeLessThan(1.5e-3);
}

test.describe("measurements follow the view (#533)", () => {
  test("the strip measures the zoomed span, follows a second zoom, and Full is the run", async ({
    appPage,
  }) => {
    await loadInductorCurrent(appPage);

    // Measured without asking: every plotted trace, with values, in View by default.
    await expect(appPage.getByRole("button", { name: "View", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(appPage.locator(".measurements-bar__table tbody tr")).toHaveCount(1);
    const whole = await viewAndReference(appPage);
    await expectRms(appPage, whole.rms);

    // Zoom into the steady state: the last 2% of the run is two ripple periods.
    await dragZoom(appPage, 0.9, 0.92);
    const first = await viewAndReference(appPage);
    expect(first.span[1] - first.span[0]).toBeLessThan(5e-5);
    await expectRms(appPage, first.rms);
    await expect(appPage.getByTestId("measurement-span")).toContainText("View");
    await expect(appPage.getByTestId("measurement-span")).toContainText("µs");

    // Zoom again, inside the first: the numbers follow.
    await dragZoom(appPage, 0.1, 0.6);
    const second = await viewAndReference(appPage);
    expect(second.span[1] - second.span[0]).toBeLessThan(first.span[1] - first.span[0]);
    await expectRms(appPage, second.rms);

    // Full: the whole run's value, whatever is on screen.
    await appPage.getByRole("button", { name: "Full", exact: true }).click();
    await expectRms(appPage, whole.rms);
    await expect(appPage.getByTestId("measurement-span")).toContainText("Full run");
  });
});
