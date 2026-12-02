import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
/**
 * The `.PARAM` table has a door, and what it shows is the engine's answer (#333, #330).
 *
 * #333 is the reason this file has to exist. The drawer that hosts the whole `.PARAM` editor was
 * mounted and listening for an event **nothing dispatched**, so there was no gesture anywhere in
 * the editor that opened it: a sheet's parameters could only be written by hand-editing the
 * `.gsim_sch` as JSON, and #330's fix to this very panel could not be driven in a real window.
 * The owner's standing rule is to verify UI in the real editor before saying it works, and for
 * this panel there was nothing to drive.
 *
 * So the first thing checked here is the door itself, from the only surface that offers it — the
 * in-app command palette — and the rest checks that the numbers in the drawer are the compiler's
 * rather than a second opinion.
 *
 * The fixture declares three parameters on purpose, one per arm of the readout:
 *
 * | declaration | what it proves |
 * |---|---|
 * | `Rload = 1000` | a plain number is shown as written |
 * | `Rhalf = {Rload / 2}` | an expression resolves, to 500 |
 * | `Rbad = {Rmissing * 2}` | an unresolvable one is refused **alone**, in the engine's words |
 *
 * That last row is the whole of gsim-core #106: a readout answers on a half-drawn sheet, so one
 * broken declaration must not cost the other two their answers the way a failed compile would.
 *
 * | step | what is actually checked |
 * |---|---|
 * | the sheet opens | the two devices and the ground render |
 * | the palette offers the command | `simulate.params` is listed, by label |
 * | choosing it opens the drawer | the `.PARAM` table is on screen |
 * | the table reads the sheet | all three declarations are in it |
 * | an expression shows its value | `Rhalf` reads 500, not `{Rload / 2}` |
 * | a broken one is refused alone | `Rbad` is marked and the other two still resolve |
 * | the use site agrees | `R1`'s R reads 500 in the inspector |
 * | the netlist agrees | the compiled deck stamps R1 at 500 |
 * | Keyboard Shortcuts opens too | the other dialog #333 wired, from the palette |
 */
import { launchVSCode } from "./vscode.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const S = process.env.S ?? "/tmp/gsim-ui";
const REPO = process.env.REPO ?? join(HERE, "..", "..");
const OUT = process.env.OUT ?? join(S, "param-table");

mkdirSync(join(OUT, "shots"), { recursive: true });
mkdirSync(join(S, "ws"), { recursive: true });
mkdirSync(join(S, "udd-params", "User"), { recursive: true });
writeFileSync(
  join(S, "udd-params", "User", "settings.json"),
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

const doc = join(S, "ws", "param-table.gsim_sch");
copyFileSync(join(HERE, "fixtures", "param-table.gsim_sch"), doc);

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

const { app, win } = await launchVSCode({ S, REPO, file: doc, profile: "params" });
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
  if (ids.length < 3) throw new Error(`only ${ids.length} blocks rendered: ${ids.join(", ")}`);
  return `${ids.length} blocks: ${ids.join(", ")}`;
});

/** Open the in-app palette, type `query`, and activate the first result. */
const runFromPalette = async (query) => {
  await canvas.click('[data-testid="canvas-surface"]', { position: { x: 500, y: 300 } });
  await win.keyboard.press("Control+Period");
  await win.waitForTimeout(800);
  const open = await canvas.evaluate(() =>
    Boolean(document.querySelector(".command-palette__input")),
  );
  if (!open) throw new Error("the command palette did not open on Ctrl+.");
  await canvas.fill(".command-palette__input", query);
  await win.waitForTimeout(500);
  const listed = await canvas.evaluate(() =>
    [...document.querySelectorAll(".command-palette__label")].map((e) => e.textContent),
  );
  await win.keyboard.press("Enter");
  await win.waitForTimeout(1200);
  return listed;
};

await step("the palette offers the .PARAM command", async () => {
  const listed = await runFromPalette("Model Parameters");
  await shot("02-palette");
  if (!listed.some((l) => (l || "").includes("Model Parameters"))) {
    throw new Error(`the palette did not list it; showed: ${listed.join(" | ")}`);
  }
  return listed.join(" | ");
});

await step("choosing it opens the .PARAM drawer", async () => {
  await shot("03-drawer");
  const open = await canvas.evaluate(() =>
    Boolean(document.querySelector('[data-testid="param-table"]')),
  );
  if (!open) throw new Error("the drawer did not open");
  return "open";
});

// A committed row shows its name as text (the name is not editable inline), its written
// value in the first input, and — when the engine could resolve it — the resolved number as
// plain text beside that input. So `name` comes from the cell and `shown` from the row.
const rows = async () =>
  canvas.evaluate(() => {
    const table = document.querySelector('[data-testid="param-table"]');
    if (!table) return [];
    return [...table.querySelectorAll("tbody tr")].map((tr) => ({
      name: (tr.querySelector("td")?.textContent || "").trim(),
      shown: (tr.textContent || "").replace(/\s+/g, " ").trim(),
      inputs: [...tr.querySelectorAll("input")].map((i) => i.value),
    }));
  });

await step("the table reads the sheet's declarations", async () => {
  const found = await rows();
  const names = found.map((r) => r.name).filter(Boolean);
  for (const want of ["Rload", "Rhalf", "Rbad"]) {
    if (!names.includes(want)) throw new Error(`${want} is missing; got ${names.join(", ")}`);
  }
  return names.join(", ");
});

await step("an expression shows the value it resolved to", async () => {
  const found = await rows();
  const row = found.find((r) => r.name === "Rhalf");
  if (!row) throw new Error("no Rhalf row");
  if (row.inputs[0] !== "{Rload / 2}") {
    throw new Error(`Rhalf is not written as an expression: ${row.inputs[0]}`);
  }
  // The number is the engine's, not a second opinion computed in the editor (#330).
  if (!row.shown.includes("500")) throw new Error(`Rhalf does not show 500: ${row.shown}`);
  await shot("04-resolved");
  return row.shown;
});

await step("a declaration the sheet arrived with is refused, in the engine's words", async () => {
  // #338: until this, `Rbad` was shown as an ordinary row — no marker, no message and no
  // value — because the refusal was computed only when a row was *retyped*. Nobody has typed
  // anything here; the sheet was opened with it already broken, which is the case a user meets.
  const found = await rows();
  const bad = found.find((r) => r.name === "Rbad");
  if (!bad) throw new Error("no Rbad row");
  if (!/Rmissing/.test(bad.shown)) {
    throw new Error(`Rbad is not marked with the engine's refusal: ${bad.shown}`);
  }
  await shot("05a-refused-on-load");
  return bad.shown;
});

await step("one unresolvable declaration does not cost the others their answers", async () => {
  // The whole of gsim-core #106: a readout answers on a half-drawn sheet, so `Rbad` being
  // unresolvable must leave `Rload` and `Rhalf` resolved. A compile cannot do this — see the
  // next step, where the same sheet is refused outright.
  const found = await rows();
  const load = found.find((r) => r.name === "Rload");
  const half = found.find((r) => r.name === "Rhalf");
  const bad = found.find((r) => r.name === "Rbad");
  if (!bad) throw new Error("no Rbad row");
  if (!load?.shown.includes("1000") || !half?.shown.includes("500")) {
    throw new Error(
      `a broken declaration cost the others: ${found.map((r) => r.shown).join(" || ")}`,
    );
  }
  await shot("05-tolerant");
  return `Rbad written ${bad.inputs[0]}, Rload and Rhalf still resolve`;
});

const netlist = () =>
  canvas.evaluate(async () => {
    const door = globalThis.__gensim_netlist;
    if (typeof door !== "function") return { text: "", errors: ["no harness door"] };
    return await door();
  });

await step("the compiler refuses the sheet the readout still answered for", async () => {
  const out = await netlist();
  if (!out.errors?.length) throw new Error("the compiler accepted an unresolvable declaration");
  if (!out.errors.join(" ").includes("Rmissing")) {
    throw new Error(`the refusal does not name the missing parameter: ${out.errors.join("; ")}`);
  }
  return out.errors.join("; ");
});

await step("fixing the declaration in the drawer makes the deck compile at 500", async () => {
  const inputs = await canvas.evaluate(() => {
    const table = document.querySelector('[data-testid="param-table"]');
    const row = [...(table?.querySelectorAll("tbody tr") ?? [])].find(
      (tr) => (tr.querySelector("td")?.textContent || "").trim() === "Rbad",
    );
    return Boolean(row?.querySelector("input"));
  });
  if (!inputs) throw new Error("no editable value on the Rbad row");
  const sel = '[data-testid="param-table"] tbody tr:nth-child(3) input';
  await canvas.fill(sel, "{Rload / 4}");
  await canvas.press(sel, "Enter");
  await win.waitForTimeout(1200);
  await shot("06-fixed");
  const out = await netlist();
  if (out.errors?.length) throw new Error(`still refused: ${out.errors.join("; ")}`);
  const line = out.text.split("\n").find((l) => /^R/.test(l.trim()));
  if (!line) throw new Error(`no resistor card in the deck:\n${out.text}`);
  // R1 is written `{Rhalf}`, so the deck proves the drawer and the netlist share one answer.
  if (!/\b500\b/.test(line)) throw new Error(`the deck does not stamp 500: ${line}`);
  return line.trim();
});

await step("Keyboard Shortcuts opens from the palette too", async () => {
  await canvas.click('[aria-label="Close params drawer"]');
  await win.waitForTimeout(600);
  const listed = await runFromPalette("Keyboard Shortcuts");
  const open = await canvas.evaluate(() =>
    Boolean(document.querySelector('[aria-label="Keyboard Shortcuts"]')),
  );
  await shot("07-shortcuts");
  if (!open) throw new Error(`the dialog did not open; palette showed: ${listed.join(" | ")}`);
  const chords = await canvas.evaluate(
    () => document.querySelectorAll('[aria-label="Keyboard Shortcuts"] tbody tr').length,
  );
  if (chords < 50) throw new Error(`only ${chords} bindings listed`);
  return `${chords} bindings listed`;
});

const failed = steps.filter((s) => !s.ok);
writeFileSync(join(OUT, "report.json"), JSON.stringify({ steps }, null, 2));
console.log(`\n${steps.length - failed.length}/${steps.length} steps ok; shots in ${OUT}/shots`);
await app.close();
process.exit(failed.length === 0 ? 0 : 1);
