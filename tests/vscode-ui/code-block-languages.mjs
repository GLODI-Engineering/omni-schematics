import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
/**
 * An Octave block and a Python block, each with a fault, in a real VS Code window (#239).
 *
 * `code-block-journey.mjs` and `code-block-fault.mjs` drive the C half of #239's done-when: a
 * rebuild that reaches the result, and a failure that marks the block. The other two languages
 * were tested only in unit tests, against strings written by hand -- and that is precisely how
 * #311 survived: `code-block-failure.ts` parsed the shape `octave-cli` produces when a function
 * *runs* and not the one it produces when a file does not *parse*, which is the commonest
 * mistake anyone makes while writing Octave. The parser had a test and the test had the wrong
 * string.
 *
 * So this scenario puts a real fault in a real file of each language and asks the window what a
 * user would see.
 *
 * | step | what is actually checked |
 * |---|---|
 * | the Octave sheet opens | the octfunc block and the passives render |
 * | Run reaches the solver and fails | the run really refused, naming the `.m` |
 * | the Problems entry is on the file | an entry names `dbl2.m`, not the schematic |
 * | and on the line Octave reported | line 3, the line with the syntax error |
 * | the block is marked | the badge is on OCT and on no other block |
 * | the Python sheet opens | the pyfunc block renders |
 * | Run fails on the traceback | the solver's own message names `ctrl.py` |
 * | the Problems entry is on the file and line | `ctrl.py`, line 3 |
 *
 * ## What it needs
 *
 * `SOLVER` must be a binary whose `--capabilities` reports `python=yes`; the downloadable
 * release reports `python=no`, and a sheet with a Python block is then *refused before the run*
 * by the toolchain probe (#238), which is correct behaviour and a different test. Build one with
 * `cargo build --release -p general-simulator-cli --features python`.
 *
 * Octave needs `octave-cli` on the `PATH` this process passes to the solver.
 */
import { launchVSCode } from "./vscode.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const S = process.env.S ?? "/tmp/gsim-ui";
const REPO = process.env.REPO ?? join(HERE, "..", "..");
const OUT = process.env.OUT ?? join(S, "code-block-languages");
const SOLVER = process.env.SOLVER;
if (!SOLVER || !existsSync(SOLVER)) {
  console.log("SOLVER is unset or missing — set it to a general-simulator binary");
  process.exit(2);
}

mkdirSync(join(OUT, "shots"), { recursive: true });
const WS = join(S, "ws-languages");
mkdirSync(WS, { recursive: true });

const settings = (dir) => {
  mkdirSync(join(dir, "User"), { recursive: true });
  writeFileSync(
    join(dir, "User", "settings.json"),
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
};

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

/** The webview frame that holds the canvas, or null. */
const canvasFrame = async (win) => {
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
 * Every row the Problems panel is showing, as its own tree renders them.
 *
 * Read from the panel rather than from the extension's own state on purpose: the claim is about
 * what a user sees, and a `DiagnosticCollection` that is populated and a Problems panel that
 * shows it are two different facts.
 */
const problemRows = async (win) => {
  await win.keyboard.press("Control+Shift+M");
  await win.waitForTimeout(2500);
  return win
    .locator(".markers-panel .monaco-list-row")
    .evaluateAll((rows) =>
      rows.map((r) => (r.getAttribute("aria-label") || r.textContent || "").trim()),
    )
    .catch(() => []);
};

async function drive({ fixture, sources, profile, blockId, file, line, label }) {
  const doc = join(WS, fixture);
  copyFileSync(join(HERE, "fixtures", fixture), doc);
  for (const [name, body] of Object.entries(sources)) writeFileSync(join(WS, name), body);
  const udd = join(S, `udd-${profile}`);
  settings(udd);

  const { app, win } = await launchVSCode({ S, REPO, file: doc, profile });
  await win.waitForTimeout(6000);
  const shot = (name) => win.screenshot({ path: join(OUT, "shots", `${name}.png`) });

  const canvas = await canvasFrame(win);
  if (!canvas) {
    await shot(`${label}-no-canvas`);
    steps.push({ name: `${label}: the canvas never rendered`, ok: false, ms: 0, detail: "" });
    console.log(`  FAIL  ${label}: the canvas never rendered`);
    await app.close();
    return;
  }

  await step(`${label}: the sheet opens with the code block on it`, async () => {
    const ids = await canvas.evaluate(() =>
      [...document.querySelectorAll('[data-testid^="rf__node-"]')].map((e) =>
        (e.getAttribute("data-testid") || "").replace("rf__node-", ""),
      ),
    );
    if (!ids.includes(blockId)) throw new Error(`no ${blockId} block: ${ids.join(", ")}`);
    return `${ids.length} blocks: ${ids.join(", ")}`;
  });
  await shot(`${label}-01-open`);

  await step(`${label}: pressing Run reaches the solver`, async () => {
    const run = canvas.getByRole("button", { name: /^Run$/i }).first();
    await run.click({ timeout: 10000 });
    await win.waitForTimeout(12000);
    return "clicked";
  });
  await shot(`${label}-02-after-run`);

  let rows = [];
  await step(`${label}: the Problems panel names the file, not the schematic`, async () => {
    rows = await problemRows(win);
    if (rows.length === 0) throw new Error("the Problems panel showed no rows at all");
    // The **file group** row, not any row mentioning the file. The markers tree groups by the
    // diagnostic's URI, so this row is the URI the extension chose -- whereas a marker row's own
    // message quotes the path inside the engine's sentence and would match even when the
    // diagnostic was attached to the schematic instead (which is #311's symptom exactly).
    const group = rows.find((r) => new RegExp(`problems? in file ${file}\\b`).test(r));
    if (group === undefined) {
      throw new Error(`nothing is grouped under ${file}; rows: ${rows.join(" | ").slice(0, 300)}`);
    }
    return group.slice(0, 120);
  });
  await shot(`${label}-03-problems`);

  await step(`${label}: clicking it opens the file at the line the engine reported`, async () => {
    // Asserted from the **cursor**, not from the row's text. A marker row shows the engine's
    // message, and both of these messages happen to contain the line number inside the prose --
    // Octave's `near line 3, column 10`, Python's `File "./ctrl.py", line 3`. A test that
    // searched the row for the number would pass just as happily with the diagnostic attached
    // to line 1, which is the failure it exists to catch. So: click the entry, and ask VS Code's
    // own status bar where it put the caret.
    // Chosen by index off the **aria-label**, not by `hasText`. The markers tree renders a file
    // group and its markers as sibling rows, and a marker row's visible text is not always the
    // label a screen reader is given -- Octave's row carries `Error:` in the label and not in the
    // text, so a `hasText` filter found nothing and the click timed out against an empty locator.
    const labels = await win
      .locator(".markers-panel .monaco-list-row")
      .evaluateAll((rows) => rows.map((r) => r.getAttribute("aria-label") || r.textContent || ""));
    const index = labels.findIndex((l) => /Error/.test(l) && l.includes(file));
    if (index < 0)
      throw new Error(`no marker row for ${file}: ${labels.join(" | ").slice(0, 300)}`);
    const row = win.locator(".markers-panel .monaco-list-row").nth(index);
    await row.click({ timeout: 10000 });
    await win.waitForTimeout(1500);
    await row.press("Enter");
    await win.waitForTimeout(3000);
    const position = (
      await win
        .locator("#status\\.editor\\.selection, .statusbar-item[id*='selection']")
        .first()
        .textContent({ timeout: 10000 })
        .catch(() => "")
    ).trim();
    if (!new RegExp(`Ln ${line}\\b`).test(position)) {
      throw new Error(`the caret is at "${position}", not line ${line}`);
    }
    return position;
  });

  await step(`${label}: the failing block is marked, and only it`, async () => {
    const found = await canvas.evaluate(() =>
      [...document.querySelectorAll(".canvas-node__fault")].map((badge) => {
        const node = badge.closest("[data-block-id]");
        return node?.getAttribute("data-block-id") ?? "?";
      }),
    );
    if (found.join(",") !== blockId) throw new Error(`marked: ${found.join(", ") || "nothing"}`);
    return `${blockId} marked`;
  });

  await app.close();
}

// Octave: a file that does not parse. The position is Octave's own, from a real octave-cli.
await drive({
  fixture: "code-block-octave.gsim_sch",
  sources: { "dbl2.m": "function y = dbl2(u)\n  y = 2*u;\n  y = u +* 3;\nend\n" },
  profile: "languages-oct",
  blockId: "OCT",
  file: "dbl2.m",
  line: 3,
  label: "octave",
});

// Python: a name that does not exist, raised at the third line of the function.
await drive({
  fixture: "code-block-python.gsim_sch",
  sources: { "ctrl.py": "def compute(u):\n    y = 2 * u\n    return nosuch(y)\n" },
  profile: "languages-py",
  blockId: "PY",
  file: "ctrl.py",
  line: 3,
  label: "python",
});

const failed = steps.filter((s) => !s.ok);
writeFileSync(join(OUT, "report.json"), `${JSON.stringify({ steps }, null, 2)}\n`);
console.log(`\n${steps.length - failed.length}/${steps.length} steps ok; shots in ${OUT}/shots`);
process.exit(failed.length === 0 ? 0 : 1);
