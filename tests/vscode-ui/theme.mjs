import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
/**
 * Whose theme wins, asked in a real VS Code window running a dark theme.
 *
 * #221 could only be seen here. In a browser there is no `vscode-dark` class
 * on the body, so `followVsCodeTheme` says nothing, and the boot effect's
 * `light` default is indistinguishable from a correct answer. The defect was
 * exactly the disagreement between the two:
 *
 *     bodyClass: "vscode-dark"   dataTheme: "light"
 *
 * So this reads both out of the live webview and insists they agree. It is
 * also why the assertion is not "the canvas is dark": `app.css` still carries
 * hundreds of hardcoded colours, so the pixels stay light whatever
 * `data-theme` says. The attribute is the contract; the colours are #210's
 * work.
 */
import { launchVSCode, schematicFrame } from "./vscode.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const S = process.env.S ?? "/tmp/gsim-ui";
const REPO = process.env.REPO ?? join(HERE, "..", "..");
const OUT = process.env.OUT ?? join(S, "theme");
mkdirSync(join(OUT, "shots"), { recursive: true });
const WS = join(S, "ws-theme");
mkdirSync(WS, { recursive: true });

/** A dark workbench, so "follows VS Code" and "defaults to light" differ. */
const settings = (dir, colorTheme) => {
  mkdirSync(join(dir, "User"), { recursive: true });
  writeFileSync(
    join(dir, "User", "settings.json"),
    JSON.stringify(
      {
        "workbench.colorTheme": colorTheme,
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
};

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

/** What the webview thinks, read from the webview rather than inferred. */
const readTheme = (frame) =>
  frame.evaluate(() => ({
    bodyClass: document.body.className,
    dataTheme: document.documentElement.getAttribute("data-theme"),
    stored: (() => {
      try {
        return globalThis.localStorage?.getItem("gensim.ui.theme.v1") ?? null;
      } catch {
        return "<unreadable>";
      }
    })(),
  }));

const doc = join(WS, "theme.gsim_sch");
copyFileSync(join(HERE, "fixtures", "empty.gsim_sch"), doc);

// --- a dark workbench, nothing chosen in the app ------------------------------

const udd = join(S, "udd-theme");
settings(udd, "Default Dark Modern");

let { app, win } = await launchVSCode({ S, REPO, file: doc, profile: "theme" });
await win.waitForTimeout(6000);
let frame = await schematicFrame(win);
if (!frame) {
  console.log("  FAIL  the canvas never rendered");
  await win.screenshot({ path: join(OUT, "shots", "no-canvas.png") });
  await app.close();
  process.exit(1);
}

const seen = await readTheme(frame);
await win.screenshot({ path: join(OUT, "shots", "dark-workbench.png") });

await step("VS Code says it is dark", () => {
  if (!/vscode-dark/.test(seen.bodyClass)) {
    throw new Error(`body carries ${JSON.stringify(seen.bodyClass)}, expected vscode-dark`);
  }
  return seen.bodyClass;
});

await step("nothing has written a theme choice", () => {
  // The premise of the whole test. If something has stored a choice, the next
  // assertion would pass for the wrong reason.
  if (seen.stored !== null) throw new Error(`gensim.ui.theme.v1 is ${JSON.stringify(seen.stored)}`);
  return "gensim.ui.theme.v1 is unset";
});

await step("the webview follows it instead of defaulting to light", () => {
  if (seen.dataTheme !== "dark") {
    throw new Error(
      `data-theme is ${JSON.stringify(seen.dataTheme)} while the workbench is dark — #221`,
    );
  }
  return "data-theme=dark";
});

// --- a choice that *was* made still wins --------------------------------------

await step("a stored choice survives a reload and outranks the workbench", async () => {
  // Written directly, and said plainly: `view.toggle-theme` is handled but
  // nothing can invoke it (#322), so there is no user gesture to drive here.
  // This covers the other half of the precedence rule — that a choice which
  // *has* been recorded is still honoured — without pretending a toggle was
  // clicked.
  await frame.evaluate(() => globalThis.localStorage?.setItem("gensim.ui.theme.v1", "light"));
  await app.close();

  ({ app, win } = await launchVSCode({ S, REPO, file: doc, profile: "theme" }));
  await win.waitForTimeout(6000);
  frame = await schematicFrame(win);
  if (!frame) throw new Error("the canvas never rendered on the second launch");
  const after = await readTheme(frame);
  await win.screenshot({ path: join(OUT, "shots", "stored-override.png") });
  if (!/vscode-dark/.test(after.bodyClass)) {
    throw new Error(`the workbench stopped being dark: ${after.bodyClass}`);
  }
  if (after.dataTheme !== "light") {
    throw new Error(
      `a stored "light" was ignored; data-theme is ${JSON.stringify(after.dataTheme)}`,
    );
  }
  return "workbench dark, data-theme=light, as chosen";
});

await app.close();
writeFileSync(join(OUT, "report.json"), JSON.stringify({ steps }, null, 2));
const failed = steps.filter((s) => !s.ok).length;
console.log(`\ntheme: ${steps.length - failed}/${steps.length} passed`);
process.exit(failed > 0 ? 1 : 0);
