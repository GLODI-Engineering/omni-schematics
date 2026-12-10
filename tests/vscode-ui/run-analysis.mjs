import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
/**
 * Run is a split button, in a real VS Code window (#393).
 *
 * The unit tests hold the menu's contents and that an entry calls `triggerRun(id)`. They cannot
 * say whether the arrow is on screen beside Run, whether its list opens over the canvas rather
 * than clipped inside the toolbar, or whether an analysis chosen there runs the way Run does --
 * compiled, its code blocks built, its own window sent to the solver. That last part is the
 * issue's Done-when, and it is a claim about the whole chain.
 *
 * The sheet is `code-block-journey`'s: a `cscript` block whose library the sheet's own build plan
 * makes from `gain.c`. It declares two transients that differ only in length: `tran` (50 µs, the
 * default) and `tran_long` (1 ms). At a 10 µs step the second returns twenty times the samples
 * of the first, and the toast a finished run raises says how many.
 *
 * | step | what is actually checked |
 * |---|---|
 * | the sheet opens | the cscript block renders, no library exists yet |
 * | the arrow is beside Run | a pinned control named for what it does |
 * | it lists the analyses | both, in order, the default marked |
 * | choosing `tran_long` runs it | the library is built by that run |
 * | Run's face still runs the default | a much smaller sample container than tran_long's |
 */
import { closeVSCode, launchVSCode } from "./vscode.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const S = process.env.S ?? "/tmp/gsim-ui";
const REPO = process.env.REPO ?? join(HERE, "..", "..");
const OUT = process.env.OUT ?? join(S, "run-analysis");
const SOLVER = process.env.SOLVER;
if (!SOLVER || !existsSync(SOLVER)) {
  console.log("SOLVER is unset or missing — set it to a general-simulator binary");
  process.exit(2);
}
const CC = ["cc", "gcc", "clang"].find(
  (c) => spawnSync(c, ["--version"], { encoding: "utf8" }).status === 0,
);
if (!CC) {
  console.log("skipping: no C compiler on this machine, and this scenario builds one");
  process.exit(0);
}

// Its own workspace: its premise is a library that does not exist yet.
const WS = join(S, "ws-run-analysis");
mkdirSync(join(OUT, "shots"), { recursive: true });
mkdirSync(WS, { recursive: true });
mkdirSync(join(S, "udd-run-analysis", "User"), { recursive: true });
writeFileSync(
  join(S, "udd-run-analysis", "User", "settings.json"),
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

// The journey's sheet, with a second analysis beside its own.
const sheet = JSON.parse(
  readFileSync(join(HERE, "fixtures", "code-block-journey.gsim_sch"), "utf8"),
);
sheet.model.simulation = {
  ...sheet.model.simulation,
  default_analysis: "tran",
  analyses: [
    { id: "tran", type: "TRAN", t_end: 5e-5, t_step: 1e-5 },
    { id: "tran_long", type: "TRAN", t_end: 1e-3, t_step: 1e-5 },
  ],
};
const doc = join(WS, "run-analysis.gsim_sch");
writeFileSync(doc, `${JSON.stringify(sheet, null, 2)}\n`);

// The block's source, as `code-block-journey.mjs` writes it (see there for why it declares the
// ABI itself and leaves K_GAIN undefaulted).
writeFileSync(
  join(WS, "gain.c"),
  `/* Written by the #393 scenario. */
int cscript_arity(int *i, int *o) { *i = 1; *o = 1; return 0; }
void *cscript_start(void) { return 0; }
void cscript_free(void *s) { (void)s; }
void *cscript_clone(void *s) { (void)s; return 0; }
void cscript_output(void *s, const double *in, int n, double dt, double *out, int m) {
  (void)s; (void)n; (void)dt; (void)m;
  out[0] = in[0] * (double)(K_GAIN);
}
`,
);

const ARTIFACT_NAMES = ["libgain.so", "gain.so", "libgain.dylib", "gain.dylib", "gain.dll"];
for (const n of [...ARTIFACT_NAMES, ...ARTIFACT_NAMES.map((n) => `${n}.gsim-build.json`)]) {
  rmSync(join(WS, n), { force: true });
}
const artifact = () => {
  for (const n of ARTIFACT_NAMES) if (existsSync(join(WS, n))) return join(WS, n);
  return null;
};

const STARTED = Date.now();
const runDirs = () => {
  const roots = [join(WS, ".gsim", "runs"), join(tmpdir(), "omni-schematics-runs")];
  const found = [];
  for (const root of roots) {
    if (!existsSync(root)) continue;
    for (const name of readdirSync(root)) {
      const p = join(root, name);
      if (statSync(p).isDirectory() && statSync(p).mtimeMs >= STARTED) found.push(p);
    }
  }
  return found;
};

/** The newest run directory with a result in it, after `before` of them existed; waited for. */
const finishedRun = async (before, timeoutMs = 120000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const dirs = runDirs().sort((a, b) => statSync(a).mtimeMs - statSync(b).mtimeMs);
    const dir = dirs[dirs.length - 1];
    if (dirs.length > before && existsSync(join(dir, "result.gsim_sim_result"))) {
      const samples = readdirSync(dir).find((f) => f.endsWith(".gsim_samples"));
      if (samples) return { dir, bytes: statSync(join(dir, samples)).size };
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error("no finished run directory appeared");
};

const steps = [];
const step = async (name, fn) => {
  const t0 = Date.now();
  try {
    const detail = await fn();
    steps.push({ name, ok: true, ms: Date.now() - t0, detail: detail ?? "" });
    console.log(`  ok    ${name}${detail ? ` — ${detail}` : ""}`);
  } catch (e) {
    steps.push({ name, ok: false, ms: Date.now() - t0, detail: String(e.message).slice(0, 1200) });
    console.log(`  FAIL  ${name} — ${String(e.message).slice(0, 1200)}`);
  }
};

const { app, win } = await launchVSCode({ S, REPO, file: doc, profile: "run-analysis" });
await win.waitForTimeout(6000);

/**
 * `frame.evaluate` with a deadline. Against a webview VS Code has just replaced, an evaluate can
 * neither resolve nor reject, and one such call hung an earlier version of this scenario for ten
 * minutes with nothing on screen to say why.
 */
const within = (promise, ms = 3000) =>
  Promise.race([promise, new Promise((_, no) => setTimeout(() => no(new Error("timed out")), ms))]);

const shot = async (name) => {
  try {
    await win.screenshot({ path: join(OUT, "shots", `${name}.png`), timeout: 15000 });
  } catch (e) {
    console.log(`  (no screenshot "${name}": ${String(e.message).split("\n")[0]})`);
  }
};

// Re-resolved every time, for the reason `code-block-journey.mjs` gives: a run opens the
// Waveforms editor, and VS Code recreates the schematic webview when the pane splits.
const canvasFrame = async () => {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    for (const f of win.frames()) {
      if (!(f.url() || "").includes("vscode-webview")) continue;
      const ok = await within(
        f.evaluate(() => Boolean(document.querySelector('[data-testid="canvas-surface"]'))),
      ).catch(() => false);
      if (ok) return f;
    }
    await win.waitForTimeout(500);
  }
  await shot("no-canvas");
  throw new Error("the canvas frame never came back");
};

/** The "Simulation finished" toast's sample count, waited for. */
const finishedSamples = async (frame, timeoutMs = 120000) => {
  const deadline = Date.now() + timeoutMs;
  let last = [];
  while (Date.now() < deadline) {
    const f = await canvasFrame().catch(() => frame);
    last = await f
      .evaluate(() =>
        [...document.querySelectorAll("[aria-live] output")].map((o) => o.textContent),
      )
      .catch(() => last);
    const done = last.find((t) => /Simulation finished/.test(t ?? ""));
    if (done) {
      const m = /(\d+) samples/.exec(done);
      if (!m) throw new Error(`the run finished without a sample count: ${done}`);
      return { samples: Number(m[1]), toast: done };
    }
    if (last.some((t) => /fail|error|refus/i.test(t ?? ""))) {
      throw new Error(`the run did not finish: ${last.join(" | ")}`);
    }
    await win.waitForTimeout(250);
  }
  throw new Error(`no finished toast; last toasts: ${last.join(" | ") || "none"}`);
};

/** Until the last run's toast has gone on its own (5 s), so the next one cannot be mistaken for it. */
const toastsGone = async () => {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const f = await canvasFrame();
    const left = await within(
      f.evaluate(() => document.querySelectorAll("[aria-live] output").length),
    ).catch(() => -1);
    if (left === 0) return;
    await win.waitForTimeout(500);
  }
  throw new Error("the previous run's toast never cleared");
};

await step("the sheet opens, and no library exists yet", async () => {
  const f = await canvasFrame();
  const ids = await f.evaluate(() =>
    [...document.querySelectorAll('[data-testid^="rf__node-"]')].map((e) =>
      (e.getAttribute("data-testid") || "").replace("rf__node-", ""),
    ),
  );
  if (!ids.includes("GAIN")) throw new Error(`GAIN is not on the canvas: ${ids.join(", ")}`);
  if (artifact()) throw new Error(`a library is already there: ${artifact()}`);
  await shot("01-sheet");
  return `${ids.length} blocks`;
});

await step("the arrow is beside Run, pinned", async () => {
  const f = await canvasFrame();
  const info = await f.evaluate(() => {
    const run = [...document.querySelectorAll(".main-toolbar button")].find(
      (b) => b.getAttribute("aria-label") === "Run",
    );
    const arrow = document.querySelector('button[aria-label="Choose an analysis to run"]');
    if (!run || !arrow) return null;
    const r = run.getBoundingClientRect();
    const a = arrow.getBoundingClientRect();
    return {
      adjacent: run.nextElementSibling === arrow,
      gap: Math.round(a.left - r.right),
      sameRow: Math.abs(a.top - r.top) < 2,
      pinned: arrow.hasAttribute("data-toolbar-pin"),
      visible: a.width > 0 && a.height > 0,
    };
  });
  if (!info) throw new Error("no Run button, or no arrow beside it");
  if (!info.adjacent || !info.sameRow || !info.visible || !info.pinned) {
    throw new Error(JSON.stringify(info));
  }
  return `next to Run (gap ${info.gap}px), pinned`;
});

await step("it lists the sheet's analyses, the default marked", async () => {
  const f = await canvasFrame();
  await f.locator('button[aria-label="Choose an analysis to run"]').click({ timeout: 10000 });
  await f.locator('[role="menu"][aria-label="Run an analysis"]').waitFor({ timeout: 5000 });
  await shot("02-menu");
  const items = await f.evaluate(() =>
    [
      ...document.querySelectorAll('[role="menu"][aria-label="Run an analysis"] [role="menuitem"]'),
    ].map((b) => ({ text: b.textContent, pressed: b.getAttribute("aria-pressed") === "true" })),
  );
  const texts = items.map((i) => i.text);
  const want = ["tran — transient, 50µs", "tran_long — transient, 1ms"];
  if (JSON.stringify(texts) !== JSON.stringify(want)) throw new Error(JSON.stringify(texts));
  if (!items[0].pressed || items[1].pressed) throw new Error(`marks: ${JSON.stringify(items)}`);
  // Not clipped by the toolbar row, which is a scroll container: the list is a portal on the
  // body, hangs below Run, and has the height of its entries.
  const box = await f.evaluate(() => {
    const m = document.querySelector('[role="menu"][aria-label="Run an analysis"]');
    const run = [...document.querySelectorAll(".main-toolbar button")].find(
      (b) => b.getAttribute("aria-label") === "Run",
    );
    const a = m?.getBoundingClientRect();
    const r = run?.getBoundingClientRect();
    return a && r
      ? { onBody: m.parentElement === document.body, top: a.top, runBottom: r.bottom, h: a.height }
      : null;
  });
  if (!box || !box.onBody || box.top < box.runBottom || box.h < 40) {
    throw new Error(`menu box ${JSON.stringify(box)}`);
  }
  return texts.join(" / ");
});

let longRun = null;
await step("choosing tran_long builds the code block and runs 1 ms", async () => {
  const f = await canvasFrame();
  const before = runDirs().length;
  await f
    .getByRole("menuitem", { name: /tran_long/ })
    .click({ timeout: 10000 })
    .catch(() => {});
  const { samples, toast } = await finishedSamples(f);
  await shot("03-tran-long");
  const lib = artifact();
  if (!lib) throw new Error("the run finished but no library was built");
  if (statSync(lib).mtimeMs < STARTED) throw new Error("the library predates this scenario");
  longRun = await finishedRun(before);
  // 1 ms at 10 µs: about 100 samples. The toast is the editor's own count of them.
  if (samples < 95 || samples > 105)
    throw new Error(`1 ms at 10 µs should be ~100 samples: ${toast}`);
  return `${toast}; built ${lib.split("/").pop()}; ${longRun.bytes} bytes of samples`;
});

await step("Run's own face still runs the default, 50 µs", async () => {
  await toastsGone();
  const f = await canvasFrame();
  const before = runDirs().length;
  // Best-effort, for the reason `code-block-journey.mjs` gives: the click starts a run, Run
  // re-renders as Stop, and Playwright reports the detached element as a timeout.
  await f
    .getByRole("button", { name: /^Run$/ })
    .first()
    .click({ timeout: 10000 })
    .catch(() => {});
  // Read from disk, not from the window. Under Xvfb the VS Code window stops painting once a
  // second run re-lays out the Waveforms pane -- `code-block-journey.mjs` meets the same thing on
  // its own second run -- and a webview that does not paint cannot be asked for its toast.
  const run = await finishedRun(before);
  await shot("04-tran-default");
  if (!longRun)
    throw new Error("the tran_long run was not recorded, so there is nothing to compare");
  // A twentieth of the window is a twentieth of the samples. The container has a fixed header and
  // a pyramid on top, so its size does not shrink twenty times, but it cannot come close.
  const ratio = longRun.bytes / run.bytes;
  if (!(ratio > 3)) {
    throw new Error(
      `tran_long wrote ${longRun.bytes} bytes and this run ${run.bytes}: not the shorter window`,
    );
  }
  return `${run.bytes} bytes of samples against tran_long's ${longRun.bytes} (x${ratio.toFixed(1)})`;
});

const failed = steps.filter((s) => !s.ok);
writeFileSync(join(OUT, "report.json"), `${JSON.stringify({ steps }, null, 2)}\n`);
console.log(`\n${steps.length - failed.length}/${steps.length} steps ok; shots in ${OUT}/shots`);
await closeVSCode(app);
process.exit(failed.length === 0 ? 0 : 1);
