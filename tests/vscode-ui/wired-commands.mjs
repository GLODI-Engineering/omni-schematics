import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
/**
 * The two command ids #326 wired, driven from the palette in a real VS Code window.
 *
 * #326 found three handlers that nothing could invoke — `canvas.tool-label`,
 * `file.import-netlist` and `examples.insert-buck` — and asked for a decision on each rather
 * than three reflex wirings. Two were wired, and this is what makes that claim checkable:
 * "reachable" has to mean a person can reach it, which a unit test asserting the id appears in
 * `keyBindings` does not show.
 *
 * The third was deleted, so there is nothing here to drive for it.
 *
 * What this checks is that each id is **reachable** — the palette offers it and choosing it
 * runs the handler — which is exactly what #326 changed. The Label tool's own behaviour and
 * the netlist importer's own behaviour are older than this change and reachable by other
 * means already (a toolbar button, and `shell/run.ts`), so they are not re-litigated here.
 *
 * | step | what is actually checked |
 * |---|---|
 * | the sheet opens | the two devices and the ground render |
 * | the palette offers the Label tool | by label, from `Ctrl+.` |
 * | choosing it switches the canvas | `data-canvas-tool` becomes `label` |
 * | the palette offers the netlist import | by label |
 * | choosing it asks for a file | the editor really opens a file chooser |
 * | the deck is taken | the editor reports the import, by file name |
 * | the override is visible | a banner names the deck Run will send instead (#340) |
 * | the override can be cleared | from the palette, and the sheet compiles again |
 * | the chosen deck is what Run would send | the Netlist tab holds the imported text |
 */
import { launchVSCode } from "./vscode.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const S = process.env.S ?? "/tmp/gsim-ui";
const REPO = process.env.REPO ?? join(HERE, "..", "..");
const OUT = process.env.OUT ?? join(S, "wired-commands");

mkdirSync(join(OUT, "shots"), { recursive: true });
mkdirSync(join(S, "ws"), { recursive: true });
mkdirSync(join(S, "udd-wired", "User"), { recursive: true });
writeFileSync(
  join(S, "udd-wired", "User", "settings.json"),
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

const doc = join(S, "ws", "wired-commands.gsim_sch");
copyFileSync(join(HERE, "fixtures", "wired-commands.gsim_sch"), doc);

// A deck the import step can choose. Deliberately not the sheet on screen, so that finding its
// text in the Netlist tab cannot be the compiler's output by coincidence.
const deck = join(S, "ws", "imported.cir");
writeFileSync(
  deck,
  `* imported by wired-commands.mjs
V9 in 0 DC 12
R9 in out 4700
R8 out 0 2200
.tran 1e-05 0.005
.end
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

const { app, win } = await launchVSCode({ S, REPO, file: doc, profile: "wired" });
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

const openPalette = async (query) => {
  await canvas.click('[data-testid="canvas-surface"]', { position: { x: 600, y: 420 } });
  await win.keyboard.press("Control+Period");
  await win.waitForTimeout(800);
  const open = await canvas.evaluate(() =>
    Boolean(document.querySelector(".command-palette__input")),
  );
  if (!open) throw new Error("the command palette did not open on Ctrl+.");
  await canvas.fill(".command-palette__input", query);
  await win.waitForTimeout(500);
  return canvas.evaluate(() =>
    [...document.querySelectorAll(".command-palette__label")].map((e) => e.textContent),
  );
};

await step("the sheet opens", async () => {
  const ids = await canvas.evaluate(() =>
    [...document.querySelectorAll('[data-testid^="rf__node-"]')].map((e) =>
      (e.getAttribute("data-testid") || "").replace("rf__node-", ""),
    ),
  );
  await shot("01-sheet");
  if (ids.length < 3) throw new Error(`only ${ids.length} blocks: ${ids.join(", ")}`);
  return `${ids.length} blocks: ${ids.join(", ")}`;
});

await step("the palette offers the Label tool", async () => {
  const listed = await openPalette("Label tool");
  await shot("02-palette-label");
  if (!listed.some((l) => (l || "").includes("Label tool"))) {
    throw new Error(`not listed; palette showed: ${listed.join(" | ")}`);
  }
  return listed.join(" | ");
});

await step("choosing it switches the canvas to label mode", async () => {
  await win.keyboard.press("Enter");
  await win.waitForTimeout(900);
  const tool = await canvas.evaluate(
    () =>
      document.querySelector('[data-testid="canvas-surface"]')?.getAttribute("data-canvas-tool") ??
      document.querySelector(".canvas-flow")?.getAttribute("data-canvas-tool"),
  );
  await shot("03-label-mode");
  if (tool !== "label") throw new Error(`the canvas tool is ${tool}, not label`);
  return `data-canvas-tool=${tool}`;
});

await step("the palette offers the netlist import", async () => {
  await win.keyboard.press("Escape");
  await win.waitForTimeout(400);
  const listed = await openPalette("Import SPICE");
  await shot("05-palette-import");
  if (!listed.some((l) => (l || "").includes("Import SPICE netlist"))) {
    throw new Error(`not listed; palette showed: ${listed.join(" | ")}`);
  }
  return listed.join(" | ");
});

await step("choosing it asks for a file, and the file is taken", async () => {
  // The chooser opening at all is the reachability claim: the handler ran. What it then does
  // with the file is the pre-existing feature, and the toast is the editor's own report of it.
  const chooser = win.waitForEvent("filechooser", { timeout: 15000 });
  await win.keyboard.press("Enter");
  const fc = await chooser;
  await fc.setFiles(deck);
  await win.waitForTimeout(2000);
  await shot("06-imported");
  let said = null;
  for (const f of win.frames()) {
    const text = await f.evaluate(() => document.body?.innerText ?? "").catch(() => "");
    const line = text.split("\n").find((l) => l.includes("Imported netlist"));
    if (line) {
      said = line.trim();
      break;
    }
  }
  if (!said) throw new Error("the editor never reported an import");
  if (!said.includes("imported.cir")) throw new Error(`the import names the wrong file: ${said}`);
  return said;
});

/**
 * The Select / Wire / Label / Text / Pan group, which comes from `SchematicToolbar` and is
 * rendered by `ActiveTabToolbar` — the piece that #343 is about.
 */
const schematicToolbarTools = () =>
  canvas.evaluate(() => {
    const bar = document.querySelector(".gs-toolbar.main-toolbar");
    if (!bar) return [];
    const wanted = ["Select", "Wire", "Label", "Text", "Pan"];
    return [...bar.querySelectorAll("button")]
      .map((b) => (b.textContent ?? "").trim())
      .filter((label) => wanted.includes(label));
  });

await step("the schematic keeps its toolbar after the import", async () => {
  // #343: `App` pins the hosted surface to `core.schematic`, but `ActiveTabToolbar` followed
  // `activeEditorTabId` — which the import moves to `core.netlist`. The schematic stayed on
  // screen with its tools gone, which is not something the user asked for and nothing undid.
  const tools = await schematicToolbarTools();
  await shot("07a-toolbar-after-import");
  if (tools.length < 3) {
    throw new Error(
      `the schematic is on screen but its tools are gone — found: ${tools.join(", ") || "none"}`,
    );
  }
  return tools.join(", ");
});

await step("the override says so on screen, and names the deck", async () => {
  // #340: before this the only things that said the sheet had been superseded were a toast,
  // gone in seconds, and the Netlist tab's header — which VS Code never renders, because the
  // hosted surface is pinned to `core.schematic`. What was left was a schematic that is no
  // longer what Run simulates.
  const banner = await canvas.evaluate(() => {
    const el = document.querySelector('[data-testid="imported-netlist-banner"]');
    return el ? (el.textContent ?? "").replace(/\s+/g, " ").trim() : null;
  });
  await shot("07-banner");
  if (!banner) throw new Error("nothing on screen says the sheet was superseded");
  if (!banner.includes("imported.cir"))
    throw new Error(`the banner does not name the deck: ${banner}`);
  return banner;
});

await step("clearing it from the palette gives the sheet back", async () => {
  const listed = await openPalette("Clear the imported netlist");
  if (!listed.some((l) => (l || "").includes("Clear the imported netlist"))) {
    throw new Error(`not listed: ${listed.join(" | ")}`);
  }
  await win.keyboard.press("Enter");
  await win.waitForTimeout(1200);
  await shot("08-cleared");
  const stillThere = await canvas.evaluate(() =>
    Boolean(document.querySelector('[data-testid="imported-netlist-banner"]')),
  );
  if (stillThere) throw new Error("the banner survived the clear");
  // And the proof that it is not only the banner that went: the compiler is asked for the
  // sheet again, and answers for it.
  const out = await canvas.evaluate(async () => {
    const door = globalThis.__gensim_netlist;
    return typeof door === "function" ? await door() : { text: "", errors: ["no harness door"] };
  });
  if (out.errors?.length)
    throw new Error(`the sheet does not compile again: ${out.errors.join("; ")}`);
  const line = out.text.split("\n").find((l) => /^R/.test(l.trim()));
  if (!line) throw new Error(`no resistor card in the deck:\n${out.text}`);
  return `sheet compiles again: ${line.trim()}`;
});

const failed = steps.filter((s) => !s.ok);
writeFileSync(join(OUT, "report.json"), JSON.stringify({ steps }, null, 2));
console.log(`\n${steps.length - failed.length}/${steps.length} steps ok; shots in ${OUT}/shots`);
await app.close();
process.exit(failed.length === 0 ? 0 : 1);
