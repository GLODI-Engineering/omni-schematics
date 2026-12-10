import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
/**
 * A solve record marks the block it is about, in a real VS Code window (#399).
 *
 * The engine names the card (`where.element`), never the drawn block: it never saw the sheet.
 * The compile's identity map is what crosses that gap. The unit tests assert the lookup and the
 * list of marks; this asserts that a user who presses Run sees the mark on the sheet, at the
 * record's own severity.
 *
 * The sheet: a working RC circuit, plus a constant of 4 read by a table whose last point is
 * x = 3.5. The run completes, and the engine reports `table-input-out-of-range`, a warning,
 * about the element `lut`.
 *
 * | step | what is actually checked |
 * |---|---|
 * | the sheet opens | the table block renders |
 * | nothing is marked yet | no fault badge before a run |
 * | the block is marked | the badge is on `lut`, as a warning, and on no other block |
 */
import { launchVSCode } from "./vscode.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const S = process.env.S ?? "/tmp/gsim-ui";
const REPO = process.env.REPO ?? join(HERE, "..", "..");
const OUT = process.env.OUT ?? join(S, "solve-record-mark");
const SOLVER = process.env.SOLVER;
if (!SOLVER || !existsSync(SOLVER)) {
  console.log("SOLVER is unset or missing — set it to a general-simulator binary");
  process.exit(2);
}

mkdirSync(join(OUT, "shots"), { recursive: true });
const WS = join(S, "ws-solve-record");
mkdirSync(WS, { recursive: true });
mkdirSync(join(S, "udd-solve-record", "User"), { recursive: true });
writeFileSync(
  join(S, "udd-solve-record", "User", "settings.json"),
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

const doc = join(WS, "solve-record-mark.gsim_sch");
copyFileSync(join(HERE, "fixtures", "solve-record-mark.gsim_sch"), doc);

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

const { app, win } = await launchVSCode({ S, REPO, file: doc, profile: "solve-record" });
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

await step("the sheet opens with the table on it", async () => {
  const ids = await canvas.evaluate(() =>
    [...document.querySelectorAll('[data-testid^="rf__node-"]')].map((e) =>
      (e.getAttribute("data-testid") || "").replace("rf__node-", ""),
    ),
  );
  if (!ids.includes("lut")) throw new Error(`lut is not on the canvas: ${ids.join(", ")}`);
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

await step("the table is marked as a warning, and only it", async () => {
  const deadline = Date.now() + 90000;
  let found = [];
  while (Date.now() < deadline) {
    await win.waitForTimeout(1500);
    found = await marks(canvas);
    if (found.length > 0) break;
  }
  await shot("02-marked");
  if (found.length === 0) throw new Error("no block was marked after the run");
  const ids = found.map((f) => f.block).sort();
  if (ids.join(",") !== "lut") throw new Error(`marked the wrong blocks: ${ids.join(", ")}`);
  if (found[0].severity !== "warning") throw new Error(`severity is ${found[0].severity}`);
  return `lut marked as ${found[0].severity}`;
});

await step("the mark opens the Problems panel, which names the block", async () => {
  const badge = canvas.locator(".canvas-node__fault").first();
  await badge.click({ timeout: 10000 });
  await win.waitForTimeout(2500);
  await shot("03-problems");
  const text = await win
    .locator(".panel .markers-panel, .panel-view-content .markers-panel")
    .first()
    .innerText()
    .catch(() => "");
  if (!text.includes("table-input-out-of-range")) {
    throw new Error(`the Problems panel does not show the record: ${text.slice(0, 200)}`);
  }
  return "Problems panel shows table-input-out-of-range";
});

const failed = steps.filter((s) => !s.ok);
writeFileSync(join(OUT, "report.json"), `${JSON.stringify({ steps }, null, 2)}\n`);
console.log(`\n${steps.length - failed.length}/${steps.length} steps ok; shots in ${OUT}/shots`);
await app.close();
process.exit(failed.length === 0 ? 0 : 1);
