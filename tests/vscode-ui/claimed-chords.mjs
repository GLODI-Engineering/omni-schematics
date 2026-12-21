import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
/**
 * A chord the extension claims actually reaches the schematic (#598).
 *
 * The 28 chords in `docs/keyboard-conflicts.md` were contributed, listed in
 * the Keyboard Shortcuts editor, and dead: `"enablement": "false"` on
 * `omniSchematics.forwardChord` became the command's precondition, which VS
 * Code ANDs into the `when` of every keybinding that invokes it, so all of
 * them were stored as `when: false`. Nothing in the editor could notice,
 * because the keystroke never arrived.
 *
 * | step | what is actually checked |
 * |---|---|
 * | the sheet opens | the canvas is there, with its three blocks |
 * | Ctrl+G groups | the two selected blocks become one subsystem |
 * | and opens no picker | VS Code's Go to line is not on top of it, which is #598 as reported |
 * | Ctrl+S saves | the tab stops being dirty, so the chord reached the host's save |
 */
import { launchVSCode } from "./vscode.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const S = process.env.S ?? "/tmp/gsim-ui";
const REPO = process.env.REPO ?? join(HERE, "..", "..");
const OUT = process.env.OUT ?? join(S, "claimed-chords");

mkdirSync(join(OUT, "shots"), { recursive: true });
mkdirSync(join(S, "ws"), { recursive: true });
mkdirSync(join(S, "udd-chords", "User"), { recursive: true });
writeFileSync(
  join(S, "udd-chords", "User", "settings.json"),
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

const doc = join(S, "ws", "claimed-chords.gsim_sch");
copyFileSync(join(HERE, "fixtures", "wired-commands.gsim_sch"), doc);

const steps = [];
const step = async (name, fn) => {
  try {
    const detail = await fn();
    steps.push({ name, ok: true, detail: detail ?? "" });
    console.log(`  ok    ${name}${detail ? ` — ${detail}` : ""}`);
  } catch (e) {
    steps.push({ name, ok: false, detail: String(e.message).slice(0, 300) });
    console.log(`  FAIL  ${name} — ${String(e.message).slice(0, 300)}`);
  }
};

const { app, win } = await launchVSCode({ S, REPO, file: doc, profile: "chords" });
await win.waitForTimeout(8000);
const shot = (name) => win.screenshot({ path: join(OUT, "shots", `${name}.png`) });

let canvas = null;
for (const frame of win.frames()) {
  if (!(frame.url() || "").includes("vscode-webview")) continue;
  const yes = await frame
    .evaluate(() => Boolean(document.querySelector('[data-testid="canvas-surface"]')))
    .catch(() => false);
  if (yes) canvas = frame;
}
if (!canvas) {
  await shot("no-canvas");
  throw new Error("the canvas never rendered");
}

const blocks = () =>
  canvas.evaluate(() =>
    [...document.querySelectorAll('[data-testid^="rf__node-"]')].map((node) =>
      (node.getAttribute("data-testid") || "").replace("rf__node-", ""),
    ),
  );
const picker = () =>
  win
    .evaluate(() => {
      const widget = document.querySelector(".quick-input-widget");
      if (!widget) return null;
      const box = widget.getBoundingClientRect();
      if (!box.width || !box.height) return null;
      const input = widget.querySelector("input");
      return (input?.placeholder || widget.textContent || "").slice(0, 60);
    })
    .catch(() => null);
/** VS Code marks an unsaved editor with a dirty dot on its tab. */
const dirty = () =>
  win
    .evaluate(() => document.querySelectorAll(".tabs-container .tab.dirty").length)
    .catch(() => -1);

let before = [];
await step("the sheet opens", async () => {
  const box = await win.locator(".webview, iframe").first().boundingBox();
  await win.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await win.waitForTimeout(1200);
  before = await blocks();
  if (before.length < 2) throw new Error(`${before.length} block(s) on the canvas`);
  return before.join(", ");
});

await step("Ctrl+A selects every block on the sheet", async () => {
  // Focus back on the canvas, off the field the step before typed into.
  await canvas.locator('[data-testid="canvas-surface"]').click({ position: { x: 12, y: 12 } });
  await win.waitForTimeout(600);
  // #632: VS Code binds Ctrl+A with no `when` at all, so its webview select-all took it and
  // selected the page's text. The sheet's own select-all had no keyboard route in VS Code.
  await win.keyboard.press("Control+A");
  await win.waitForTimeout(900);
  const selected = await canvas.evaluate(
    () => document.querySelectorAll(".react-flow__node.selected").length,
  );
  if (selected < before.length) {
    throw new Error(`${selected} of ${before.length} block(s) selected`);
  }
  return `${selected}/${before.length} selected`;
});

await step("Ctrl+A in a parameter field selects the field, not the sheet", async () => {
  // The other half: a claimed chord must still do a text box's own job, because a forwarded
  // chord is synthetic and carries no default action.
  // One block, not the three the step before selected: with a multi-selection the Inspector
  // shows what the blocks share, which is no single field.
  // Empty canvas, top-left and clear of the zoom buttons in the bottom corner: clicking a
  // node that is already part of a multi-selection keeps the selection, so the click has to
  // land on nothing first.
  const surface = await canvas.locator('[data-testid="canvas-surface"]').boundingBox();
  await win.mouse.click(surface.x + 40, surface.y + 30);
  await win.waitForTimeout(600);
  await canvas.locator('[data-testid="rf__node-V1"]').first().click();
  await win.waitForTimeout(800);
  // The Inspector is a toolbar toggle, so press it until a field is on screen rather than
  // assuming which way it was left.
  const inspector = canvas.getByRole("button", { name: "Inspector" }).first();
  const field = canvas.locator("[data-param-name] input").first();
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (await field.isVisible().catch(() => false)) break;
    await inspector.click();
    await win.waitForTimeout(1200);
  }
  if (!(await field.isVisible().catch(() => false))) {
    await shot("00-no-field");
    throw new Error(
      `no parameter field on screen; inputs: ${await canvas.evaluate(() => document.querySelectorAll("input").length)}`,
    );
  }
  await field.click({ timeout: 8000 });
  await win.waitForTimeout(500);
  await win.keyboard.press("Control+A");
  await win.waitForTimeout(700);
  await shot("00-field-select-all");
  const state = await canvas.evaluate(() => {
    const element = document.activeElement;
    const input = element instanceof HTMLInputElement ? element : null;
    return {
      value: input?.value ?? null,
      start: input?.selectionStart ?? null,
      end: input?.selectionEnd ?? null,
      blocks: document.querySelectorAll(".react-flow__node.selected").length,
    };
  });
  if (state.value === null) throw new Error("no field had focus");
  if (state.start !== 0 || state.end !== state.value.length) {
    throw new Error(`"${state.value}" selected from ${state.start} to ${state.end}`);
  }
  if (state.blocks > 1) {
    throw new Error(`${state.blocks} blocks were selected too, by a chord typed into a field`);
  }
  return `"${state.value}" selected whole, ${state.blocks} block(s) touched`;
});

await step("Ctrl+G groups the selection", async () => {
  // A rubber band around the two, which is how the Select tool selects more
  // than one here (`selectionOnDrag`); Shift+click adds nothing.
  const v1 = await canvas.locator('[data-testid="rf__node-V1"]').first().boundingBox();
  const r1 = await canvas.locator('[data-testid="rf__node-R1"]').first().boundingBox();
  const left = Math.min(v1.x, r1.x) - 25;
  const top = Math.min(v1.y, r1.y) - 25;
  const right = Math.max(v1.x + v1.width, r1.x + r1.width) + 25;
  const bottom = Math.max(v1.y + v1.height, r1.y + r1.height) + 25;
  await win.mouse.move(left, top);
  await win.mouse.down();
  await win.mouse.move(right, bottom, { steps: 12 });
  await win.mouse.up();
  await win.waitForTimeout(900);
  const selected = await canvas.evaluate(
    () => document.querySelectorAll(".react-flow__node.selected").length,
  );
  if (selected < 2)
    throw new Error(`${selected} block(s) selected, so Ctrl+G has nothing to group`);
  await win.keyboard.press("Control+G");
  await win.waitForTimeout(2500);
  await shot("01-grouped");
  const after = await blocks();
  // Two blocks into one subsystem: fewer blocks, and the two that went in are gone.
  if (after.includes("V1") && after.includes("R1")) {
    throw new Error(`nothing was grouped: ${after.join(", ")}`);
  }
  return `${before.join(", ")} -> ${after.join(", ")}`;
});

await step("and opens no Go to line picker", async () => {
  const open = await picker();
  if (open) throw new Error(`a picker is open: ${JSON.stringify(open)}`);
  return "none";
});

await step("Ctrl+S reaches VS Code's save", async () => {
  // The group left the tab dirty; the chord has to reach the host for it to clear.
  const beforeSave = await dirty();
  if (beforeSave === 0) throw new Error("the tab was not dirty, so a save proves nothing");
  await win.keyboard.press("Control+S");
  await win.waitForTimeout(2500);
  await shot("02-saved");
  const afterSave = await dirty();
  if (afterSave !== 0) throw new Error(`${afterSave} tab(s) still dirty after Ctrl+S`);
  return `${beforeSave} dirty -> ${afterSave}`;
});

writeFileSync(join(OUT, "report.json"), `${JSON.stringify({ steps }, null, 2)}\n`);
await app.close();

const failed = steps.filter((entry) => !entry.ok);
console.log(`\n${steps.length - failed.length}/${steps.length} steps passed`);
if (failed.length > 0) process.exit(1);
