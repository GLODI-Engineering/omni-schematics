import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * The manifest invariants that decide whether a contributed chord ever fires (#598).
 *
 * VS Code builds the `when` of a contributed keybinding as
 * `and(command.precondition, when)` -- `_asCommandRule` in its keybinding
 * service -- and a command's precondition is its manifest `enablement`. So
 * `"enablement": "false"` on `omniSchematics.forwardChord`, written to keep a
 * meaningless entry out of the Command Palette, stored all 28 contributed
 * chords as `when: false`. They were listed in the Keyboard Shortcuts editor,
 * published in `docs/keyboard-conflicts.md`, and not one of them had ever
 * fired: VS Code's own default-keybindings dump showed `"when": "false"` on
 * every one, and the resolver's log showed the chords reaching built-in
 * commands instead.
 *
 * Nothing in the editor could have caught it, because nothing in the editor is
 * involved: the keystroke never arrives. Hence a test over the manifest.
 */
const manifest = JSON.parse(readFileSync(join(__dirname, "..", "package.json"), "utf8")) as {
  contributes: {
    commands: Array<{ command: string; enablement?: string }>;
    keybindings: Array<{ key: string; command: string; when?: string; args?: { chord?: string } }>;
    menus: { commandPalette?: Array<{ command: string; when?: string }> };
  };
};

const FORWARD = "omniSchematics.forwardChord";

describe("a contributed chord can actually fire (#598)", () => {
  it("gives the forwarding command no enablement, which VS Code would AND into every chord", () => {
    const command = manifest.contributes.commands.find((entry) => entry.command === FORWARD);
    expect(command).toBeDefined();
    expect(command?.enablement).toBeUndefined();
  });

  it("keeps it out of the Command Palette the way that does not disable it", () => {
    // The palette is the reason `enablement` was there. This is the same
    // intention expressed where it only hides.
    const hidden = manifest.contributes.menus.commandPalette?.find(
      (entry) => entry.command === FORWARD,
    );
    expect(hidden).toBeDefined();
    expect(hidden?.when).toBe("false");
  });

  it("gives no contributed command an enablement that would kill its chords", () => {
    // The same trap for anything else that grows a keybinding later.
    const bound = new Set(manifest.contributes.keybindings.map((entry) => entry.command));
    const disabled = manifest.contributes.commands.filter(
      (entry) => bound.has(entry.command) && entry.enablement !== undefined,
    );
    expect(disabled).toEqual([]);
  });

  it("claims Ctrl+G, which opens VS Code's Go to line picker with no editor open", () => {
    const ctrlG = manifest.contributes.keybindings.find((entry) => entry.key === "ctrl+g");
    expect(ctrlG?.command).toBe(FORWARD);
    expect(ctrlG?.args?.chord).toBe("Ctrl+G");
  });

  it("guards every claimed chord on the schematic being the active editor", () => {
    // A chord claimed unconditionally would be taken from the whole window.
    const unguarded = manifest.contributes.keybindings.filter(
      (entry) => !entry.when?.includes("activeCustomEditorId == 'omniSchematics.schematic'"),
    );
    expect(unguarded).toEqual([]);
  });
});
