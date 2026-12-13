/**
 * #526: inside VS Code the editor draws no bottom panel; each of its tabs, and its key, is the
 * window's own place. In the browser nothing changes.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const host = vi.hoisted(() => ({ inVsCode: false, posted: [] as unknown[] }));
vi.mock("../ipc/vscode-host", () => ({
  isVsCodeHost: () => host.inVsCode,
  postToHost: (message: unknown) => host.posted.push(message),
}));

import { useUiStore } from "../store";
import { hasOwnBottomPanel, revealBottomSurface, toggleBottomSurface } from "./bottom-surface";

describe("the bottom panel's places (#526)", () => {
  beforeEach(() => {
    host.posted = [];
    useUiStore.setState(useUiStore.getInitialState());
  });

  it("inside VS Code: no panel of its own, and each tab is the window's", () => {
    host.inVsCode = true;
    expect(hasOwnBottomPanel()).toBe(false);
    revealBottomSurface("core.output");
    revealBottomSurface("core.problems");
    toggleBottomSurface();
    expect(host.posted).toEqual([
      { type: "gsim/showRunOutput" },
      { type: "gsim/showProblems" },
      { type: "gsim/togglePanel" },
    ]);
    // The editor's own panel is never opened.
    expect(useUiStore.getState().bottomPanelVisible).toBe(
      useUiStore.getInitialState().bottomPanelVisible,
    );
  });

  it("in the browser: the editor's own panel, as before", () => {
    host.inVsCode = false;
    expect(hasOwnBottomPanel()).toBe(true);
    revealBottomSurface("core.problems");
    expect(useUiStore.getState().bottomPanelVisible).toBe(true);
    expect(useUiStore.getState().activeBottomTabId).toBe("core.problems");
    toggleBottomSurface();
    expect(useUiStore.getState().bottomPanelVisible).toBe(false);
    expect(host.posted).toEqual([]);
  });
});
