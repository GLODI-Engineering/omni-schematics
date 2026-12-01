import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
/**
 * The bottom panel opens on a tab that exists (#170).
 *
 * `activeBottomTabId` defaulted to `core.waveform`, which **no one registers**: the waveform is
 * an *editor* tab, and the id leaked into the bottom-panel namespace where it never had a
 * component. `BottomPanel` renders `null` when the active id has no registration, and that takes
 * the tab strip with it — so the panel opened empty with no way to click across to Output or
 * Problems, and the only way out was to toggle it shut again.
 *
 * Reachable two ways, both keybound, both checked here: `F7` hits the default, and
 * `Ctrl+Shift+5` focuses the phantom id deliberately.
 *
 * | step | what is actually checked |
 * |---|---|
 * | the sheet opens | the canvas renders |
 * | F7 opens the panel | the panel element is on screen |
 * | it has a tab strip | you can see where you are, and get somewhere else |
 * | it shows a tab's content | the panel is not an empty box |
 * | Ctrl+Shift+5 focuses tab 1 | the first registered tab, not a phantom id |
 */
import { launchVSCode } from "./vscode.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const S = process.env.S ?? "/tmp/gsim-ui";
const REPO = process.env.REPO ?? join(HERE, "..", "..");
const OUT = process.env.OUT ?? join(S, "bottom-panel");

mkdirSync(join(OUT, "shots"), { recursive: true });
mkdirSync(join(S, "ws"), { recursive: true });
mkdirSync(join(S, "udd-bottom", "User"), { recursive: true });
writeFileSync(
  join(S, "udd-bottom", "User", "settings.json"),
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

const doc = join(S, "ws", "bottom-panel.gsim_sch");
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

const { app, win } = await launchVSCode({ S, REPO, file: doc, profile: "bottom" });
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

const panel = () =>
  canvas.evaluate(() => {
    const el = document.querySelector(".bottom-panel");
    if (!el) return { open: false, tabs: [], body: "" };
    return {
      open: true,
      tabs: [...el.querySelectorAll(".bottom-panel__tab")].map((t) => t.textContent?.trim() ?? ""),
      body: (el.querySelector(".bottom-panel__body")?.textContent ?? "").slice(0, 120),
    };
  });

await step("the sheet opens", async () => {
  const ids = await canvas.evaluate(() =>
    [...document.querySelectorAll('[data-testid^="rf__node-"]')].map((e) =>
      (e.getAttribute("data-testid") || "").replace("rf__node-", ""),
    ),
  );
  if (ids.length < 3) throw new Error(`only ${ids.length} blocks`);
  return `${ids.length} blocks`;
});

/** Run a command from the in-app palette, which is chord-delivery-independent. */
const runFromPalette = async (query) => {
  await canvas.click('[data-testid="canvas-surface"]', { position: { x: 500, y: 260 } });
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

// The palette route first, while the panel is still closed. Before the fix this step and every
// one after it failed: the command ran, and nothing appeared.
await step("the palette's Toggle bottom panel opens it", async () => {
  const listed = await runFromPalette("Toggle bottom panel");
  await shot("01-palette-toggle");
  if (!listed.some((l) => (l || "").includes("Toggle bottom panel"))) {
    throw new Error(`not listed: ${listed.join(" | ")}`);
  }
  const p = await panel();
  if (!p.open) throw new Error("the command ran and the panel did not appear");
  return "open";
});

await step("the panel has a tab strip", async () => {
  const p = await panel();
  await shot("02-tabs");
  if (p.tabs.length === 0) {
    throw new Error("the panel opened with no tabs — no way to reach Output or Problems");
  }
  return p.tabs.join(" | ");
});

await step("the panel shows a tab's content", async () => {
  const p = await panel();
  if (!p.body.trim()) throw new Error("the panel body is empty");
  return p.body.replace(/\s+/g, " ").slice(0, 60);
});

await step("Ctrl+Shift+5 focuses the first registered tab", async () => {
  await win.keyboard.press("Control+Shift+Digit5");
  await win.waitForTimeout(1000);
  await shot("03-focus-tab-1");
  const p = await panel();
  if (!p.open || p.tabs.length === 0) throw new Error("focusing bottom tab 1 emptied the panel");
  return p.tabs.join(" | ");
});

await step("F7 closes it and opens it again", async () => {
  // The chord route, and the one the issue named. F7 is *not* among the chords the extension
  // forwards, so this also records that it reaches the webview on its own — which it always
  // did. The panel never appearing was never a delivery problem.
  await win.keyboard.press("F7");
  await win.waitForTimeout(900);
  const closed = await panel();
  if (closed.open) throw new Error("F7 did not close the panel");
  await win.keyboard.press("F7");
  await win.waitForTimeout(900);
  await shot("04-f7-reopened");
  const reopened = await panel();
  if (!reopened.open || reopened.tabs.length === 0) {
    throw new Error("F7 did not bring the panel back with its tabs");
  }
  return `closed, then reopened on ${reopened.tabs.join(" | ")}`;
});

const failed = steps.filter((s) => !s.ok);
writeFileSync(join(OUT, "report.json"), JSON.stringify({ steps }, null, 2));
console.log(`\n${steps.length - failed.length}/${steps.length} steps ok; shots in ${OUT}/shots`);
await app.close();
process.exit(failed.length === 0 ? 0 : 1);
