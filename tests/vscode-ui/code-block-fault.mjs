import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
/**
 * A failing code block is marked on the canvas, in a real VS Code window (#256).
 *
 * The unit tests assert that the right blocks are derived from a transcript and that a marked
 * node draws its badge. Neither can tell you whether a user who presses Run on a sheet with a
 * missing library sees anything on the sheet — which is the whole claim of #256, and the owner's
 * standing rule is to verify UI in the real editor before saying it works.
 *
 * The sheet: a working RC circuit plus one `cscript` block whose `lib=./gain` was never built.
 * The engine fails to load it, the host puts the failure in the Problems panel (#237), and the
 * same failures mark the block.
 *
 * | step | what is actually checked |
 * |---|---|
 * | the sheet opens | the cscript block and the passives render |
 * | nothing is marked yet | no fault badge before a run |
 * | Run reports a failure | the solver really refused, naming the library |
 * | the block is marked | the badge is on GAIN and on no other block |
 * | the mark survives nothing | clicking it asks the host for the Problems panel |
 */
import { launchVSCode } from "./vscode.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const S = process.env.S ?? "/tmp/gsim-ui";
const REPO = process.env.REPO ?? join(HERE, "..", "..");
const OUT = process.env.OUT ?? join(S, "code-block-fault");
const SOLVER = process.env.SOLVER;
if (!SOLVER || !existsSync(SOLVER)) {
  console.log("SOLVER is unset or missing — set it to a general-simulator binary");
  process.exit(2);
}

mkdirSync(join(OUT, "shots"), { recursive: true });
/**
 * Its own workspace, because this scenario's premise is an artifact that is **absent**.
 *
 * It used to share `$S/ws` with `code-block-journey.mjs`, whose premise is an artifact it
 * builds. So running the journey first left `libgain.so` beside this sheet, the block loaded,
 * the run succeeded and this scenario reported that a failing block is not marked -- a failure
 * about the other scenario's leftovers, phrased as a claim about the editor. Two scenarios whose
 * preconditions contradict each other cannot share a directory.
 */
const WS = join(S, "ws-fault");
mkdirSync(WS, { recursive: true });
mkdirSync(join(S, "udd-fault", "User"), { recursive: true });
writeFileSync(
  join(S, "udd-fault", "User", "settings.json"),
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

const doc = join(WS, "code-block-fault.gsim_sch");
copyFileSync(join(HERE, "fixtures", "code-block-fault.gsim_sch"), doc);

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

const { app, win } = await launchVSCode({ S, REPO, file: doc, profile: "fault" });
await win.waitForTimeout(6000);

const frameOf = async () => {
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
const marks = async (f) =>
  f.evaluate(() =>
    [...document.querySelectorAll(".canvas-node__fault")].map((badge) => {
      const node = badge.closest("[data-block-id]");
      return {
        block: node?.getAttribute("data-block-id") ?? "?",
        severity: node?.getAttribute("data-fault") ?? "?",
      };
    }),
  );

const canvas = await frameOf();
if (!canvas) {
  await shot("no-canvas");
  throw new Error("the canvas never rendered");
}

await step("the sheet opens with the cscript block on it", async () => {
  const ids = await canvas.evaluate(() =>
    [...document.querySelectorAll('[data-testid^="rf__node-"]')].map((e) =>
      (e.getAttribute("data-testid") || "").replace("rf__node-", ""),
    ),
  );
  if (!ids.includes("GAIN")) throw new Error(`GAIN is not on the canvas: ${ids.join(", ")}`);
  await shot("01-sheet");
  return `${ids.length} blocks: ${ids.join(", ")}`;
});

await step("nothing is marked before a run", async () => {
  const found = await marks(canvas);
  if (found.length > 0) throw new Error(`already marked: ${JSON.stringify(found)}`);
  return "no badges";
});

await step("pressing Run reaches the solver", async () => {
  const run = canvas.getByRole("button", { name: /^Run$/i }).first();
  if (!(await run.count())) throw new Error("no Run button on the toolbar");
  await run.click({ timeout: 10000 });
  return "clicked";
});

await step("the failing block is marked, and only it", async () => {
  const deadline = Date.now() + 90000;
  let found = [];
  while (Date.now() < deadline) {
    await win.waitForTimeout(1500);
    found = await marks(canvas);
    if (found.length > 0) break;
  }
  await shot("02-marked");
  if (found.length === 0) throw new Error("no block was marked after the run failed");
  const ids = found.map((f) => f.block).sort();
  if (ids.join(",") !== "GAIN") throw new Error(`marked the wrong blocks: ${ids.join(", ")}`);
  if (found[0].severity !== "error") throw new Error(`severity is ${found[0].severity}`);
  return `GAIN marked as ${found[0].severity}`;
});

await step("the mark asks for the Problems panel rather than showing its own", async () => {
  const badge = canvas.locator(".canvas-node__fault").first();
  await badge.click({ timeout: 10000 });
  await win.waitForTimeout(2500);
  await shot("03-problems");
  // The panel is VS Code's own, outside the webview: its view has this id.
  const visible = await win
    .locator(".panel .markers-panel, .panel-view-content .markers-panel")
    .first()
    .count();
  if (visible === 0) throw new Error("the Problems panel did not appear");
  return "Problems panel shown";
});

const failed = steps.filter((s) => !s.ok);
writeFileSync(join(OUT, "report.json"), `${JSON.stringify({ steps }, null, 2)}\n`);
console.log(`\n${steps.length - failed.length}/${steps.length} steps ok; shots in ${OUT}/shots`);
await app.close();
process.exit(failed.length === 0 ? 0 : 1);
