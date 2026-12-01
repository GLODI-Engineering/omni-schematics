import { describe, expect, it } from "vitest";

import { followVsCodeTheme, themeChosenByUser, themeFromBody } from "./vscode-theme";

function bodyWith(...classes: string[]): Element {
  const element = document.createElement("div");
  for (const name of classes) element.classList.add(name);
  return element;
}

describe("themeFromBody", () => {
  it("reads the class VS Code puts on a webview's body", () => {
    expect(themeFromBody(bodyWith("vscode-light"))).toBe("light");
    expect(themeFromBody(bodyWith("vscode-dark"))).toBe("dark");
  });

  it("treats high contrast as dark, and its light variant as light", () => {
    // `vscode-high-contrast-light` carries `vscode-high-contrast` as well,
    // so checking the generic class first makes every high-contrast theme
    // read as dark — including the white one.
    expect(themeFromBody(bodyWith("vscode-high-contrast"))).toBe("dark");
    expect(themeFromBody(bodyWith("vscode-high-contrast", "vscode-high-contrast-light"))).toBe(
      "light",
    );
  });

  it("says nothing when this is not a webview", () => {
    // The dev server and the render harnesses set data-theme themselves;
    // guessing here would override them.
    expect(themeFromBody(bodyWith())).toBeNull();
    expect(themeFromBody(null)).toBeNull();
  });
});

describe("themeChosenByUser", () => {
  it("returns nothing when the user has never chosen a theme", () => {
    // This is #221. A fresh webview has no stored key, and the boot effect
    // used to read that null as "light" and write it over the `dark` the
    // workbench had just asked for. Nothing is the only correct answer here:
    // VS Code's theme is the default, so there is nothing for the app to apply.
    expect(themeChosenByUser(null)).toBeNull();
    expect(themeChosenByUser(undefined)).toBeNull();
  });

  it("returns the theme the user chose", () => {
    expect(themeChosenByUser("dark")).toBe("dark");
    expect(themeChosenByUser("light")).toBe("light");
  });

  it("returns nothing for a value it does not recognise", () => {
    // localStorage is a string store shared with the rest of the page and
    // survives upgrades, so the key can hold anything. An unreadable value
    // means "no choice recorded" rather than a default, or this is #221 again
    // by a different route.
    expect(themeChosenByUser("")).toBeNull();
    expect(themeChosenByUser("Dark")).toBeNull();
    expect(themeChosenByUser("system")).toBeNull();
    expect(themeChosenByUser("true")).toBeNull();
  });
});

describe("followVsCodeTheme", () => {
  it("applies the theme that is already set", () => {
    document.body.className = "vscode-dark";
    document.documentElement.removeAttribute("data-theme");
    const stop = followVsCodeTheme();
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    stop();
  });

  it("follows a theme switch, which happens without a reload", async () => {
    document.body.className = "vscode-dark";
    const stop = followVsCodeTheme();
    document.body.className = "vscode-light";
    // MutationObserver callbacks are delivered as microtasks.
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    stop();
  });

  it("leaves an explicitly set theme alone outside VS Code", () => {
    document.body.className = "";
    document.documentElement.setAttribute("data-theme", "light");
    const stop = followVsCodeTheme();
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    stop();
  });
});
