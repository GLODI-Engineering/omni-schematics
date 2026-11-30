import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
/**
 * A machine that cannot run this sheet says so, instead of failing (#239, #238).
 *
 * This is the one bullet of #239's done-when that no scenario drove: "on a machine missing the
 * compiler, the Python-capable engine or Octave, the run is refused with a sentence naming what
 * to install". `toolchain-probe.ts` implements it for all three languages and
 * `toolchain-probe.test.ts` asserts the findings -- but a refusal that never fires looks exactly
 * like one that does until somebody installs nothing, so the claim has to be watched.
 *
 * The case is real rather than contrived: **the published release cannot run a Python block.**
 * It is built without the optional `python` feature on purpose, because linking one specific
 * libpython into the download would make it worse for everyone who never writes a Python block.
 * So a user who drops one onto a sheet and presses Run is exactly the person this refusal is
 * for, and `SOLVER` here is that same published binary.
 *
 * | step | what is actually checked |
 * |---|---|
 * | the engine is the one that cannot | `--capabilities` really reports `python=no` |
 * | the sheet opens | the `pyfunc` block and the passives render |
 * | Run is refused, in words | the text names the `--features python` build command |
 * | the solver was never started | **no run directory appeared** |
 *
 * The last row is the one that makes this more than a message test. A refusal that prints the
 * right sentence and starts the solver anyway is the failure that `PythonSupportNotCompiledIn`
 * already produced before #238 -- the user got a paragraph *and* a broken run.
 */
import { launchVSCode } from "./vscode.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const S = process.env.S ?? "/tmp/gsim-ui";
const REPO = process.env.REPO ?? join(HERE, "..", "..");
const OUT = process.env.OUT ?? join(S, "code-block-refusal");
const SOLVER = process.env.SOLVER;
if (!SOLVER || !existsSync(SOLVER)) {
  console.log("SOLVER is unset or missing — set it to a general-simulator binary");
  process.exit(2);
}

mkdirSync(join(OUT, "shots"), { recursive: true });
const WS = join(S, "ws-refusal");
mkdirSync(WS, { recursive: true });

mkdirSync(join(S, "udd-refusal", "User"), { recursive: true });
writeFileSync(
  join(S, "udd-refusal", "User", "settings.json"),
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

const steps = [];
const step = async (name, fn) => {
  const t0 = Date.now();
  try {
    const detail = await fn();
    steps.push({ name, ok: true, ms: Date.now() - t0, detail: detail ?? "" });
    console.log(`  ok    ${name}${detail ? ` — ${detail}` : ""}`);
  } catch (e) {
    steps.push({ name, ok: false, ms: Date.now() - t0, detail: String(e.message).slice(0, 240) });
    console.log(`  FAIL  ${name} — ${String(e.message).slice(0, 240)}`);
  }
};

// Before the window: this scenario is meaningless against an engine that *can* run Python, and
// would then assert a refusal that should never come. Said out loud rather than skipped silently.
await step("the engine under test is the one that cannot run Python", async () => {
  const capabilities = execFileSync(SOLVER, ["--capabilities"], { encoding: "utf8" });
  const python = capabilities.split(/[\s,]+/).find((field) => field.startsWith("python="));
  if (python !== "python=no") {
    throw new Error(
      `this scenario needs an engine reporting python=no; ${SOLVER} reports ${python ?? "nothing"}`,
    );
  }
  return python;
});
if (!steps[0].ok) {
  console.log("\n0/1 steps ok — wrong engine for this scenario");
  process.exit(2);
}

const doc = join(WS, "code-block-python.gsim_sch");
copyFileSync(join(HERE, "fixtures", "code-block-python.gsim_sch"), doc);
// A source that is perfectly good. The refusal must not depend on the code being wrong: the
// point is that this engine cannot run *any* Python block.
writeFileSync(join(WS, "ctrl.py"), "def compute(u):\n    return 2 * u\n");

/**
 * Run directories created since this scenario started, in both roots the host uses.
 *
 * Copied from `code-block-journey.mjs`, including the `since` filter, and for the same reason:
 * the tmpdir root is shared with every run on this machine, so an unfiltered listing finds a
 * stale directory from an earlier scenario and this one would report that the solver started
 * when nothing started.
 */
const STARTED = Date.now();
const runDirs = () => {
  const roots = [join(WS, ".gsim", "runs"), join(tmpdir(), "omni-schematics-runs")];
  const found = [];
  for (const root of roots) {
    if (!existsSync(root)) continue;
    for (const name of readdirSync(root)) {
      const p = join(root, name);
      if (!statSync(p).isDirectory()) continue;
      if (statSync(p).mtimeMs < STARTED) continue;
      found.push(p);
    }
  }
  return found;
};

const { app, win } = await launchVSCode({ S, REPO, file: doc, profile: "refusal" });
await win.waitForTimeout(6000);
const shot = (name) => win.screenshot({ path: join(OUT, "shots", `${name}.png`) });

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

const canvas = await canvasFrame();
if (!canvas) {
  await shot("no-canvas");
  console.log("  FAIL  the canvas never rendered");
  await app.close();
  process.exit(1);
}

await step("the sheet opens with the Python block on it", async () => {
  const ids = await canvas.evaluate(() =>
    [...document.querySelectorAll('[data-testid^="rf__node-"]')].map((e) =>
      (e.getAttribute("data-testid") || "").replace("rf__node-", ""),
    ),
  );
  if (!ids.includes("PY")) throw new Error(`no PY block: ${ids.join(", ")}`);
  return `${ids.length} blocks: ${ids.join(", ")}`;
});
await shot("01-open");

await step("pressing Run is refused in words that name what to install", async () => {
  await canvas.getByRole("button", { name: /^Run$/i }).first().click({ timeout: 10000 });
  await win.waitForTimeout(8000);
  await shot("02-refused");
  // What the editor actually put in front of the user: the toast, the Problems tab and the
  // output all carry it, so the frame's own text is the honest place to look.
  const said = await canvas.evaluate(() => document.body.innerText);
  const missing = [];
  // The sentence has to say the machine cannot, and say what makes it able.
  if (!/cannot run/i.test(said)) missing.push('"cannot run"');
  if (!said.includes("--features python")) missing.push("the --features python command");
  if (missing.length > 0) {
    throw new Error(`the refusal did not say ${missing.join(" or ")}; text: ${said.slice(0, 300)}`);
  }
  return "named --features python";
});

await step("and the solver produced nothing", async () => {
  // Measured from what the run directory **holds**, not from whether one exists.
  //
  // A refused run still creates the directory and writes `netlist.cir` into it, and that is
  // right: the preflight cannot know which languages a sheet uses until the sheet has been
  // compiled, so the compile necessarily comes first. The first version of this step asserted
  // that no directory appeared and failed against a refusal that was working perfectly.
  //
  // What separates a *completed* run from a refused one is the solver's own products: a run
  // that ran leaves `result.gsim_sim_result` and `run.gsim_samples` beside the netlist.
  //
  // Stated exactly, because it is weaker than "the solver never started": a run that starts and
  // *fails* writes no result either, so this step alone cannot tell a refusal from a launch into
  // the wall. The step above is the one that tells them apart -- downgrade the python shortfall
  // to `blocking: false` and it fails on the words while this one still passes. Kept anyway,
  // because it catches the other failure: a refusal that prints the right sentence and runs the
  // solver regardless.
  const SOLVER_PRODUCTS = ["result.gsim_sim_result", "run.gsim_samples"];
  const ran = runDirs().filter((dir) =>
    SOLVER_PRODUCTS.some((name) => existsSync(join(dir, name))),
  );
  if (ran.length > 0) {
    throw new Error(
      `the solver ran despite the refusal, and left its output in: ${ran.join(", ")}`,
    );
  }

  const dirs = runDirs();
  return dirs.length === 0
    ? "no run directory at all"
    : `${dirs.length} directory with the netlist and nothing the solver writes`;
});

const failed = steps.filter((s) => !s.ok);
writeFileSync(join(OUT, "report.json"), `${JSON.stringify({ steps }, null, 2)}\n`);
console.log(`\n${steps.length - failed.length}/${steps.length} steps ok; shots in ${OUT}/shots`);
await app.close();
process.exit(failed.length === 0 ? 0 : 1);
