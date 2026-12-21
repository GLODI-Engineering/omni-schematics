/**
 * The scope column, checked against VS Code's own default keybindings (#632).
 *
 * `vscode-default-keybindings.ts` is a hand-made claim about someone else's product: for each
 * chord the schematic also binds, whether VS Code's own binding fires while a webview has
 * focus. It has been wrong twice. #598 found `Ctrl+G` called editor-scoped when its picker
 * opens with no editor at all, and reading the dump then showed seven more rows whose command
 * VS Code binds with **no `when` clause**.
 *
 * So the claim is checked rather than reviewed. `Preferences: Open Default Keyboard Shortcuts
 * (JSON)` writes VS Code's whole default keymap -- a thousand-odd entries with their `when`
 * clauses -- and this reads it out of the clipboard through the Electron main process, because
 * the editor it opens in is a Monaco instance whose text no DOM query returns whole.
 *
 * | step | what is actually checked |
 * |---|---|
 * | the dump is read | VS Code's defaults arrive, with our own 30 contributed chords among them |
 * | every claimed chord is live | not one of ours is stored as `when: false`, which is #598 |
 * | no `editor` row is bound unconditionally | the claim the column makes, against the evidence |
 * | every `webview` row is | the exemption is used only where it is true |
 */
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { launchVSCode } from "./vscode.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const S = process.env.S ?? "/tmp/gsim-ui";
const REPO = process.env.REPO ?? join(HERE, "..", "..");
const OUT = process.env.OUT ?? join(S, "keybinding-scope-audit");

mkdirSync(join(OUT, "shots"), { recursive: true });
mkdirSync(join(S, "ws"), { recursive: true });
mkdirSync(join(S, "udd-scope", "User"), { recursive: true });
writeFileSync(
  join(S, "udd-scope", "User", "settings.json"),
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

const doc = join(S, "ws", "scope-audit.gsim_sch");
copyFileSync(join(HERE, "fixtures", "wired-commands.gsim_sch"), doc);

const steps = [];
const step = async (name, fn) => {
  try {
    const detail = await fn();
    steps.push({ name, ok: true, detail: detail ?? "" });
    console.log(`  ok    ${name}${detail ? ` — ${detail}` : ""}`);
  } catch (e) {
    steps.push({ name, ok: false, detail: String(e.message).slice(0, 400) });
    console.log(`  FAIL  ${name} — ${String(e.message).slice(0, 400)}`);
  }
};

/** The table, parsed the way the generator parses it. */
const TABLE_SOURCE = (await import("node:fs")).readFileSync(
  join(REPO, "apps/vscode-extension/src/vscode-default-keybindings.ts"),
  "utf8",
);
const table = [
  ...TABLE_SOURCE.slice(TABLE_SOURCE.indexOf("export const VSCODE_DEFAULTS")).matchAll(
    /\{\s*chord:\s*"((?:[^"\\]|\\.)*)"\s*,\s*command:\s*"([^"]+)"\s*,\s*does:\s*"([^"]+)"\s*,\s*scope:\s*"(workbench|editor|webview)"/g,
  ),
].map(([, chord, command, does, scope]) => ({ chord, command, does, scope }));

const { app, win } = await launchVSCode({ S, REPO, file: doc, profile: "scope" });
await win.waitForTimeout(8000);

const defaults = [];
await step("VS Code's default keybindings are read", async () => {
  await win.keyboard.press("Control+Shift+P");
  await win.waitForTimeout(1200);
  await win.keyboard.type("Open Default Keyboard Shortcuts (JSON)", { delay: 25 });
  await win.waitForTimeout(2000);
  await win.keyboard.press("Enter");
  await win.waitForTimeout(4000);
  // Through the clipboard: the dump opens in a Monaco editor, which renders only the lines in
  // view, so reading its DOM would audit a screenful.
  await win.keyboard.press("Control+A");
  await win.waitForTimeout(600);
  await win.keyboard.press("Control+C");
  await win.waitForTimeout(1500);
  const text = await app.evaluate(({ clipboard }) => clipboard.readText());
  writeFileSync(join(OUT, "vscode-defaults.json"), text);
  await win.screenshot({ path: join(OUT, "shots", "01-dump.png") });

  for (const match of text.matchAll(
    /\{\s*"key":\s*"([^"]+)",\s*"command":\s*"([^"]+)"(?:,\s*"when":\s*"((?:[^"\\]|\\.)*)")?/g,
  )) {
    defaults.push({ key: match[1], command: match[2], when: match[3] });
  }
  if (defaults.length < 200) {
    throw new Error(`${defaults.length} entries read; the dump did not arrive`);
  }
  return `${defaults.length} entries`;
});

const byCommand = new Map();
for (const entry of defaults) {
  if (!byCommand.has(entry.command)) byCommand.set(entry.command, []);
  byCommand.get(entry.command).push(entry);
}

await step("every chord the extension claims is live, not `when: false`", async () => {
  const ours = defaults.filter((entry) => entry.command === "omniSchematics.forwardChord");
  if (ours.length === 0) throw new Error("the extension contributes no keybindings at all");
  const dead = ours.filter((entry) => (entry.when ?? "").trim() === "false");
  if (dead.length > 0) {
    throw new Error(
      `${dead.length} of ${ours.length} chord(s) stored as when:false — ${dead
        .map((entry) => entry.key)
        .join(", ")}`,
    );
  }
  return `${ours.length} chord(s), none disabled`;
});

/** A binding with no `when` fires whatever has focus, a webview included. */
const unconditioned = (command) => (byCommand.get(command) ?? []).filter((entry) => !entry.when);

await step("no `editor` row is bound unconditionally by VS Code", async () => {
  const wrong = table
    .filter((row) => row.scope === "editor" && byCommand.has(row.command))
    .filter((row) => unconditioned(row.command).length > 0);
  if (wrong.length > 0) {
    throw new Error(
      `${wrong.length} row(s) call a command editor-scoped that VS Code binds with no when: ${wrong
        .map((row) => `${row.chord} -> ${row.command}`)
        .join("; ")}`,
    );
  }
  return `${table.filter((row) => row.scope === "editor").length} editor row(s) checked`;
});

await step("every `webview` row really is bound unconditionally", async () => {
  // The exemption says "VS Code binds this with no when, and forwards it into the page". The
  // first half is checkable here; a row that does not need the exemption should not have it.
  const rows = table.filter((row) => row.scope === "webview");
  const needless = rows.filter(
    (row) => byCommand.has(row.command) && unconditioned(row.command).length === 0,
  );
  if (needless.length > 0) {
    throw new Error(
      `${needless.length} row(s) marked webview that VS Code binds conditionally: ${needless
        .map((row) => row.chord)
        .join(", ")}`,
    );
  }
  return `${rows.length} webview row(s) checked`;
});

writeFileSync(join(OUT, "report.json"), `${JSON.stringify({ steps }, null, 2)}\n`);
await app.close();

const failed = steps.filter((entry) => !entry.ok);
console.log(`\n${steps.length - failed.length}/${steps.length} steps passed`);
if (failed.length > 0) process.exit(1);
