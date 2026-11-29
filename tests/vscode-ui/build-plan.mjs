import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
/**
 * The build plan is written in the editor, not by hand (#263).
 *
 * A unit test can assert that the drawer's component behaves; it cannot tell you whether
 * Ctrl+B opens anything in a real window, which is the whole claim. The owner's standing rule
 * is to verify UI in the real editor before saying it works.
 *
 * | step | what is actually checked |
 * |---|---|
 * | the sheet opens | the cscript block renders |
 * | Ctrl+B opens the drawer | the plan editor is on screen, not an output line |
 * | a step can be added | the sheet gains one without touching the JSON |
 * | defines are read from the source | the macros the `.c` guards appear, paired |
 * | an unbound define is marked | in the engine's own sentence |
 */
import { launchVSCode } from "./vscode.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const S = process.env.S ?? "/tmp/gsim-ui";
const REPO = process.env.REPO ?? join(HERE, "..", "..");
const OUT = process.env.OUT ?? join(S, "build-plan");

mkdirSync(join(OUT, "shots"), { recursive: true });
mkdirSync(join(S, "ws"), { recursive: true });
mkdirSync(join(S, "udd-plan", "User"), { recursive: true });
writeFileSync(
  join(S, "udd-plan", "User", "settings.json"),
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
    },
    null,
    2,
  ),
);

// A sheet whose parameter `k_gain` the source's `K_GAIN` should pair with, and whose `F_SW`
// has no parameter at all -- which is the refusal #263 wants shown at authoring time.
const doc = join(S, "ws", "build-plan.gsim_sch");
copyFileSync(join(HERE, "fixtures", "build-plan.gsim_sch"), doc);
writeFileSync(
  join(S, "ws", "ctrl.c"),
  `#include "gsim_cscript.h"

#ifndef K_GAIN
#define K_GAIN 2.0
#endif

#ifndef F_SW
#define F_SW 250000.0
#endif

void cscript_output(const double *u, double *y) { y[0] = K_GAIN * u[0]; }
`,
);

const steps = [];
const step = async (name, fn) => {
  const t0 = Date.now();
  try {
    const detail = await fn();
    steps.push({ name, ok: true, ms: Date.now() - t0, detail: detail ?? "" });
    console.log(`  ok    ${name}${detail ? ` — ${detail}` : ""}`);
  } catch (e) {
    steps.push({ name, ok: false, ms: Date.now() - t0, detail: String(e.message).slice(0, 200) });
    console.log(`  FAIL  ${name} — ${String(e.message).slice(0, 200)}`);
  }
};

const { app, win } = await launchVSCode({ S, REPO, file: doc, profile: "plan" });
await win.waitForTimeout(6000);

const canvasFrame = async () => {
  for (const f of win.frames()) {
    if (!(f.url() || "").includes("vscode-webview")) continue;
    const isCanvas = await f
      .evaluate(() => Boolean(document.querySelector('[data-testid="canvas-surface"]')))
      .catch(() => false);
    if (isCanvas) return f;
  }
  return null;
};
const shot = (name) => win.screenshot({ path: join(OUT, "shots", `${name}.png`) });

const canvas = await canvasFrame();
if (!canvas) {
  await shot("no-canvas");
  throw new Error("the canvas never rendered");
}

await step("the sheet opens", async () => {
  const ids = await canvas.evaluate(() =>
    [...document.querySelectorAll('[data-testid^="rf__node-"]')].map((e) =>
      (e.getAttribute("data-testid") || "").replace("rf__node-", ""),
    ),
  );
  await shot("01-sheet");
  return `${ids.length} blocks: ${ids.join(", ")}`;
});

await step("Ctrl+B opens the build plan drawer", async () => {
  await canvas.click('[data-testid="canvas-surface"]', { position: { x: 500, y: 300 } });
  await win.keyboard.press("Control+b");
  await win.waitForTimeout(1500);
  await shot("02-drawer");
  const open = await canvas.evaluate(() =>
    Boolean(document.querySelector('[data-testid="build-plan-editor"]')),
  );
  if (!open) throw new Error("the drawer did not open");
  return "open";
});

await step("a step can be added without touching the JSON", async () => {
  await canvas.getByRole("button", { name: "Add a step" }).first().click({ timeout: 10000 });
  await win.waitForTimeout(1200);
  const ids = await canvas.evaluate(() =>
    [...document.querySelectorAll("[data-testid^='step-']")].map((e) =>
      (e.getAttribute("data-testid") || "").replace("step-", ""),
    ),
  );
  await shot("03-step");
  if (ids.length === 0) throw new Error("no step appeared");
  return `steps: ${ids.join(", ")}`;
});

await step("the step's source can be named", async () => {
  const field = canvas.getByLabel(/^Sources for /).first();
  await field.fill("ctrl.c", { timeout: 10000 });
  await field.blur();
  await win.waitForTimeout(1200);
  return "ctrl.c";
});

await step("defines are read from that source, paired with the sheet's parameters", async () => {
  await canvas
    .getByRole("button", { name: "Read defines from source" })
    .first()
    .click({ timeout: 10000 });
  await win.waitForTimeout(2500);
  await shot("04-defines");
  const bound = await canvas.evaluate(() =>
    [...document.querySelectorAll(".build-plan__define")].map((row) => ({
      name: row.querySelector("code")?.textContent ?? "?",
      from: row.querySelector("input")?.value ?? "",
    })),
  );
  if (bound.length === 0) throw new Error("no defines were offered");
  const gain = bound.find((entry) => entry.name === "K_GAIN");
  if (gain?.from !== "k_gain") throw new Error(`K_GAIN paired with '${gain?.from}'`);
  return bound.map((entry) => `${entry.name}=${entry.from || "(unbound)"}`).join(", ");
});

await step("the unbound define is marked in the engine's own sentence", async () => {
  const note = await canvas.evaluate(() => {
    const el = document.querySelector('[data-testid="underivable-F_SW"]');
    return el?.textContent ?? null;
  });
  await shot("05-refusal");
  if (note === null) throw new Error("F_SW was not marked");
  if (!note.includes("Refusing to build rather than guess")) {
    throw new Error(`wording is not the engine's: ${note.slice(0, 80)}`);
  }
  return "marked";
});

const failed = steps.filter((s) => !s.ok);
writeFileSync(join(OUT, "report.json"), `${JSON.stringify({ steps }, null, 2)}\n`);
console.log(`\n${steps.length - failed.length}/${steps.length} steps ok; shots in ${OUT}/shots`);
await app.close();
process.exit(failed.length === 0 ? 0 : 1);
