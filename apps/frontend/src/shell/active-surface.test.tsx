import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import registerCanvasTab from "../canvas/register";
import { GSIM_INIT_GLOBAL } from "../ipc/vscode-protocol";
import registerNetlistTab from "../netlist/register";
import { useIpcStore } from "../store";
import { ActiveTabToolbar } from "./ActiveTabToolbar";
import { surfaceIdFor } from "./active-surface";

/**
 * The surface and the toolbar cannot disagree (#343).
 *
 * `App` pins what it draws to `core.schematic` when hosted, because VS Code supplies the tab
 * strip and a webview must not move its own surface. `ActiveTabToolbar` read
 * `activeEditorTabId` instead, so the two parted company whenever anything moved that id —
 * `File > Import SPICE netlist…`, reopening a recent netlist, or `Ctrl+Shift+Tab`, which is one
 * of the chords the extension forwards. The schematic stayed on screen; its tools vanished.
 *
 * Measured, rather than assumed, on the way in: a **run** does not do this. `plotRunResult`
 * posts `gsim/showWaveforms` and returns when hosted, so `setActiveEditorTab("core.waveform")`
 * is never reached there. The first version of #343 claimed every run lost the toolbar; driving
 * a real run showed otherwise, and `run.mjs` now records it.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = join(HERE, "..");

type Hosted = Record<string, unknown>;

function host(role: "schematic" | null): void {
  const globals = globalThis as Hosted;
  if (role === null) {
    delete globals[GSIM_INIT_GLOBAL];
    return;
  }
  globals[GSIM_INIT_GLOBAL] = { role };
}

function sourceFiles(dir: string): { path: string; text: string }[] {
  const out: { path: string; text: string }[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(full));
    else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
      out.push({ path: relative(SRC, full), text: readFileSync(full, "utf8") });
    }
  }
  return out;
}

describe("the rendered surface has one answer", () => {
  afterEach(() => {
    host(null);
    useIpcStore.getState().setActiveEditorTab("core.schematic");
  });

  it("pins the surface to the schematic when hosted, whatever the store says", () => {
    host("schematic");
    expect(surfaceIdFor("core.netlist")).toBe("core.schematic");
    expect(surfaceIdFor("core.waveform")).toBe("core.schematic");
  });

  it("follows the active tab when not hosted, where the tabs are real", () => {
    host(null);
    expect(surfaceIdFor("core.netlist")).toBe("core.netlist");
  });

  it("keeps the schematic toolbar while hosted and the tab id has moved", () => {
    // The exact state an import leaves behind: id on `core.netlist`, schematic on screen.
    //
    // Both tabs are registered on purpose. `ActiveTabToolbar` falls back to `tabs[0]` when the
    // active id resolves to nothing, and with only the canvas registered that fallback *is* the
    // schematic — so this assertion passed even with the bug put back, until the netlist tab
    // was here for `core.netlist` to resolve to.
    registerCanvasTab();
    registerNetlistTab();
    host("schematic");
    useIpcStore.getState().setActiveEditorTab("core.netlist");
    render(<ActiveTabToolbar onAction={() => undefined} />);
    expect(screen.queryByText("Wire")).not.toBeNull();
    expect(screen.queryByText("Select")).not.toBeNull();
  });

  it("is the only place that decides which surface is live", () => {
    // A second file working this out for itself is the defect, not a style problem: that is
    // precisely how the toolbar and the surface came to disagree.
    const offenders = sourceFiles(SRC).filter(
      (file) =>
        file.path !== join("shell", "active-surface.ts") &&
        /getWebviewInit\(\)[^\n]*core\.schematic/.test(file.text),
    );
    expect(offenders.map((file) => file.path)).toEqual([]);
  });
});
