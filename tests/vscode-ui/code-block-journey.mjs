import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
/**
 * #239's own closing condition, in a real VS Code window: pressing Run rebuilds a C block and
 * **the result reflects the edited source**.
 *
 * Every piece of the epic is unit-tested, and `code-build-real.test.ts` even builds a real
 * shared library with a real compiler. None of that answers the question the epic actually
 * asks, which is about the whole chain at once: a user edits a `.c` file, presses Run, and gets
 * a number computed by the code they just wrote rather than by the library still on disk. That
 * is the exact failure #235 was filed for -- a stale library running while the run reports
 * success -- and it is invisible to every test that stops at the build.
 *
 * The sheet carries its own build plan: one `shared-library` step from `gain.c`, with the
 * sheet's `k_gain` parameter handed to the compiler as `-DK_GAIN`. So the run also proves the
 * define arrives from the same parameter table the netlist is generated from, which is the
 * design decision the whole feature rests on.
 *
 * | step | what is actually checked |
 * |---|---|
 * | the sheet opens | the cscript block and the passives render |
 * | the first Run builds | an artifact exists where none did |
 * | the first result | the number is `SRC * K_GAIN`, so the define arrived |
 * | the source is edited | the `.c` on disk now computes twice as much |
 * | the second Run rebuilds | the artifact is newer than the edit |
 * | the second result | the number doubled, so the *edited* source ran |
 *
 * The numbers are read by running the solver on the netlist the editor itself wrote, in the
 * directory the editor itself built into -- so `lib=./gain` resolves to the editor's own
 * artifact. That keeps the scenario independent of the samples container's binary format while
 * still measuring the editor's own product.
 */
import { closeVSCode, launchVSCode } from "./vscode.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const S = process.env.S ?? "/tmp/gsim-ui";
const REPO = process.env.REPO ?? join(HERE, "..", "..");
const OUT = process.env.OUT ?? join(S, "code-block-journey");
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
mkdirSync(join(S, "udd-journey", "User"), { recursive: true });
writeFileSync(
  join(S, "udd-journey", "User", "settings.json"),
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

const doc = join(WS, "code-block-journey.gsim_sch");
copyFileSync(join(HERE, "fixtures", "code-block-journey.gsim_sch"), doc);

/** The block's source, beside the sheet, as `sources` in the plan is resolved. */
const SOURCE = join(WS, "gain.c");
const sourceWith = (stages) => `/* Written by the #239 acceptance scenario. */

/* Declared here rather than included from the engine's \`gsim_cscript.h\`, which is what the
   editor's own generated stub does -- and has to: the header ships beside the solver binary,
   the plan's \`includes\` are relative to the schematic and may not escape it, and nothing puts
   the engine's include directory on the compile line. A fixture that included it would be
   testing that gap instead of this scenario's subject. */
int cscript_arity(int *i, int *o) { *i = 1; *o = 1; return 0; }
void *cscript_start(void) { return 0; }
void cscript_free(void *s) { (void)s; }
/* Required for the adaptive path: the engine clones a block's state to try a step it may
   reject. A stateless block still has to say it can be cloned. */
void *cscript_clone(void *s) { (void)s; return 0; }

/* K_GAIN arrives as a -D from the sheet's own parameter table. Not defaulted on purpose: if
   the build fails to pass it, this does not compile -- the refusal the design asks for rather
   than a silent guess. */
void cscript_output(void *s, const double *in, int n, double dt, double *out, int m) {
  (void)s; (void)n; (void)dt; (void)m;
  out[0] = in[0] * (double)(K_GAIN) * ${stages}.0;
}
`;
writeFileSync(SOURCE, sourceWith(1));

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
 * The GAIN column of the netlist the editor wrote, computed by the artifact the editor built.
 *
 * Run from the **schematic's** directory, not the run directory. The engine is spawned where
 * the sheet lives (#175), so that is where a relative `lib=./gain` resolves and where the
 * builder puts its artifact -- the run directory holds only the netlist, the samples and the
 * manifest. Getting this wrong is what made an earlier version of this scenario report that
 * the editor had built nothing, while `libgain.so` sat beside the sheet with its build record.
 */
const gainFrom = (dir) => {
  const netlist = join(dir, "netlist.cir");
  if (!existsSync(netlist)) throw new Error(`the editor wrote no netlist in ${dir}`);
  const out = spawnSync(
    SOLVER,
    [netlist, "--mode", "transient", "--tfinal", "5e-5", "--dt", "1e-5", "--format", "csv"],
    { cwd: WS, encoding: "utf8" },
  );
  const rows = (out.stdout || "").trim().split("\n");
  if (rows.length < 2) throw new Error(`no samples: ${(out.stderr || "").slice(0, 200)}`);
  const header = rows[0].split(",");
  const col = header.indexOf("GAIN");
  if (col < 0) throw new Error(`no GAIN column in ${header.join(",")}`);
  return Number(rows[1].split(",")[col]);
};

/**
 * The library the plan's `gain` step produces -- beside the sheet, for the reason above.
 *
 * Every platform's spelling, because `#125` made `lib=` a stem the engine resolves to this
 * platform's own library names rather than a literal filename.
 */
const ARTIFACT_NAMES = ["libgain.so", "gain.so", "libgain.dylib", "gain.dylib", "gain.dll"];

const artifact = () => {
  for (const n of ARTIFACT_NAMES) if (existsSync(join(WS, n))) return join(WS, n);
  return null;
};

/**
 * The library this scenario is about to build, removed before it builds it.
 *
 * Without this the scenario passes exactly once per machine: "no artifact exists before the
 * first Run" is a true statement about a clean `/tmp` and a false one about any directory this
 * scenario has already run in, so the second run reports a failure that says nothing about the
 * editor. A scenario that is not re-runnable is a scenario nobody runs twice, which is most of
 * the value of having it.
 *
 * The build record goes too: it is what the next step reads to prove the build happened, and a
 * record left behind from an earlier run would prove the wrong one.
 */
for (const n of [...ARTIFACT_NAMES, ...ARTIFACT_NAMES.map((n) => `${n}.gsim-build.json`)]) {
  rmSync(join(WS, n), { force: true });
}

const { app, win } = await launchVSCode({ S, REPO, file: doc, profile: "journey" });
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

let firstDir = null;
let firstGain = null;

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

await step("no artifact exists before the first Run", async () => {
  const found = artifact();
  if (found) throw new Error(`already built: ${found}`);
  return "nothing built yet";
});

await step("pressing Run builds the block and completes a run", async () => {
  firstDir = await pressRun();
  await shot("02-first-run");
  const built = artifact();
  if (!built) throw new Error(`the run completed but built no library beside ${WS}`);
  // Decision 0009 has the build write a record beside its artifact, carrying the resolved
  // defines themselves. Its presence here is what makes a later mismatch answerable.
  if (!existsSync(`${built}.gsim-build.json`)) {
    throw new Error(`built ${built} with no build record beside it`);
  }
  return `built ${built.split("/").pop()} with its build record`;
});

await step("the result carries the sheet's own parameter as a define", async () => {
  firstGain = gainFrom(firstDir);
  // SRC is 2 and k_gain is 3, so an arriving define gives 6. A build that dropped it would
  // not have compiled at all, which is the point of not defaulting K_GAIN in the source.
  if (Math.abs(firstGain - 6) > 1e-9) throw new Error(`GAIN is ${firstGain}, expected 2 * 3 = 6`);
  return `GAIN = ${firstGain} = SRC(2) * K_GAIN(3)`;
});

await step("the source is edited to compute twice as much", async () => {
  await win.waitForTimeout(1200); // so a one-second mtime granularity cannot hide the edit
  writeFileSync(SOURCE, sourceWith(2));
  return "gain.c now multiplies by 2 * K_GAIN";
});

let secondDir = null;

await step("pressing Run again rebuilds, rather than running the library on disk", async () => {
  const editedAt = statSync(SOURCE).mtimeMs;
  secondDir = await pressRun();
  await shot("03-second-run");
  const built = artifact();
  if (!built) throw new Error(`the second run built no library beside ${WS}`);
  const builtAt = statSync(built).mtimeMs;
  if (builtAt < editedAt) {
    throw new Error(
      `the library is older than the edit (built ${new Date(builtAt).toISOString()}, edited ${new Date(editedAt).toISOString()}) -- a stale library ran`,
    );
  }
  return "the library is newer than the edit";
});

await step("the result reflects the edited source, which is #239's closing claim", async () => {
  const secondGain = gainFrom(secondDir);
  if (Math.abs(secondGain - 12) > 1e-9) {
    throw new Error(
      `GAIN is ${secondGain}, expected 12 -- the first run gave ${firstGain}, so the edit did not reach the result`,
    );
  }
  return `GAIN = ${firstGain} before the edit, ${secondGain} after`;
});

const failed = steps.filter((s) => !s.ok);
writeFileSync(join(OUT, "report.json"), `${JSON.stringify({ steps }, null, 2)}\n`);
console.log(`\n${steps.length - failed.length}/${steps.length} steps ok; shots in ${OUT}/shots`);
await closeVSCode(app);
process.exit(failed.length === 0 ? 0 : 1);
