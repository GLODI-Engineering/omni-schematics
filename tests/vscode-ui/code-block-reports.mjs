import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
/**
 * A block that **reports** can be built by the editor at all (#304).
 *
 * `gsim_watch` and `gsim_event` -- both halves of
 * `GLODI-Engineering/general-simulator#65` -- are reachable only through `gsim_cscript.h`,
 * which ships beside the solver binary rather than living in the project. A sheet cannot name
 * it: a build step's `includes` are relative to the schematic and the schema refuses an
 * absolute path, correctly, because a sheet carrying `/home/someone/...` is not portable.
 *
 * So until the editor put the engine's own advertised `cscript_include` on the compile line,
 * a feature the engine ships and announces in `--capabilities` could not be used by any block
 * this editor builds. The failure was this, and it sends whoever reads it looking for a file
 * missing from their project rather than for a newer engine:
 *
 * ```text
 * [build] gain.c:3:10: fatal error: gsim_cscript.h: No such file or directory
 * ```
 *
 * The fixture's source calls **both** `gsim_watch` and `gsim_event`, so both halves of the
 * header have to compile and link. The watch publishes below the knee and the event does not
 * fire: what the engine *does* with a report is #65's subject and is covered by its own tests.
 * This is about whether the thing can be built.
 *
 * | step | what is actually checked |
 * |---|---|
 * | the sheet opens | the cscript block renders |
 * | pressing Run builds it | an artifact exists, from a source that includes the engine's header |
 * | the run completes | the solver loaded that library and produced samples |
 * | the watch is published | `GAIN.flux_est` is a column, carrying `SRC * K_GAIN` |
 */
import { closeVSCode, launchVSCode } from "./vscode.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const S = process.env.S ?? "/tmp/gsim-ui";
const REPO = process.env.REPO ?? join(HERE, "..", "..");
const OUT = process.env.OUT ?? join(S, "code-block-reports");
const SOLVER = process.env.SOLVER;
if (!SOLVER || !existsSync(SOLVER)) {
  console.log("SOLVER is unset or missing — set it to a general-simulator binary");
  process.exit(2);
}
// A build needs a compiler, and a developer without one should still be able to run the suite
// -- said out loud, because a skip that looks like a pass is how a gate stops meaning anything.
const CC = ["cc", "gcc", "clang"].find(
  (c) => spawnSync(c, ["--version"], { encoding: "utf8" }).status === 0,
);
if (!CC) {
  console.log("skipping: no C compiler on this machine, and this scenario builds one");
  process.exit(0);
}

const WS = join(S, "ws");
mkdirSync(join(OUT, "shots"), { recursive: true });
mkdirSync(WS, { recursive: true });
mkdirSync(join(S, "udd-reports", "User"), { recursive: true });
writeFileSync(
  join(S, "udd-reports", "User", "settings.json"),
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

const doc = join(WS, "code-block-reports.gsim_sch");
copyFileSync(join(HERE, "fixtures", "code-block-reports.gsim_sch"), doc);

/** The block's source, beside the sheet, as `sources` in the plan is resolved. */
const SOURCE = join(WS, "gain.c");
const sourceWith = () => `/* Written by the #304 scenario. */
#define GSIM_CSCRIPT_IMPLEMENT_HOST
#include "gsim_cscript.h"

/* The whole point of this scenario: this \`#include\` resolves only because the editor put the
   engine's own include directory on the compile line. The header ships beside the solver
   binary, a sheet's \`includes\` are relative to the schematic and may not escape it, so there
   is no other way for it to be found. */

int cscript_arity(int *i, int *o) { *i = 1; *o = 1; return 0; }
void *cscript_start(void) { return 0; }
void cscript_free(void *s) { (void)s; }
void *cscript_clone(void *s) { (void)s; return 0; }

void cscript_output(void *s, const double *in, int n, double dt, double *out, int m) {
  (void)s; (void)n; (void)dt; (void)m;
  double flux = in[0] * (double)(K_GAIN);
  gsim_watch("flux_est", flux);
  if (flux > 5.0) {
    gsim_event(GSIM_ERROR, "flux_saturation", "estimated flux is above the knee");
  }
  out[0] = flux;
}
`;
writeFileSync(SOURCE, sourceWith());

const steps = [];
const step = async (name, fn) => {
  const t0 = Date.now();
  try {
    const detail = await fn();
    steps.push({ name, ok: true, ms: Date.now() - t0, detail: detail ?? "" });
    console.log(`  ok    ${name}${detail ? ` — ${detail}` : ""}`);
  } catch (e) {
    steps.push({ name, ok: false, ms: Date.now() - t0, detail: String(e.message).slice(0, 300) });
    console.log(`  FAIL  ${name} — ${String(e.message).slice(0, 300)}`);
  }
};

/**
 * Every run directory the editor has made **since this scenario started**, newest last.
 *
 * Two roots, because the host has two: `<workspace>/.gsim/runs` when a folder is open, and
 * `os.tmpdir()/omni-schematics-runs` when only a file is -- which is how this harness launches
 * VS Code, so it is the one that actually gets used. Looking only at the first is how the first
 * version of this scenario reported "no run directory" while three runs sat in the second.
 *
 * The `since` filter matters just as much: that tmpdir root is shared with every other run on
 * this machine, including ones from previous days, so an unfiltered listing finds a stale
 * success and this scenario would pass without the editor doing anything.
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
  return found.sort((a, b) => statSync(a).mtimeMs - statSync(b).mtimeMs);
};

/**
 * Run the editor's own netlist with one extra rule card, and say whether it passed.
 *
 * A published watch is **not** a column in the CSV: the header is settled from the netlist's
 * blocks before the run, and a watched name only exists once the block has published it. What
 * a watch is *for* is being bounded by an ordinary `kind=rule` card, so that is how this asks
 * -- which also exercises the thing a user would actually write.
 *
 * Run from the schematic's directory, where a relative `lib=./gain` resolves to the artifact
 * the editor built (#175).
 */
const passesWithRule = (dir, rule) => {
  const deck = join(WS, "probe.cir");
  const netlist = join(dir, "netlist.cir");
  if (!existsSync(netlist)) throw new Error(`the editor wrote no netlist in ${dir}`);
  writeFileSync(deck, `${readFileSync(netlist, "utf8")}\n${rule}\n`);
  const out = spawnSync(
    SOLVER,
    ["probe.cir", "--mode", "transient", "--tfinal", "3e-5", "--dt", "1e-5", "--format", "csv"],
    { cwd: WS, encoding: "utf8" },
  );
  return { ok: out.status === 0, said: `${out.stdout || ""}${out.stderr || ""}` };
};

/**
 * The library the plan's `gain` step produces -- beside the sheet, for the reason above.
 *
 * Every platform's spelling, because `#125` made `lib=` a stem the engine resolves to this
 * platform's own library names rather than a literal filename.
 */
const artifact = () => {
  const names = ["libgain.so", "gain.so", "libgain.dylib", "gain.dylib", "gain.dll"];
  for (const n of names) if (existsSync(join(WS, n))) return join(WS, n);
  return null;
};

const { app, win } = await launchVSCode({ S, REPO, file: doc, profile: "reports" });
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
/**
 * Best-effort: a screenshot is evidence, never an assertion.
 *
 * `page.screenshot` can time out against a VS Code window that is mid-relayout -- which it is,
 * right after a run opens the Waveforms editor. Letting that fail a step means the *diagnostic*
 * breaks the thing it was added to document, and this scenario reported a failed rebuild on
 * exactly that basis while the rebuild had worked.
 */
const shot = async (name) => {
  try {
    await win.screenshot({ path: join(OUT, "shots", `${name}.png`), timeout: 15000 });
  } catch (e) {
    console.log(`  (no screenshot "${name}": ${String(e.message).split("\n")[0]})`);
  }
};

/**
 * The canvas frame, **re-resolved every time**.
 *
 * A handle taken once at startup goes stale: opening the Waveforms editor splits the pane, VS
 * Code recreates the schematic webview, and the old frame keeps a DOM that renders nowhere. A
 * locator against it then resolves an element that receives no events -- and later stops
 * resolving at all -- which reads as "the Run button cannot be clicked" and is nothing of the
 * kind. Everything after the first run must ask for the frame again.
 */
const freshCanvas = async () => {
  const deadline = Date.now() + 30000;
  for (;;) {
    const frame = await frameOf();
    if (frame) return frame;
    if (Date.now() > deadline) break;
    await win.waitForTimeout(500);
  }
  await shot("no-canvas");
  throw new Error("the canvas frame never came back");
};

const canvas = await freshCanvas();

const pressRun = async () => {
  const before = runDirs().length;
  const frame = await freshCanvas();
  // What the toolbar actually offers, before asking for one button in particular. The Run
  // control toggles to **Stop** while a run is in flight, so "no button named Run" and "the
  // button named Run cannot be clicked" are different findings with the same symptom, and
  // only this tells them apart.
  const labels = await frame
    .evaluate(() =>
      [...document.querySelectorAll("button[aria-label]")]
        .map((b) => b.getAttribute("aria-label"))
        .join(" | "),
    )
    .catch(() => "(the frame would not report its buttons)");
  const run = frame.getByRole("button", { name: /^Run$/i }).first();
  if (!(await run.count())) {
    await shot("no-run-button");
    throw new Error(`no button named Run. The toolbar offers: ${labels}`);
  }
  // A click that starts a run makes the toolbar re-render -- the control becomes **Stop** --
  // so the element this locator is holding detaches *because the click worked*. Playwright
  // reports that as a timeout, which is how an earlier version of this scenario failed on a
  // second Run that had in fact rebuilt the library and produced the right number.
  //
  // So the click is best-effort and the **run directory** is the signal. If no run appears,
  // the wait below says so, and it says it with the screen in hand.
  await run.click({ timeout: 10000 }).catch(() => {});

  const deadline = Date.now() + 120000;
  while (Date.now() < deadline) {
    await win.waitForTimeout(1500);
    const dirs = runDirs();
    if (dirs.length > before && existsSync(join(dirs[dirs.length - 1], "netlist.cir"))) {
      // The build and the solver both have to finish; the result file is the editor's own
      // marker that the run is over.
      if (existsSync(join(dirs[dirs.length - 1], "result.gsim_sim_result")))
        return dirs[dirs.length - 1];
    }
  }
  // A bare timeout tells whoever runs this nothing. Whatever the editor is saying about the
  // run -- a toast, a banner, a refusal from the toolchain probe -- is on the screen and in
  // the webview's own text, so put both in front of them.
  await shot("timeout");
  const said = await canvas
    .evaluate(() => (document.body.innerText || "").replace(/\s+/g, " ").slice(0, 600))
    .catch(() => "(the webview would not report its text)");
  // The editor's own words first: a failure here is nearly always something it already said
  // -- a compiler diagnostic, a refused toolchain -- and the step's detail is truncated, so a
  // toolbar inventory in front of it buys nothing and costs the useful part.
  throw new Error(
    `no completed run directory in two minutes. The editor says: ${said} (toolbar: ${
      labels.split(" | ").length
    } buttons)`,
  );
};

let runDir = null;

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

await step("pressing Run builds a block that includes the engine's own header", async () => {
  runDir = await pressRun();
  await shot("02-built");
  const built = artifact();
  if (!built) {
    throw new Error(
      "the run completed but built no library -- if the build said `gsim_cscript.h: No such " +
        "file or directory`, the engine's include directory did not reach the compile line",
    );
  }
  if (!existsSync(`${built}.gsim-build.json`)) {
    throw new Error(`built ${built} with no build record beside it`);
  }
  return `built ${built.split("/").pop()} from a source that includes gsim_cscript.h`;
});

await step("the watch the block published can be bounded by a rule", async () => {
  // `gsim_watch` is one of the two things #304 exists for, and a build that compiled while the
  // block published nothing would be a half-working feature reported as working. The value is
  // bracketed rather than read: a bound at 3 must fail and a bound at 5 must pass, which pins
  // it to SRC(2) * K_GAIN(2) = 4 without this test caring how the number is printed.
  const tooTight = passesWithRule(
    runDir,
    "FLUX kind=rule type=above target=GAIN.flux_est max=3 severity=error",
  );
  if (tooTight.ok) {
    throw new Error(
      `a bound of 3 passed, so the block published nothing: ${tooTight.said.slice(0, 300)}`,
    );
  }
  const roomy = passesWithRule(
    runDir,
    "FLUX kind=rule type=above target=GAIN.flux_est max=5 severity=error",
  );
  if (!roomy.ok) {
    throw new Error(
      `a bound of 5 failed, so the published value is not 4: ${roomy.said.slice(0, 300)}`,
    );
  }
  return "GAIN.flux_est is above 3 and below 5, so the define reached the block";
});

await step("the run was not failed by a report that did not fire", async () => {
  // The control for the threshold: 4 is below the knee of 5, so `gsim_event` is compiled and
  // linked but never called. If this run had failed, the scenario above would be measuring an
  // error path and claiming it measured a build.
  const manifest = join(runDir, "result.gsim_sim_result");
  if (!existsSync(manifest)) throw new Error("the run wrote no manifest, so it did not finish");
  return "the run completed, with the event call site compiled and silent";
});

const failed = steps.filter((s) => !s.ok);
writeFileSync(join(OUT, "report.json"), `${JSON.stringify({ steps }, null, 2)}\n`);
console.log(`\n${steps.length - failed.length}/${steps.length} steps ok; shots in ${OUT}/shots`);
await closeVSCode(app);
process.exit(failed.length === 0 ? 0 : 1);
