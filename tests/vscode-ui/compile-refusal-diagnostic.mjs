import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
/**
 * A compile refusal says which block, and says it from the engine's record (#356).
 *
 * `code-block-fault.mjs` drives the *solver* failure path: a run happens, a transcript comes
 * back, blocks are marked from it. This drives the other one — the refusal that produces **no
 * run at all**. `compile()` returns `Err` inside the webview, nothing is ever posted to the
 * solver, and until #356 the canvas worked out which block to outline by running
 * `/define '([^']+)'/` over the compiler's English sentence.
 *
 * The engine now throws an L4 diagnostic record (gsim-core#155, #156) and the editor reads
 * `where.blocks`. That is a claim about what a user sees, so it is watched in a real window:
 *
 * | step | what is actually checked |
 * |---|---|
 * | the sheet opens | the blocks render, nothing is marked yet |
 * | Run is refused | the toast names the refusal rather than a run starting |
 * | the right block is marked | the badge is on `vin` — `where.blocks` — and on no other |
 * | the Problems entry is the record | its text, its `fields`, and its **code** are all there |
 * | no run happened | no result file was written: this never reached a solver |
 *
 * The last row matters for the same reason it does in `code-block-refusal.mjs`: an editor that
 * shows the right message and starts a run anyway has not refused anything.
 *
 * ## No solver binary required
 *
 * Deliberately: the compile is in the editor (#158), ahead of everything the host does, so this
 * scenario exercises a path a machine with no engine installed still takes. `SOLVER` is honoured
 * when it is set, and its absence is not a skip.
 *
 * ## The sheet is generated, not committed
 *
 * `examples/buck_converter.gsim_sch` with the one wire that reaches `vin.p` deleted. Generated
 * here rather than kept as a fixture so there is one copy of the circuit, and because the
 * mutation *is* the test: a fixture would hide which single edit makes it refuse.
 *
 * A **floating port** rather than an unknown block type on purpose, though both refuse with a
 * record naming `vin`. An unknown type draws as the canvas's "unknown block" placeholder, which
 * is a different node with no symbol and no fault badge — so that case would check the
 * placeholder's styling rather than the mark this issue is about. A floating port leaves every
 * symbol drawn exactly as the user left it, and the only thing that changes is the badge.
 */
import { launchVSCode } from "./vscode.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const S = process.env.S ?? "/tmp/gsim-ui";
const REPO = process.env.REPO ?? join(HERE, "..", "..");
const OUT = process.env.OUT ?? join(S, "compile-refusal-diagnostic");
const SOLVER = process.env.SOLVER;

/** The block and port the engine's record will name — `where.blocks` and `where.port`. */
const BROKEN_BLOCK = "vin";
const BROKEN_PORT = "p";
/** The L4 code the Problems entry must carry, from `gsim-core`'s `docs/contract/codes.json`. */
const EXPECTED_CODE = "floating-port";

mkdirSync(join(OUT, "shots"), { recursive: true });
const WS = join(S, "ws-compile-refusal");
mkdirSync(WS, { recursive: true });
mkdirSync(join(S, "udd-compile-refusal", "User"), { recursive: true });
writeFileSync(
  join(S, "udd-compile-refusal", "User", "settings.json"),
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
      ...(SOLVER ? { "omniSchematics.generalSimulatorPath": SOLVER } : {}),
    },
    null,
    2,
  ),
);

const doc = join(WS, "compile-refusal.gsim_sch");
{
  const source = JSON.parse(
    readFileSync(join(REPO, "examples", "buck_converter.gsim_sch"), "utf8"),
  );
  if (!source.model.blocks.some((b) => b.id === BROKEN_BLOCK)) {
    throw new Error(`the example has no block '${BROKEN_BLOCK}' to break`);
  }
  const touches = (end) => end.block === BROKEN_BLOCK && end.port === BROKEN_PORT;
  const kept = source.model.wires.filter((w) => !touches(w.from) && !touches(w.to));
  if (kept.length === source.model.wires.length) {
    throw new Error(`no wire reaches ${BROKEN_BLOCK}.${BROKEN_PORT}; the example changed`);
  }
  source.model.wires = kept;
  writeFileSync(doc, `${JSON.stringify(source, null, 2)}\n`);
}
// A second sheet beside it, untouched, only so the shot of the Problems panel is read against a
// workspace that has something else in it. Cheap, and it catches an entry attached to the wrong
// file.
copyFileSync(join(REPO, "examples", "boost_converter.gsim_sch"), join(WS, "untouched.gsim_sch"));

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

const { app, win } = await launchVSCode({ S, REPO, file: doc, profile: "compile-refusal" });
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

await step("the sheet opens, with nothing marked", async () => {
  const ids = await canvas.evaluate(() =>
    [...document.querySelectorAll('[data-testid^="rf__node-"]')].map((e) =>
      (e.getAttribute("data-testid") || "").replace("rf__node-", ""),
    ),
  );
  if (!ids.includes(BROKEN_BLOCK)) {
    throw new Error(`'${BROKEN_BLOCK}' is not on the canvas: ${ids.join(", ")}`);
  }
  const found = await marks(canvas);
  if (found.length > 0) throw new Error(`already marked: ${JSON.stringify(found)}`);
  await shot("01-sheet");
  return `${ids.length} blocks, no badges`;
});

await step("pressing Run is refused rather than starting one", async () => {
  const run = canvas.getByRole("button", { name: /^Run$/i }).first();
  if (!(await run.count())) throw new Error("no Run button on the toolbar");
  await run.click({ timeout: 10000 });
  await win.waitForTimeout(3000);
  await shot("02-refused");
  // `ToastHost` renders an `aria-live` region of `<output>` elements -- the accessible shape,
  // which is also the one a test can find without a class name to go stale.
  const toast = await canvas
    .evaluate(() =>
      [...document.querySelectorAll('[aria-live="polite"] output')]
        .map((e) => e.textContent ?? "")
        .join(" | "),
    )
    .catch(() => "");
  if (!/did not compile/i.test(toast)) {
    throw new Error(`the toast does not name the refusal: ${toast.slice(0, 200)}`);
  }
  return toast.slice(0, 120);
});

await step(`the badge is on '${BROKEN_BLOCK}' — where.blocks — and on no other block`, async () => {
  const deadline = Date.now() + 30000;
  let found = [];
  while (Date.now() < deadline) {
    found = await marks(canvas);
    if (found.length > 0) break;
    await win.waitForTimeout(1000);
  }
  await shot("03-marked");
  if (found.length === 0) throw new Error("no block was marked after the refusal");
  const ids = found.map((f) => f.block).sort();
  if (ids.join(",") !== BROKEN_BLOCK) throw new Error(`marked the wrong blocks: ${ids.join(", ")}`);
  if (found[0].severity !== "error") throw new Error(`severity is ${found[0].severity}`);
  return `${BROKEN_BLOCK} marked as error`;
});

await step("the editor's own Problems tab reads the record, not the sentence", async () => {
  // `diagnosticDetail` in the webview: the message, then the hint and the place and the fields
  // the record carries. Before #356 there was nothing after the sentence to read.
  const text = await canvas.evaluate(
    () =>
      [...document.querySelectorAll(".problems-view__item")]
        .map((e) => e.textContent ?? "")
        .join(" | ") ||
      (document.body.innerText ?? ""),
  );
  const want = new RegExp(`block ${BROKEN_BLOCK} \\(port ${BROKEN_PORT}\\)`);
  if (!want.test(text)) {
    throw new Error(`no place from the record: ${text.replace(/\s+/g, " ").slice(0, 300)}`);
  }
  return text.replace(/\s+/g, " ").slice(0, 160);
});

await step("VS Code's own Problems panel carries the entry, with its stable code", async () => {
  // Reached the way a user reaches it: the badge posts `gsim/showProblems` rather than the
  // webview drawing a second copy of the panel (Invariant 0). The status-bar item is clicked
  // after it, because the click lands inside the webview iframe and the reveal is the host's.
  await canvas.locator(".canvas-node__fault").first().click({ timeout: 10000 });
  await win.waitForTimeout(2000);
  // And again from the workbench itself. The badge's reveal is the host's `showProblems`, but
  // the click that triggered it landed inside the webview iframe, so keyboard focus is still
  // there; `Ctrl+Shift+M` needs the workbench to have it. Tried a few times because the panel
  // animates in and the first press can arrive while the webview still holds focus.
  let text = "";
  for (let attempt = 0; attempt < 4 && text.trim() === ""; attempt += 1) {
    const statusItem = win.locator('.statusbar-item[id*="problems"], #status\\.problems').first();
    if (await statusItem.count()) await statusItem.click({ timeout: 5000 }).catch(() => {});
    await win.keyboard.press("Control+Shift+M").catch(() => {});
    await win.waitForTimeout(2500);
    const pane = win.locator(".markers-panel, [id='workbench.panel.markers'] .pane-body").first();
    if (await pane.count()) text = (await pane.innerText().catch(() => "")) || "";
  }
  await shot("04-problems");
  if (text.trim() === "") throw new Error("the Problems panel never showed its entries");
  // VS Code shows a multi-line diagnostic's first line in the row and the rest on hover, so
  // what is asserted here is what a row really holds: the sheet, the sentence, and the code.
  const missing = [
    ["the sheet it is about", /compile-refusal\.gsim_sch/],
    ["the engine's own sentence", new RegExp(`${BROKEN_BLOCK}\\.${BROKEN_PORT}`)],
    ["the stable code", new RegExp(EXPECTED_CODE)],
  ].filter(([, re]) => !re.test(text));
  if (missing.length > 0) {
    throw new Error(
      `the entry is missing ${missing.map(([what]) => what).join("; ")} — panel reads: ${text
        .replace(/\s+/g, " ")
        .slice(0, 400)}`,
    );
  }
  if (/untouched\.gsim_sch/.test(text)) {
    throw new Error("an entry landed on the sheet that was never compiled");
  }
  return text.replace(/\s+/g, " ").slice(0, 180);
});

await step("no run happened: nothing reached a solver", async () => {
  // A refusal that prints the right sentence and starts the solver anyway has refused nothing.
  // A run writes its result beside the sheet; this asserts the directory never appeared.
  const { existsSync, readdirSync } = await import("node:fs");
  const stray = readdirSync(WS).filter((name) => /gsim_sim_result|\.gsim_samples$/.test(name));
  if (stray.length > 0) throw new Error(`a run produced ${stray.join(", ")}`);
  if (existsSync(join(WS, ".gsim"))) {
    const inside = readdirSync(join(WS, ".gsim"));
    if (inside.length > 0) throw new Error(`.gsim holds ${inside.join(", ")}`);
  }
  return "no result written";
});

const failed = steps.filter((s) => !s.ok);
writeFileSync(join(OUT, "report.json"), `${JSON.stringify({ steps }, null, 2)}\n`);
console.log(`\n${steps.length - failed.length}/${steps.length} steps ok; shots in ${OUT}/shots`);
await app.close();
process.exit(failed.length === 0 ? 0 : 1);
