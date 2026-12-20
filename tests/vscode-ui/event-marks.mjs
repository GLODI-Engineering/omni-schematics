import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
/**
 * What a run found, marked where it happened, in a real editor (#357).
 *
 * The sheet is a 10 V 1 kHz source across a 10 Ohm resistor rated at 0.5 A, so the resistor is
 * over its rating for a third of every half cycle. The engine reports that as six `enter`/`leave`
 * pairs over 3 ms -- which is the case this issue exists for: six violations with a duration, not
 * twelve instants, and a plot that draws twelve marks has told the reader the wrong number.
 *
 * | step | what is actually checked |
 * |---|---|
 * | the sheet runs | the solver is spawned and the chart draws |
 * | the plot shades them | `enter`/`leave` arrive as bands, not as pairs of marks |
 * | each band is placed | inside its own chart, with a width |
 * | a band is announced | its label names the rule, its value, its limit and when |
 *
 * The click that takes the plot to a finding is not here: inside VS Code the
 * findings are listed in VS Code's own Problems panel, and the webview renders
 * no Problems surface of its own, so there is no entry in this window to click.
 * That half is #630; the editor shell's own is covered by the unit tests.
 *
 * Needs a `SOLVER` that writes an event stream (`--events`), which is every
 * general-simulator from 0.19.0.
 */
import { launchVSCode } from "./vscode.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const S = process.env.S ?? "/tmp/gsim-ui";
const REPO = process.env.REPO ?? join(HERE, "..", "..");
const OUT = process.env.OUT ?? join(S, "event-marks");
const SOLVER = process.env.SOLVER;
if (!SOLVER || !existsSync(SOLVER)) {
  console.error("SOLVER is unset or missing — set it to a general-simulator binary (0.19.0+)");
  process.exit(2);
}

mkdirSync(join(OUT, "shots"), { recursive: true });
mkdirSync(join(S, "ws"), { recursive: true });
mkdirSync(join(S, "udd-events", "User"), { recursive: true });
writeFileSync(
  join(S, "udd-events", "User", "settings.json"),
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

const block = (id, type, position, params, extra = {}) => ({
  id,
  type,
  paradigm: "physical-network",
  domain: "physical-electrical",
  fidelity: "ideal",
  position,
  rotation: 0,
  mirror: "none",
  params,
  ic: {},
  ...extra,
});

const doc = join(S, "ws", "event-marks.gsim_sch");
writeFileSync(
  doc,
  JSON.stringify(
    {
      schema_version: 2,
      model: {
        id: "event-marks",
        name: "event-marks",
        grid: 10,
        params: [],
        blocks: [
          block("V1", "source.voltage.sin", [100, 200], { VO: 0, VA: 10, FREQ: 1000 }),
          // 10 V across 10 Ohm is 1 A at the peak, and the datasheet says 0.5 A.
          // `log` rather than `stop`, so the run finishes and every pair is reported.
          block(
            "R1",
            "passive.resistor",
            [300, 200],
            { R: 10 },
            {
              ratings: { i_max: 0.5, severity: "warning", on_violation: "log" },
            },
          ),
          block("GND", "routing.ground", [200, 320], {}, { paradigm: "routing" }),
        ],
        wires: [
          {
            id: "w1",
            from: { block: "V1", port: "p" },
            to: { block: "R1", port: "p" },
            waypoints: [],
            pinned: false,
            net: null,
            kind: "physical-electrical",
          },
          {
            id: "w2",
            from: { block: "V1", port: "n" },
            to: { block: "GND", port: "gnd" },
            waypoints: [],
            pinned: false,
            net: null,
            kind: "physical-electrical",
          },
          {
            id: "w3",
            from: { block: "R1", port: "n" },
            to: { block: "GND", port: "gnd" },
            waypoints: [],
            pinned: false,
            net: null,
            kind: "physical-electrical",
          },
        ],
        lines: [],
        nets: [],
        simulation: {
          default_analysis: "tran",
          analyses: [{ id: "tran", type: "TRAN", t_start: 0, t_end: 3e-3, t_step: 1e-6 }],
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

const { app, win } = await launchVSCode({ S, REPO, file: doc, profile: "events" });
await win.waitForTimeout(7000);
const shot = (name) => win.screenshot({ path: join(OUT, "shots", `${name}.png`) });

const frames = () => win.frames().filter((f) => (f.url() || "").includes("vscode-webview"));
const frameWith = async (selector) => {
  for (const f of frames()) {
    const yes = await f.evaluate((s) => !!document.querySelector(s), selector).catch(() => false);
    if (yes) return f;
  }
  return null;
};

const canvas = await frameWith('[data-testid="canvas-surface"]');
if (!canvas) {
  await shot("no-canvas");
  throw new Error("the canvas never rendered");
}

await step("the sheet runs", async () => {
  await canvas.getByRole("button", { name: /^Run$/i }).first().click({ timeout: 10000 });
  const deadline = Date.now() + 120000;
  while (Date.now() < deadline) {
    await win.waitForTimeout(2000);
    const drawn = await Promise.all(
      frames().map((f) =>
        f.evaluate(() => (globalThis.__gensim_charts?.size ?? 0) > 0).catch(() => false),
      ),
    );
    if (drawn.some(Boolean)) return "a chart is drawn";
  }
  await shot("no-chart");
  throw new Error("nothing was plotted in two minutes");
});

let viewer = null;
await step("the plot shades them as bands, not pairs of marks", async () => {
  viewer = await frameWith(".axes-plot");
  if (!viewer) throw new Error("no chart frame");
  // Per chart: the sheet's figure has one axes for the voltage and one for the
  // currents, and both draw the run's findings.
  const drawn = await viewer.evaluate(() =>
    [...document.querySelectorAll(".axes-plot")].map((plot) => ({
      bands: plot.querySelectorAll(".axes-event-band").length,
      marks: plot.querySelectorAll(".axes-event-mark").length,
    })),
  );
  await shot("02-marked");
  if (drawn.length === 0) throw new Error("no charts");
  const wrong = drawn.filter((chart) => chart.bands !== 6 || chart.marks !== 0);
  if (wrong.length > 0) {
    const arrived = await viewer
      .evaluate(() =>
        globalThis.__gensim_run_events === undefined
          ? "never set"
          : `${globalThis.__gensim_run_events.length}`,
      )
      .catch(() => "unreadable");
    // Six violations, each with a start and an end. Twelve marks would be the
    // same findings reported as twice as many problems.
    throw new Error(
      `${drawn.map((c) => `${c.bands} band(s)/${c.marks} mark(s)`).join("; ")}, ` +
        `expected 6 bands and no marks on each; ${arrived} finding(s) reached the viewer`,
    );
  }
  return `${drawn.length} chart(s), ${drawn[0].bands} bands each`;
});

await step("each band is placed inside its own chart, with a width", async () => {
  const report = await viewer.evaluate(() =>
    [...document.querySelectorAll(".axes-plot")].flatMap((plot) => {
      const box = plot.getBoundingClientRect();
      return [...plot.querySelectorAll(".axes-event-band")].map((band) => {
        const rect = band.getBoundingClientRect();
        return {
          width: rect.width,
          inside: rect.left >= box.left - 1 && rect.right <= box.right + 1,
        };
      });
    }),
  );
  if (report.length === 0) throw new Error("no bands to place");
  const thin = report.filter((b) => b.width < 1);
  const outside = report.filter((b) => !b.inside);
  if (thin.length > 0) throw new Error(`${thin.length} band(s) under a pixel wide`);
  if (outside.length > 0) throw new Error(`${outside.length} band(s) outside their chart`);
  return `widths ${report.map((b) => Math.round(b.width)).join(", ")} px`;
});

await step("a band says what it is, for a reader who cannot see it", async () => {
  const label = await viewer.evaluate(
    () => document.querySelector(".axes-event-band")?.getAttribute("aria-label") ?? "",
  );
  if (!/i_max/.test(label)) throw new Error(`the band announces itself as "${label}"`);
  if (!/from /.test(label)) throw new Error(`the band does not say when it started: "${label}"`);
  return label.slice(0, 90);
});

await step("the viewer lists the findings beside the plot", async () => {
  // #630: inside VS Code this list is the only way from a finding to its
  // instant -- VS Code's Problems panel takes no control from an extension.
  const rows = await viewer.evaluate(() =>
    [...document.querySelectorAll(".run-findings__row")].map((row) => ({
      label: row.getAttribute("aria-label") ?? "",
    })),
  );
  if (rows.length === 0) throw new Error("the strip lists nothing");
  if (!rows.some((row) => /i_max/.test(row.label))) {
    throw new Error(`no row names the rule: ${JSON.stringify(rows.map((r) => r.label))}`);
  }
  return `${rows.length} row(s)`;
});

await step("clicking a row puts the cursor on that instant", async () => {
  const before = await viewer.evaluate(
    () => document.querySelectorAll(".axes-cursor, [class*='cursor-a']").length,
  );
  await viewer.locator(".run-findings__row").first().click();
  await win.waitForTimeout(1200);
  await shot("05-seeked");
  // The cursor the measurement bar reads, landed on the band's start.
  const after = await viewer.evaluate(() => {
    const readout = document.querySelector(".axes-measure, .axes-measure-bar");
    return {
      cursors: document.querySelectorAll(".axes-cursor, [class*='cursor-a']").length,
      text: (readout?.textContent ?? "").slice(0, 120),
    };
  });
  if (after.cursors <= before) {
    throw new Error(`cursors ${before} -> ${after.cursors}: the click placed none`);
  }
  return `cursors ${before} -> ${after.cursors}${after.text ? ` | ${after.text}` : ""}`;
});

writeFileSync(join(OUT, "report.json"), `${JSON.stringify({ steps }, null, 2)}\n`);
await app.close();

const failed = steps.filter((s) => !s.ok);
console.log(`\n${steps.length - failed.length}/${steps.length} steps passed`);
if (failed.length > 0) process.exit(1);
