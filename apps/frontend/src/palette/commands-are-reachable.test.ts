import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { listPaletteActions } from "./registry-bridge";

/**
 * A command `App.tsx` handles must be one something can invoke.
 *
 * `view.toggle-theme` was not. It appeared exactly once in the repository — in the `switch` that
 * handled it — with no chord, no palette entry, no menu item and no VS Code command (#322). The
 * handler had been written, and nothing ever called it, which also meant #221's stored theme
 * override could never be written: there was no gesture to write it.
 *
 * Nothing would have noticed. `check-keymap.mjs` checks that every chord documented in the spec
 * is registered, and `keymap-chords-are-producible.test.ts` checks that every registered chord is
 * a keystroke someone can make. Both start from the binding. A handler with no binding at all is
 * outside both.
 *
 * **Reachable does not mean "in `keyBindings`".** Plenty of commands are reached by a button and
 * should never claim a chord — `symbol.save` from the symbol editor's toolbar, `transform.flip-v`
 * from the schematic toolbar. So the test is the one that found #322: does the id appear anywhere
 * outside the file that handles it?
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = join(HERE, "..");
const HANDLER = join(SRC, "App.tsx");

/**
 * Handlers with no way in, each one a decision rather than a wiring job — see #326. The list is
 * explicit so that a *new* unreachable handler fails this test instead of joining a silent
 * majority, and it is meant to shrink to nothing.
 */
const KNOWN_UNREACHABLE = new Set([
  "canvas.tool-label", // a Label tool, if the tool behind it exists
  "examples.insert-buck", // a development shortcut the bundled examples superseded
  "file.import-netlist", // host-file-actions.test.ts asserts the host router returns false for it
]);

/** Every `.ts`/`.tsx` under `src/`, except the handler itself and test files. */
function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...sourceFiles(path));
    } else if (
      /\.tsx?$/.test(entry.name) &&
      !/\.test\.tsx?$/.test(entry.name) &&
      path !== HANDLER
    ) {
      out.push(path);
    }
  }
  return out;
}

describe("every handled command is reachable", () => {
  const handled = [
    ...new Set(
      [...readFileSync(HANDLER, "utf8").matchAll(/case "([a-z][\w.-]*)":/g)].map((m) => m[1]),
    ),
  ].sort();
  const bound = new Set(listPaletteActions().map((a) => a.id));
  const corpus = sourceFiles(SRC).map((path) => ({
    path: relative(SRC, path),
    text: readFileSync(path, "utf8"),
  }));

  it("finds the handlers at all, so an empty sweep cannot pass", () => {
    // Without this, a regex that stopped matching would make every assertion below vacuous.
    expect(handled.length).toBeGreaterThan(80);
    expect(handled).toContain("view.toggle-theme");
  });

  it("reaches each one from a binding or from some other source file", () => {
    const unreachable = handled.filter((id) => {
      if (bound.has(id)) return false;
      return !corpus.some((file) => file.text.includes(`"${id}"`));
    });
    expect(unreachable.filter((id) => !KNOWN_UNREACHABLE.has(id))).toEqual([]);
  });

  it("keeps the allowlist honest, so a fixed one cannot sit in it forever", () => {
    // A stale entry here is as bad as a missing one: it would hide the next regression behind a
    // name that no longer applies.
    const stillUnreachable = [...KNOWN_UNREACHABLE].filter(
      (id) => !bound.has(id) && !corpus.some((file) => file.text.includes(`"${id}"`)),
    );
    expect([...KNOWN_UNREACHABLE].sort()).toEqual(stillUnreachable.sort());
  });
});
