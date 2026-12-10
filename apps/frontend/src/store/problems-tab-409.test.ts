/** The setting that hides the webview's own Problems tab inside VS Code (#409). */
import { beforeEach, describe, expect, it } from "vitest";

import { shownBottomTabs } from "../shell/BottomPanel";
import { registerBottomTab, resetBottomTabRegistry } from "../shell/registries/BottomTabRegistry";
import { useUiStore } from "./ui";

const component = () => null;

describe("the Problems tab setting (#409)", () => {
  beforeEach(() => {
    resetBottomTabRegistry();
    registerBottomTab({ id: "core.output", label: "Output", component, order: 30 });
    registerBottomTab({ id: "core.problems", label: "Problems", component, order: 40 });
    useUiStore.setState({
      problemsTabShown: true,
      bottomPanelVisible: false,
      activeBottomTabId: "core.output",
    });
  });

  it("offers the tab by default and leaves it out once hidden", () => {
    expect(shownBottomTabs(true).map((tab) => tab.id)).toEqual(["core.output", "core.problems"]);
    expect(shownBottomTabs(false).map((tab) => tab.id)).toEqual(["core.output"]);
  });

  it("closes a panel left open on the Problems tab, giving its height to the canvas", () => {
    useUiStore.getState().focusBottomTab("core.problems");
    expect(useUiStore.getState().bottomPanelVisible).toBe(true);
    useUiStore.getState().setProblemsTabShown(false);
    expect(useUiStore.getState().bottomPanelVisible).toBe(false);
    expect(useUiStore.getState().activeBottomTabId).toBe("core.output");
  });

  it("leaves a panel open on another tab alone", () => {
    useUiStore.getState().focusBottomTab("core.output");
    useUiStore.getState().setProblemsTabShown(false);
    expect(useUiStore.getState().bottomPanelVisible).toBe(true);
  });

  it("does not let a run's findings open a hidden tab, and does once it is shown again", () => {
    useUiStore.getState().setProblemsTabShown(false);
    useUiStore.getState().focusBottomTab("core.problems");
    expect(useUiStore.getState().bottomPanelVisible).toBe(false);
    useUiStore.getState().setProblemsTabShown(true);
    useUiStore.getState().focusBottomTab("core.problems");
    expect(useUiStore.getState().bottomPanelVisible).toBe(true);
    expect(useUiStore.getState().activeBottomTabId).toBe("core.problems");
  });
});
