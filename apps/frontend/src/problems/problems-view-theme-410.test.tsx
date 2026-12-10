/**
 * #410: a Problems tab entry is legible in a dark theme, and a record's lines stay apart.
 *
 * The entry hard-coded light backgrounds (`#ffffff`, `#fffbeb`) and inherited the theme's
 * foreground, so in VS Code's dark theme a warning was pale text on pale yellow. jsdom computes
 * no colours, so this reads the declarations, as `library-panel-css.test.ts` does. The real-window
 * check is a screenshot in VS Code's default dark theme (the PR's).
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import { render } from "@testing-library/react";
import React from "react";
import { describe, expect, it } from "vitest";

import { ProblemsView } from "./ProblemsView";

const CSS = readFileSync(path.resolve(process.cwd(), "src/styles/app.css"), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);

/** The declaration block of the one rule whose selector is exactly `selector`. */
function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const found = [...CSS.matchAll(new RegExp(`(?:^|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`, "g"))];
  if (found.length !== 1) throw new Error(`app.css has ${found.length} rules for ${selector}`);
  return found[0]?.[1] ?? "";
}

/** The value of `property` in a declaration block. */
function value(block: string, property: string): string | undefined {
  return new RegExp(`(?:^|;)\\s*${property}\\s*:\\s*([^;]+)`).exec(block)?.[1]?.trim();
}

describe("a Problems entry takes its colours from the theme (#410)", () => {
  it.each([
    ".problems-view__item",
    ".severity-error",
    ".severity-warning",
    ".bottom-panel",
    ".bottom-panel__badge",
  ])("%s sets its background and its text colour from VS Code's theme, together", (selector) => {
    const block = rule(selector);
    const background = value(block, "background");
    const color = value(block, "color");
    // Both set, so neither is inherited against the other; both from the theme first.
    expect(background).toMatch(/^var\(--vscode-/);
    expect(color).toMatch(/^var\(--vscode-/);
  });

  it("keeps a record's lines on their own lines", () => {
    expect(value(rule(".problems-view__summary"), "white-space")).toBe("pre-line");
    const { container } = render(
      React.createElement(ProblemsView, {
        problems: [
          {
            id: "p",
            severity: "warning" as const,
            summary: "the table was read past its last point\n\nAffects block lut.",
            blockId: "lut",
          },
        ],
        onReveal: () => {},
      }),
    );
    const summary = container.querySelector(".problems-view__summary");
    expect(summary?.textContent).toContain("\n\nAffects block lut.");
  });
});
