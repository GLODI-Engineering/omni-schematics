/**
 * #530: `↔ all` fits time and then the plot stops changing.
 *
 * The owner plotted `I(l1)`, `I(vin)` and `V(n_cout_p)` on one axes (two units, so two spines),
 * pressed `↔ all`, and the plot re-rendered in a loop for minutes. Counted through the harness
 * door `Axes.tsx` keeps (`__gensim_charts`): the chart instance, which a re-init replaces, and
 * its draws, which a store <-> uPlot bounce repeats.
 */

import { expect, test } from "./fixtures/build";

type AppPage = Parameters<Parameters<typeof test>[1]>[0]["appPage"];

async function loadBuckLike(page: AppPage) {
  await page.evaluate(() => {
    const x: number[] = [];
    const il: number[] = [];
    const iin: number[] = [];
    const vout: number[] = [];
    // 5 ms at 1 µs: a ringing current and an output rising to ~19 V.
    for (let k = 0; k <= 5000; k++) {
      const t = k * 1e-6;
      x.push(t);
      il.push(4 + 2 * Math.sin(2 * Math.PI * 100e3 * t) * Math.exp(-t / 1e-3));
      iin.push(il[k] * 0.4);
      vout.push(19 * (1 - Math.exp(-t / 5e-4)));
    }
    (window as never as { __gensim_load_waveform: (d: unknown) => void }).__gensim_load_waveform({
      simId: "run-530",
      signals: [
        { name: "I(l1)", unit: "A", quantity: "current", x, y: il },
        { name: "I(vin)", unit: "A", quantity: "current", x, y: iin },
        { name: "V(n_cout_p)", unit: "V", quantity: "voltage", x, y: vout },
      ],
      figures: [
        {
          name: "Simulation",
          rows: 1,
          cols: 1,
          axes: [{ row: 0, col: 0, signals: ["I(l1)", "I(vin)", "V(n_cout_p)"] }],
        },
      ],
    });
  });
  await page.waitForTimeout(1500);
}

/** Instances and draws over `ms`, with a draw counter hooked into whatever chart is live. */
async function activity(page: AppPage, ms: number) {
  return page.evaluate(async (window_ms) => {
    type Chart = { hooks: Record<string, Array<() => void>> };
    const charts = () =>
      (globalThis as { __gensim_charts?: Map<string, Chart> }).__gensim_charts ?? new Map();
    const seen = new Set<Chart>();
    let draws = 0;
    const hook = (chart: Chart) => {
      if (seen.has(chart)) return;
      seen.add(chart);
      chart.hooks.draw = chart.hooks.draw ?? [];
      chart.hooks.draw.push(() => {
        draws += 1;
      });
    };
    const end = performance.now() + window_ms;
    while (performance.now() < end) {
      for (const chart of charts().values()) hook(chart);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    return { instances: seen.size, draws };
  }, ms);
}

test.describe("fitting settles (#530)", () => {
  test("↔ all fits time to the run, then the chart stops redrawing", async ({ appPage }) => {
    await loadBuckLike(appPage);
    await appPage.getByRole("button", { name: "Fit all axes horizontally" }).click();
    // Let the fit itself land, then watch.
    await appPage.waitForTimeout(500);
    const quiet = await activity(appPage, 1500);
    expect(quiet, "one chart, and no redraw once the fit has landed").toEqual({
      instances: 1,
      draws: 0,
    });
    const scale = await appPage.evaluate(() => {
      const chart = [
        ...((
          globalThis as {
            __gensim_charts?: Map<string, { scales: Record<string, { min: number; max: number }> }>;
          }
        ).__gensim_charts?.values() ?? []),
      ][0];
      return chart ? [chart.scales.x.min, chart.scales.x.max] : null;
    });
    expect(scale?.[0]).toBeCloseTo(0, 9);
    expect(scale?.[1]).toBeCloseTo(5e-3, 9);
  });
});
