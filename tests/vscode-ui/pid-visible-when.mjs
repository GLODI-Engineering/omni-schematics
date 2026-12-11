import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
/**
 * A PID offers only the gains its structure and form use (#464, gsim-core#186).
 *
 * The catalogue declares `visible_when` on `control.pid`'s gains, and the inspector shows a
 * field only when the condition holds. A hidden field keeps its value: the sheet's PID starts as
 * an ideal-form PD carrying `ti = 0.25` it does not use, and turning it into a PID must bring
 * that `ti` back.
 *
 * | step | what is actually checked |
 * |---|---|
 * | an ideal-form PD | `td` and `n` are offered; `ki`, `ti` and `kd` are not |
 * | its structure set to PID in the inspector | `ti` appears, reading 0.25; `ki` still does not |
 * | the labels, in the default dark theme | each reaches 4.5:1 against the rail (#471) |
 * | its form set to parallel | `ki` and `kd` appear; `ti` and `td` go |
 */
import { launchVSCode } from "./vscode.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const S = process.env.S ?? "/tmp/gsim-ui";
const REPO = process.env.REPO ?? join(HERE, "..", "..");
const OUT = process.env.OUT ?? join(S, "pid-visible-when");
mkdirSync(join(OUT, "shots"), { recursive: true });
mkdirSync(join(S, "ws"), { recursive: true });
mkdirSync(join(S, "udd-pw", "User"), { recursive: true });
writeFileSync(
  join(S, "udd-pw", "User", "settings.json"),
  JSON.stringify({
    "workbench.startupEditor": "none",
    "workbench.editorAssociations": { "*.gsim_sch": "omniSchematics.schematic" },
    "chat.commandCenter.enabled": false,
    "telemetry.telemetryLevel": "off",
    "update.mode": "none",
    "security.workspace.trust.enabled": false,
    "window.restoreWindows": "none",
    "extensions.ignoreRecommendations": true,
  }),
);

const doc = join(S, "ws", "pid-visible-when.gsim_sch");
writeFileSync(
  doc,
  JSON.stringify(
    {
      schema_version: 2,
      model: {
        id: "pid-visible-when",
        name: "pid-visible-when",
        grid: 10,
        params: [],
        blocks: [
          {
            id: "pid1",
            type: "control.pid",
            paradigm: "signal-flow",
            domain: "signal",
            fidelity: "ideal",
            position: [200, 160],
            rotation: 0,
            mirror: "none",
            params: { structure: "pd", form: "ideal", kp: 2, ti: 0.25, td: 0.001 },
            ic: {},
          },
        ],
        wires: [],
        lines: [],
        nets: [],
        simulation: {
          default_analysis: "tran",
          analyses: [{ id: "tran", type: "TRAN", t_start: 0, t_end: 0.001, t_step: 1e-6 }],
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
await win.waitForTimeout(6000);
const shot = (name) => win.screenshot({ path: join(OUT, "shots", `${name}.png`) });

let canvas = null;
for (const f of win.frames()) {
  if (!(f.url() || "").includes("vscode-webview")) continue;
  const yes = await f
    .evaluate(() => !!document.querySelector('[data-testid="canvas-surface"]'))
    .catch(() => false);
  if (yes) canvas = f;
}
if (!canvas) {
  await shot("no-canvas");
  throw new Error("the canvas never rendered");
}

/** The fields the inspector offers, and what each input holds. */
const fields = () =>
  canvas.evaluate(() => {
    const slot = document.querySelector(".inspector-slot");
    if (!slot) return null;
    return Object.fromEntries(
      [...slot.querySelectorAll("[data-param-name]")].map((row) => [
        row.getAttribute("data-param-name"),
        row.querySelector("input, select")?.value ?? "",
      ]),
    );
  });

const expectFields = (got, shown, hidden) => {
  if (!got) throw new Error("the Property Inspector did not open");
  const names = Object.keys(got);
  for (const name of shown) {
    if (!names.includes(name)) throw new Error(`"${name}" is not offered: ${names.join(", ")}`);
  }
  for (const name of hidden) {
    if (names.includes(name)) throw new Error(`"${name}" is offered: ${names.join(", ")}`);
  }
  return names.join(", ");
};

const choose = async (param, value) => {
  await canvas.locator(`.inspector-slot [data-param-name="${param}"] select`).selectOption(value);
  await win.waitForTimeout(800);
};

await step("an ideal-form PD offers no integral gain", async () => {
  await canvas.locator('[data-testid="rf__node-pid1"]').first().click();
  await win.waitForTimeout(1000);
  await win.keyboard.press("Control+Shift+I");
  await win.waitForTimeout(1500);
  const got = await fields();
  await shot("01-pd-ideal");
  return expectFields(got, ["structure", "form", "kp", "td", "n"], ["ki", "ti", "kd"]);
});

/**
 * The WCAG contrast of each field's label against the rail behind it (#471).
 *
 * Measured from computed colours, because the defect was two sources disagreeing: the rail was
 * a fixed white and the labels took the theme's light foreground, so a dark theme drew them
 * white on white. 4.5:1 is WCAG AA for body text.
 */
await step("every field's label is legible against the inspector", async () => {
  const report = await canvas.evaluate(() => {
    const rgb = (text) => (text.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);
    const lum = ([r, g, b]) => {
      const f = (c) => {
        const v = c / 255;
        return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const slot = document.querySelector(".inspector-slot");
    const bg = rgb(getComputedStyle(slot).backgroundColor);
    return [...slot.querySelectorAll("[data-param-name] span:first-child")].map((label) => {
      const fg = rgb(getComputedStyle(label).color);
      const [hi, lo] = [lum(fg), lum(bg)].sort((a, b) => b - a);
      return { text: label.textContent, ratio: (hi + 0.05) / (lo + 0.05) };
    });
  });
  if (report.length === 0) throw new Error("no labels found");
  const worst = report.reduce((a, b) => (a.ratio < b.ratio ? a : b));
  if (worst.ratio < 4.5) {
    throw new Error(`"${worst.text}" has a contrast of ${worst.ratio.toFixed(2)}:1`);
  }
  return `${report.length} labels, the lowest ${worst.ratio.toFixed(1)}:1 ("${worst.text}")`;
});

await step("as a PID it offers Ti again, holding the value it kept", async () => {
  await choose("structure", "pid");
  const got = await fields();
  await shot("02-pid-ideal");
  const names = expectFields(got, ["ti", "td"], ["ki", "kd"]);
  if (Number(got.ti) !== 0.25) throw new Error(`ti reads "${got.ti}", not 0.25`);
  return `${names}; ti = ${got.ti}`;
});

await step("in the parallel form it offers Ki and Kd instead", async () => {
  await choose("form", "parallel");
  const got = await fields();
  await shot("03-pid-parallel");
  return expectFields(got, ["ki", "kd"], ["ti", "td"]);
});

const passed = steps.filter((s) => s.ok).length;
writeFileSync(
  join(OUT, "pid-visible-when.json"),
  JSON.stringify({ total: steps.length, passed, steps }, null, 2),
);
console.log(`PASS ${passed}/${steps.length}`);
await app.close().catch(() => {});
process.exit(passed === steps.length ? 0 : 1);
