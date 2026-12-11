import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
/**
 * A capture that ends before the run is drawn only as far as it goes (#108).
 *
 * A file source holding 0 to 1 ms, shifted by 0.5 ms, drives a gain in a 3 ms run. Past 1.5 ms
 * the source holds its last value: right for the solver, and not a measurement. The engine
 * reports that span in the `.gsim_samples` footer (general-simulator 0.18.0), and this checks
 * the chart a person looks at: the measured trace stops at 1.5 ms, and the gain it drives --
 * which was simulated -- runs to 3 ms.
 *
 * The capture has two columns, so the source has two outputs, `scope` and `scope_vb` (#466).
 * The second is named after neither the block nor the footer's entry, and is found only through
 * the compile's map, which has carried every output since gsim-core#240: both must be drawn as
 * measurements and both must stop at 1.5 ms.
 *
 * The sheet is written at run time because the capture's path has to be absolute: a file
 * source resolves its path from the directory the run happens in, which is a temporary one.
 */
import { launchVSCode } from "./vscode.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const S = process.env.S ?? "/tmp/gsim-ui";
const REPO = process.env.REPO ?? join(HERE, "..", "..");
const OUT = process.env.OUT ?? join(S, "capture-window");
const SOLVER = process.env.SOLVER;
if (!SOLVER || !existsSync(SOLVER)) {
  console.log(
    "SOLVER is unset or missing — set it to a general-simulator binary (0.18.0 or later)",
  );
  process.exit(2);
}

mkdirSync(join(OUT, "shots"), { recursive: true });
mkdirSync(join(S, "ws"), { recursive: true });
mkdirSync(join(S, "udd-pw", "User"), { recursive: true });

writeFileSync(
  join(S, "udd-pw", "User", "settings.json"),
  JSON.stringify(
    {
      "workbench.startupEditor": "none",
      "workbench.editorAssociations": { "*.gsim_sch": "omniSchematics.schematic" },
      "chat.commandCenter.enabled": false,
      "telemetry.telemetryLevel": "off",
      "update.mode": "none",
      "security.workspace.trust.enabled": false,
      "window.restoreWindows": "none",
      "extensions.ignoreRecommendations": true,
      "omniSchematics.generalSimulatorPath": SOLVER,
    },
    null,
    2,
  ),
);

const capture = join(S, "ws", "capture-window.csv");
writeFileSync(capture, "t,va,vb\n0,0,3\n0.0005,1,2\n0.001,2,1\n");
const block = (id, type, position, params) => ({
  id,
  type,
  paradigm: "signal-flow",
  domain: "signal",
  fidelity: "ideal",
  position,
  rotation: 0,
  mirror: "none",
  params,
  ic: {},
});
const doc = join(S, "ws", "capture-window.gsim_sch");
writeFileSync(
  doc,
  JSON.stringify(
    {
      schema_version: 2,
      model: {
        id: "capture-window",
        name: "capture-window",
        grid: 10,
        params: [],
        blocks: [
          block("scope", "source.file", [100, 100], {
            path: capture,
            after: "hold",
            tshift: "0.0005",
            output_names: ["va", "vb"],
          }),
          block("k", "control.gain", [300, 100], { k: 2 }),
        ],
        wires: [
          {
            id: "w1",
            from: { block: "scope", port: "out0" },
            to: { block: "k", port: "in" },
            waypoints: [],
            pinned: false,
            net: null,
            kind: "signal",
          },
        ],
        lines: [],
        nets: [],
        simulation: {
          default_analysis: "tran",
          analyses: [{ id: "tran", type: "TRAN", t_start: 0, t_end: 0.003, t_step: 1e-5 }],
        },
        metadata: {},
        subckt_defs: [],
      },
    },
    null,
    2,
  ),
);

const steps = [];
const step = async (name, fn) => {
  try {
    const detail = await fn();
    steps.push({ name, ok: true, detail: detail ?? "" });
    console.log(`  ok    ${name}${detail ? ` — ${detail}` : ""}`);
  } catch (e) {
    steps.push({ name, ok: false, detail: String(e.message).slice(0, 300) });
    console.log(`  FAIL  ${name} — ${String(e.message).slice(0, 300)}`);
  }
};

const { app, win } = await launchVSCode({ S, REPO, file: doc });
await win.waitForTimeout(7000);

let canvas = null;
for (const f of win.frames()) {
  if (!(f.url() || "").includes("vscode-webview")) continue;
  const yes = await f
    .evaluate(() => !!document.querySelector('[data-testid="canvas-surface"]'))
    .catch(() => false);
  if (yes) canvas = f;
}
if (!canvas) throw new Error("the canvas never rendered");

await step("pressing Run starts the solver", async () => {
  await canvas.getByRole("button", { name: /^Run$/i }).first().click({ timeout: 10000 });
  return "clicked";
});

/**
 * Each series of every chart: its label, its dash, and the x of its first and last drawn point.
 *
 * The charts live in the Waveforms editor, which is a webview of its own, so every webview frame
 * is asked rather than the canvas's.
 */
const readCharts = async () => {
  const all = [];
  for (const f of win.frames()) {
    if (!(f.url() || "").includes("vscode-webview")) continue;
    all.push(...(await chartsIn(f).catch(() => [])));
  }
  return all;
};
const chartsIn = (frame) =>
  frame.evaluate(() => {
    const charts = globalThis.__gensim_charts;
    if (!charts) return [];
    const out = [];
    for (const chart of charts.values()) {
      const xs = chart.data[0] ?? [];
      chart.series.forEach((series, i) => {
        if (i === 0) return;
        const ys = chart.data[i] ?? [];
        let firstDrawn = null;
        let lastDrawn = null;
        for (let j = 0; j < ys.length; j++) {
          if (ys[j] == null) continue;
          if (firstDrawn === null) firstDrawn = xs[j];
          lastDrawn = xs[j];
        }
        out.push({
          label: String(series.label ?? ""),
          dash: series.dash ?? null,
          points: ys.length,
          firstDrawn,
          lastDrawn,
          lastX: xs[xs.length - 1] ?? null,
        });
      });
    }
    return out;
  });

let series = [];
await step("the run is plotted", async () => {
  const deadline = Date.now() + 120000;
  while (Date.now() < deadline) {
    series = await readCharts().catch(() => []);
    if (series.some((s) => /scope/.test(s.label)) && series.some((s) => /^k\b/.test(s.label))) {
      return series.map((s) => s.label).join(", ");
    }
    await win.waitForTimeout(2000);
  }
  throw new Error(`no chart showed scope and k: ${JSON.stringify(series)}`);
});
await win.waitForTimeout(1500);
series = await readCharts();
await win.screenshot({ path: join(OUT, "shots", "capture-window.png") });

const captures = () => series.filter((s) => /^scope/.test(s.label));

await step("both of the capture's outputs are drawn as measurements", async () => {
  const found = captures();
  if (found.length !== 2) throw new Error(`expected two capture traces: ${JSON.stringify(found)}`);
  for (const scope of found) {
    if (!/measured/.test(scope.label)) throw new Error(`"${scope.label}" is not labelled measured`);
    if (!scope.dash) throw new Error(`"${scope.label}" is drawn solid`);
  }
  return found.map((s) => `"${s.label}"`).join(", ");
});

await step("each spans 0.5 ms to 1.5 ms and stops there", async () => {
  const near = (a, b) => Math.abs(a - b) <= 5e-5;
  const spans = [];
  for (const scope of captures()) {
    if (!near(scope.firstDrawn, 0.0005) || !near(scope.lastDrawn, 0.0015)) {
      throw new Error(
        `"${scope.label}" is drawn from ${scope.firstDrawn} to ${scope.lastDrawn} of a run to ${scope.lastX}`,
      );
    }
    spans.push(`${scope.label}: ${scope.firstDrawn}–${scope.lastDrawn} s`);
  }
  return `${spans.join("; ")} of a run to ${captures()[0]?.lastX} s`;
});

await step("the simulated trace it drives runs to the end", async () => {
  const k = series.find((s) => /^k\b/.test(s.label));
  if (Math.abs(k.lastDrawn - 0.003) > 5e-5) throw new Error(`k stops at ${k.lastDrawn}`);
  if (k.dash) throw new Error("the simulated trace is dashed");
  return `drawn to ${k.lastDrawn} s, solid`;
});

const passed = steps.filter((s) => s.ok).length;
writeFileSync(
  join(OUT, "capture-window.json"),
  JSON.stringify({ total: steps.length, passed, steps, series }, null, 2),
);
console.log(`PASS ${passed}/${steps.length}`);
await app.close().catch(() => {});
process.exit(passed === steps.length ? 0 : 1);
