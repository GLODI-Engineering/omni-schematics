import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
/**
 * The webview's Problems tab and VS Code's Problems panel list the same findings, and a setting
 * hides the webview's tab and gives its room to the canvas, live (#409).
 *
 * Before #409 the webview's own producers -- the canvas port check, the compiler's notes, a
 * run's rule events -- reached only the webview's tab, so a sheet with a broken wire showed
 * errors there and a clean VS Code panel whose status bar said 0.
 *
 * The sheet: a 10 V source across two 1 kΩ resistors, where r1 carries a 1 V rating (so the
 * run fires a rule), two capacitors in series leaving a node with no DC path (so the compiler
 * adds a reference and says so), and a wire to the ground's port `p`, which it does not have
 * (so the port check reports it). The engine refuses a wire to an undeclared port, so the
 * broken wire is checked first and then deleted, on the canvas, before the run.
 *
 * | step | what is actually checked |
 * |---|---|
 * | the broken wire is in both views | the port check's entry is in the webview tab and in VS Code's panel |
 * | deleting it clears both | neither view still lists it |
 * | a run's note and rule event are in both | every entry of the webview tab is in VS Code's panel |
 * | the setting hides the tab live | no Problems tab, no panel, and the canvas is taller |
 * | the setting restores it live | the tab is back, and the canvas gives the room back when it opens |
 */
import { launchVSCode } from "./vscode.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const S = process.env.S ?? "/tmp/gsim-ui";
const REPO = process.env.REPO ?? join(HERE, "..", "..");
const OUT = process.env.OUT ?? join(S, "problems-agree");
const SOLVER = process.env.SOLVER;
if (!SOLVER || !existsSync(SOLVER)) {
  console.log("SOLVER is unset or missing — set it to a general-simulator binary");
  process.exit(2);
}

mkdirSync(join(OUT, "shots"), { recursive: true });
const WS = join(S, "ws-problems-agree");
mkdirSync(WS, { recursive: true });
const SETTINGS = join(S, "udd-problems-agree", "User", "settings.json");
mkdirSync(dirname(SETTINGS), { recursive: true });
const writeSettings = (extra = {}) =>
  writeFileSync(
    SETTINGS,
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
        ...extra,
      },
      null,
      2,
    ),
  );
writeSettings();

const doc = join(WS, "problems-agree.gsim_sch");
copyFileSync(join(HERE, "fixtures", "problems-agree.gsim_sch"), doc);

const steps = [];
const step = async (name, fn) => {
  const t0 = Date.now();
  try {
    const detail = await fn();
    steps.push({ name, ok: true, ms: Date.now() - t0, detail: detail ?? "" });
    console.log(`  ok    ${name}${detail ? ` — ${detail}` : ""}`);
  } catch (e) {
    steps.push({ name, ok: false, ms: Date.now() - t0, detail: String(e.message).slice(0, 2000) });
    console.log(`  FAIL  ${name} — ${String(e.message).slice(0, 2000)}`);
  }
};

const { app, win } = await launchVSCode({ S, REPO, file: doc, profile: "problems-agree" });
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
const shot = (name) =>
  win.screenshot({ path: join(OUT, "shots", `${name}.png`), timeout: 15000 }).catch(() => {});
const until = async (what, fn, ms = 30000) => {
  const deadline = Date.now() + ms;
  let last;
  let seen = null;
  while (Date.now() < deadline) {
    last = await fn();
    if (last) return last;
    seen = { webview: await webview().catch(() => null), vscode: await vscodePanel() };
    await win.waitForTimeout(800);
  }
  throw new Error(`timed out waiting for ${what}; last seen ${JSON.stringify(seen)}`);
};

const canvas = await frameOf();
if (!canvas) {
  await shot("no-canvas");
  throw new Error("the canvas never rendered");
}

/** The webview's bottom panel: whether it is open, its tabs, its Problems entries. */
const webview = () =>
  canvas.evaluate(() => {
    const panel = document.querySelector(".bottom-panel");
    const surface = document.querySelector('[data-testid="canvas-surface"]');
    return {
      open: Boolean(panel),
      tabs: [...document.querySelectorAll(".bottom-panel__tab")].map((t) =>
        (t.querySelector("span")?.textContent ?? "").trim(),
      ),
      entries: [...document.querySelectorAll(".problems-view__item > div")].map((e) =>
        (e.textContent ?? "").replace(/\s+/g, " ").trim(),
      ),
      canvasHeight: surface ? Math.round(surface.getBoundingClientRect().height) : 0,
      viewportHeight: window.innerHeight,
    };
  });

/** VS Code's own Problems panel, one string per line of its text. */
const vscodePanel = async () => {
  const text = await win
    .locator(".markers-panel")
    .first()
    .innerText({ timeout: 3000 })
    .catch(() => "");
  return (
    text
      .split("\n")
      // Collapsed as the webview's text is: a value and its unit render with a wider gap here.
      .map((line) => line.replace(/\s+/g, " ").trim())
      .filter(Boolean)
  );
};
const openVsCodeProblems = async () => {
  // The status bar's count opens the panel; it toggles, so only when the panel is not showing.
  if (
    await win
      .locator(".markers-panel")
      .first()
      .isVisible()
      .catch(() => false)
  )
    return;
  await win.locator('[id="status.problems"]').first().click({ timeout: 10000 });
  await win.waitForTimeout(1200);
};
/** Open the webview's bottom panel on its Problems tab, by F7 and a click on the tab. */
const focusWebviewProblems = async () => {
  if (!(await webview()).open) {
    await canvas.locator('[data-testid="canvas-surface"]').click({ position: { x: 40, y: 40 } });
    await win.keyboard.press("F7");
    await win.waitForTimeout(900);
  }
  const tab = canvas.locator(".bottom-panel__tab", { hasText: "Problems" }).first();
  if (await tab.count()) await tab.click({ timeout: 5000 });
  await win.waitForTimeout(600);
};
/** The webview entries whose message VS Code's panel does not show. */
const missingFrom = (vs, entries) =>
  entries.filter((entry) => !vs.some((line) => line.includes(entry.slice(0, 50))));

await step("the broken wire is listed in the webview tab and in VS Code's panel", async () => {
  await focusWebviewProblems();
  const w = await until("the port check's entry", async () => {
    const state = await webview();
    return state.entries.some((e) => /gnd/i.test(e) && /\bp\b/.test(e)) ? state : null;
  });
  await openVsCodeProblems();
  const vs = await until("VS Code's panel to list it", async () => {
    const rows = await vscodePanel();
    return missingFrom(rows, w.entries).length === 0 && rows.length > 0 ? rows : null;
  });
  await shot("01-broken-wire");
  return `webview: ${w.entries.join(" / ")} | VS Code: ${vs.join(" / ")}`;
});

await step("deleting the wire on the canvas clears it from both", async () => {
  const edge = canvas.locator('[data-testid="rf__edge-w8"] .wire-edge__hit').first();
  const at = await edge.evaluate((path) => {
    // Near r2's end: the far end runs into the ground symbol, where w4 also lands.
    const p = path.getPointAtLength(path.getTotalLength() * 0.1);
    const box = path.getBoundingClientRect();
    const m = path.getScreenCTM();
    return { x: p.x * m.a + m.e - box.left, y: p.y * m.d + m.f - box.top };
  });
  await edge.click({ position: at, force: true });
  await win.keyboard.press("Delete");
  await until("the webview tab to drop it", async () => {
    const state = await webview();
    return state.entries.every((e) => !/gnd/i.test(e)) ? state : null;
  });
  const rows = await until("VS Code's panel to drop it", async () => {
    const r = await vscodePanel();
    return r.every((row) => !/gnd/i.test(row)) ? r : null;
  });
  await shot("02-wire-deleted");
  return `VS Code rows now: ${rows.length}`;
});

await step("a run's compiler note and rule event are in both views", async () => {
  await canvas.getByRole("button", { name: /^Run$/i }).first().click({ timeout: 10000 });
  await focusWebviewProblems();
  const w = await until(
    "the note and the rule event in the webview tab",
    async () => {
      const state = await webview();
      const note = state.entries.some((e) => /DC path/i.test(e));
      const rule = state.entries.some((e) => /v_max|r1/i.test(e) && !/DC path/i.test(e));
      return note && rule ? state : null;
    },
    90000,
  );
  await openVsCodeProblems();
  const vs = await until("every webview entry in VS Code's panel", async () => {
    const rows = await vscodePanel();
    return missingFrom(rows, w.entries).length === 0 ? rows : null;
  });
  await shot("03-after-run");
  return `webview ${w.entries.length} entries, all in VS Code's ${vs.length} rows`;
});

let shownHeight = 0;
await step(
  "turning the setting off hides the tab live and gives its room to the canvas",
  async () => {
    await focusWebviewProblems();
    const before = await webview();
    if (!before.open || !before.tabs.includes("Problems")) {
      throw new Error(`the Problems tab is not open: ${JSON.stringify(before.tabs)}`);
    }
    shownHeight = before.canvasHeight;
    writeSettings({ "omniSchematics.problems.showEditorTab": false });
    const after = await until("the tab to go", async () => {
      const state = await webview();
      return !state.tabs.includes("Problems") && !state.open ? state : null;
    });
    if (after.canvasHeight <= before.canvasHeight) {
      throw new Error(`the canvas did not grow: ${before.canvasHeight} -> ${after.canvasHeight}`);
    }
    await shot("04-hidden");
    return `canvas ${before.canvasHeight} -> ${after.canvasHeight} px, no panel`;
  },
);

await step(
  "a hidden tab is not reopened by the shortcut, and the findings stay in VS Code",
  async () => {
    await focusWebviewProblems();
    const state = await webview();
    if (state.tabs.includes("Problems")) throw new Error("the hidden tab came back");
    const rows = await vscodePanel();
    if (rows.length === 0) throw new Error("VS Code's panel emptied");
    return `tabs: ${state.tabs.join(", ") || "(panel closed)"}; VS Code rows ${rows.length}`;
  },
);

await step("turning it back on restores the tab live", async () => {
  writeSettings({ "omniSchematics.problems.showEditorTab": true });
  await win.waitForTimeout(1500);
  await focusWebviewProblems();
  const state = await until("the tab to return", async () => {
    const s = await webview();
    return s.tabs.includes("Problems") && s.entries.length > 0 ? s : null;
  });
  if (state.canvasHeight !== shownHeight) {
    throw new Error(`canvas ${state.canvasHeight} px with the tab open, was ${shownHeight}`);
  }
  await shot("05-restored");
  return `tab back with ${state.entries.length} entries; canvas ${state.canvasHeight} px again`;
});

const failed = steps.filter((s) => !s.ok);
writeFileSync(join(OUT, "report.json"), `${JSON.stringify({ steps }, null, 2)}\n`);
console.log(`\n${steps.length - failed.length}/${steps.length} steps ok; shots in ${OUT}/shots`);
await app.close();
process.exit(failed.length === 0 ? 0 : 1);
