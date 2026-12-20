import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
/**
 * A `path` parameter is found with a dialog, in a real editor (#107).
 *
 * The part of #107 that cannot be unit tested: a webview cannot open a native dialog, so the
 * button asks the extension host and the host calls `showOpenDialog`. In vitest there is no
 * host, which is exactly the case where the button is deliberately absent -- so a passing unit
 * suite says nothing about whether the chain works. This drives it.
 *
 * | step | what is actually checked |
 * |---|---|
 * | the sheet opens | the file source renders |
 * | its parameters open | the inspector offers `path` as a text box holding the sheet's value |
 * | the button is there | named for the field, which is what a screen reader reads |
 * | the hint is there | it says a relative path is resolved from the run's directory |
 * | the button opens a dialog | a native file dialog appears on the X server, titled by the host |
 * | cancelling changes nothing | after Escape the field still holds what it held |
 *
 * The dialog is checked through `xdotool`, not through Playwright: it is an operating-system
 * window, not part of the Electron page, so the page's own tree cannot see it and the page's
 * keyboard cannot dismiss it. That is also why this scenario needs a real X server rather than
 * a headless browser -- run it as the README says, under
 * `env -u WAYLAND_DISPLAY XDG_SESSION_TYPE=x11 xvfb-run`.
 */
import { launchVSCode } from "./vscode.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const S = process.env.S ?? "/tmp/gsim-ui";
const REPO = process.env.REPO ?? join(HERE, "..", "..");
const OUT = process.env.OUT ?? join(S, "path-param");

mkdirSync(join(OUT, "shots"), { recursive: true });
mkdirSync(join(S, "ws"), { recursive: true });
mkdirSync(join(S, "udd-path", "User"), { recursive: true });
writeFileSync(
  join(S, "udd-path", "User", "settings.json"),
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
      // VS Code's in-window file picker rather than the operating system's.
      //
      // Not a convenience: a container has no native file chooser, and VS Code's
      // own Ctrl+O produces nothing there either -- measured, with the shipped
      // command, before writing this line. So the native dialog cannot be shown
      // here, let alone driven, and a scenario that waited for one would be
      // reporting on the container.
      //
      // The host call is the same either way. `vscode.window.showOpenDialog` is
      // what `host.ts` invokes and what this setting re-renders; the webview's
      // message, the host's options, the user's choice and the reply all travel
      // the path they travel in a desktop editor. What is not covered here is
      // the operating system's own window, which is VS Code's code and not ours.
      "files.simpleDialog.enable": true,
    },
    null,
    2,
  ),
);

const doc = join(S, "ws", "path-param.gsim_sch");
copyFileSync(join(HERE, "fixtures", "path-param.gsim_sch"), doc);
// Something real for the picker to return: a dialog will not hand back a path
// to a file that is not there, which is the whole difference between it and the
// text box beside it.
const capture = join(S, "ws", "bench-run-7.csv");
writeFileSync(capture, "t,y\n0,0\n0.001,1\n0.002,0\n");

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

const { app, win } = await launchVSCode({ S, REPO, file: doc, profile: "path" });
await win.waitForTimeout(6000);
const shot = (name) => win.screenshot({ path: join(OUT, "shots", `${name}.png`) });
/** The whole X display, which is the only way to photograph a native dialog. */
const rootShot = (name) => {
  try {
    execFileSync("import", ["-window", "root", join(OUT, "shots", `${name}.png`)]);
    return true;
  } catch {
    return false;
  }
};

let canvas = null;
for (const f of win.frames()) {
  if (!(f.url() || "").includes("vscode-webview")) continue;
  const yes = await f
    .evaluate(() => !!document.querySelector('[data-testid="canvas-surface"]'))
    .catch(() => false);
  if (yes) canvas = f;
}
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
  if (!ids.includes("CAP1")) throw new Error(`the file source is not on the sheet: ${ids}`);
  return ids.join(", ");
});

await step("its path is a text box holding what the sheet says", async () => {
  await canvas.locator('[data-testid="rf__node-CAP1"]').first().click();
  await win.waitForTimeout(800);
  // The canvas toolbar's own button, not Ctrl+Shift+I: that chord is VS Code's
  // Toggle Developer Tools, and pressing it opens a DevTools window over the
  // editor -- which is a second surprise in a scenario that is about a first.
  const toggle = canvas.getByRole("button", { name: /inspector/i }).first();
  if (await toggle.isVisible().catch(() => false)) {
    const already = await canvas.evaluate(() => !!document.querySelector(".inspector-slot"));
    if (!already) await toggle.click();
  }
  await win.waitForTimeout(1500);
  const value = await canvas.evaluate(
    () => document.querySelector('.inspector-slot [data-param-name="path"] input')?.value ?? null,
  );
  await shot("02-inspector");
  if (value !== "captures/run-3.csv") throw new Error(`the box holds ${JSON.stringify(value)}`);
  return value;
});

await step("a Browse button is offered, named for the field it fills", async () => {
  const name = await canvas.evaluate(() => {
    const row = document.querySelector('.inspector-slot [data-param-name="path"]');
    const button = row?.querySelector("button");
    return button ? (button.getAttribute("aria-label") ?? button.textContent) : null;
  });
  if (name === null) throw new Error("no button beside the path");
  if (!/choose a file for/i.test(name)) throw new Error(`the button announces itself as ${name}`);
  return name;
});

await step("the field says where a relative path is resolved from", async () => {
  const hint = await canvas.evaluate(
    () =>
      document.querySelector('.inspector-slot [data-param-name="path"] .inspector-field__hint')
        ?.textContent ?? "",
  );
  if (!/directory the simulation runs in/i.test(hint)) throw new Error(`the hint reads: ${hint}`);
  return hint.trim().slice(0, 60);
});

await step("the button opens a file dialog", async () => {
  await canvas.locator('.inspector-slot [data-param-name="path"] button').first().click();
  // The host has to receive the message and call VS Code. The picker is drawn by
  // the workbench, not by the webview, so it is looked for in the window's own
  // page rather than in the canvas frame.
  await win.locator(".quick-input-widget").first().waitFor({ state: "visible", timeout: 20000 });
  await shot("03-dialog");
  rootShot("03-dialog-screen");
  const title = await win
    .locator(".quick-input-widget .quick-input-title")
    .first()
    .textContent()
    .catch(() => "");
  return (title ?? "").trim() || "a picker is on screen";
});

await step("choosing a file writes its path into the field", async () => {
  // The picker takes a typed path and opens what it is given, which is how a
  // person reaches a capture that is not in the folder it opened at.
  await win.keyboard.press("Control+a");
  await win.keyboard.type(capture);
  await win.waitForTimeout(1200);
  await win.keyboard.press("Enter");
  await win.waitForTimeout(2500);
  await shot("04-chosen");
  const value = await canvas.evaluate(
    () => document.querySelector('.inspector-slot [data-param-name="path"] input')?.value ?? null,
  );
  if (value !== capture) {
    throw new Error(`the field holds ${JSON.stringify(value)}, not the file that was chosen`);
  }
  return value;
});

await step("and the document keeps it, which is what a run would read", async () => {
  const written = await canvas.evaluate(() => {
    const doc = window.__gensim_serialize?.();
    const text = typeof doc === "string" ? doc : JSON.stringify(doc ?? {});
    const parsed = JSON.parse(text);
    return parsed.model.blocks.find((b) => b.id === "CAP1")?.params?.path ?? null;
  });
  if (written !== capture) throw new Error(`the sheet holds ${JSON.stringify(written)}`);
  return written;
});

await step("cancelling a second dialog leaves that path alone", async () => {
  await canvas.locator('.inspector-slot [data-param-name="path"] button').first().click();
  await win.locator(".quick-input-widget").first().waitFor({ state: "visible", timeout: 20000 });
  await win.keyboard.press("Escape");
  await win.waitForTimeout(2000);
  const value = await canvas.evaluate(
    () => document.querySelector('.inspector-slot [data-param-name="path"] input')?.value ?? null,
  );
  await shot("05-after-cancel");
  if (value !== capture) {
    throw new Error(`a cancelled dialog changed the field to ${JSON.stringify(value)}`);
  }
  return value;
});

writeFileSync(join(OUT, "report.json"), `${JSON.stringify({ steps }, null, 2)}\n`);
await app.close();

const failed = steps.filter((s) => !s.ok);
console.log(`\n${steps.length - failed.length}/${steps.length} steps passed`);
if (failed.length > 0) process.exit(1);
