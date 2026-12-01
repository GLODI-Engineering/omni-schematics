import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { beforeAll, describe, expect, it } from "vitest";

import registerOutputSurface from "../output/register";
import registerProblemsSurface from "../problems/register";
import { BOTTOM_TAB_IDS, useUiStore } from "../store/ui";
import { listBottomTabs } from "./registries/BottomTabRegistry";

/**
 * A surface the shell can be told to show must be one something registered.
 *
 * `activeBottomTabId` defaulted to `core.waveform` and nothing ever called
 * `registerBottomTab` for it — the waveform is an *editor* tab, and its id had leaked into the
 * bottom-panel union as a second, hand-maintained copy. `BottomPanel` renders nothing when the
 * active id has no registration, so from a fresh editor the bottom panel **could not be opened
 * at all**: not by `F7`, and not by its own palette command. Output and Problems were reachable
 * only after a Run, because a run is what called `focusBottomTab` with an id that exists (#170).
 *
 * This is the third shape of the same defect, after a dialog listening for an event nothing
 * dispatched (#333) and a command handler nothing could invoke (#326). All three are a name on
 * one side of a registry with nothing on the other, and none of the existing guards looked at
 * registries. This one does.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = join(HERE, "..", "App.tsx");

describe("every bottom tab the shell can show is registered", () => {
  beforeAll(() => {
    registerOutputSurface();
    registerProblemsSurface();
  });

  it("registers a component for every id in the union", () => {
    const registered = new Set(listBottomTabs().map((tab) => tab.id));
    expect([...BOTTOM_TAB_IDS].filter((id) => !registered.has(id))).toEqual([]);
  });

  it("finds tabs at all, so an empty registry cannot pass", () => {
    expect(listBottomTabs().length).toBeGreaterThanOrEqual(2);
    expect(BOTTOM_TAB_IDS.length).toBeGreaterThanOrEqual(2);
  });

  it("opens on a tab that exists", () => {
    // The default is what `F7` lands on before anything has focused a tab, and it is the one
    // that was wrong. A default outside the registry makes the panel unopenable.
    const registered = new Set(listBottomTabs().map((tab) => tab.id));
    expect(registered.has(useUiStore.getState().activeBottomTabId)).toBe(true);
  });

  it("names no bottom tab in App.tsx that the registry does not have", () => {
    // `focusBottomTab("…")` with a literal is how the phantom id was reached deliberately, from
    // `shell.focus-tab-1`. Those call sites are now positional, so this should find only ids
    // that exist — and fail loudly if someone hardcodes one again.
    const app = readFileSync(APP, "utf8");
    // The cast is deliberate in the pattern: with the union now derived from a value, a plain
    // bad literal no longer compiles, so the only way back in is `"core.waveform" as never`.
    // A regex that stopped at `")` would miss exactly the case still worth guarding.
    const named = [...app.matchAll(/focusBottomTab\(\s*"([\w.]+)"(?:\s+as\s+[\w.]+)?\s*\)/g)].map(
      (m) => m[1],
    );
    const registered = new Set(listBottomTabs().map((tab) => tab.id));
    expect(named.filter((id) => !registered.has(id))).toEqual([]);
  });

  it("keeps the waveform out of the bottom panel, where it has no component", () => {
    // It is an editor tab. Putting its id back in this union without registering a bottom-panel
    // component for it reproduces #170 exactly.
    expect([...BOTTOM_TAB_IDS]).not.toContain("core.waveform");
  });
});
