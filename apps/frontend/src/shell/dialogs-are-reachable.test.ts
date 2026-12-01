import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { listPaletteActions } from "../palette/registry-bridge";

/**
 * A dialog `ShellDialogs` listens for must be one something opens.
 *
 * Three of the five were not (#333). `gensim:open-model-params`, `gensim:open-about` and
 * `gensim:open-shortcuts` each appeared exactly twice in the whole repository — the
 * `addEventListener` and the matching `removeEventListener` — with nothing anywhere dispatching
 * them. One of the three hosted the entire `.PARAM` editor, so a sheet's parameters could only
 * be written by hand-editing the `.gsim_sch` as JSON, and #330's fix to that panel could not be
 * driven in a real VS Code window at all.
 *
 * `commands-are-reachable.test.ts` would not have caught it. That test starts from the `switch`
 * in `App.tsx`: a command id with no handler case is outside it, and these three had no case to
 * be absent from. The hole was on the other side of the event — a listener with no sender —
 * which nothing checked from either direction.
 *
 * So this test starts from the listener, the way #333 was found: for each `gensim:open-*` event
 * `ShellDialogs` subscribes to, some other source file must construct that same `CustomEvent`.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = join(HERE, "..");
const SHELL_DIALOGS = join(HERE, "ShellDialogs.tsx");

/** Every `.ts`/`.tsx` under `src/`, except `ShellDialogs` itself and test files. */
function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...sourceFiles(path));
    } else if (
      /\.tsx?$/.test(entry.name) &&
      !/\.test\.tsx?$/.test(entry.name) &&
      path !== SHELL_DIALOGS
    ) {
      out.push(path);
    }
  }
  return out;
}

describe("every dialog ShellDialogs hosts can be opened", () => {
  const shellDialogs = readFileSync(SHELL_DIALOGS, "utf8");
  const listened = [
    ...new Set(
      [...shellDialogs.matchAll(/addEventListener\("(gensim:open-[\w-]+)"/g)].map((m) => m[1]),
    ),
  ].sort();
  const corpus = sourceFiles(SRC).map((path) => ({
    path: relative(SRC, path),
    text: readFileSync(path, "utf8"),
  }));

  it("finds the listeners at all, so an empty sweep cannot pass", () => {
    // Without this, a regex that stopped matching would make every assertion below vacuous —
    // which is the failure mode that let #333 live in a file whose own header listed all five.
    expect(listened.length).toBeGreaterThanOrEqual(4);
    expect(listened).toContain("gensim:open-model-params");
  });

  it("dispatches each one from somewhere else in the app", () => {
    const unsent = listened.filter(
      (event) => !corpus.some((file) => file.text.includes(`new CustomEvent("${event}")`)),
    );
    expect(unsent).toEqual([]);
  });

  it("reaches each sender from a binding a user can invoke", () => {
    // Dispatching is not enough on its own: the sender has to sit in a command the palette
    // offers, which is the surface #322 established as the route in. Each event is matched to
    // the `case` label immediately above its dispatch in `App.tsx`.
    const app = readFileSync(join(SRC, "App.tsx"), "utf8");
    const bound = new Set(listPaletteActions().map((action) => action.id));
    const orphaned = listened.filter((event) => {
      const at = app.indexOf(`new CustomEvent("${event}")`);
      if (at < 0) return true;
      const cases = [...app.slice(0, at).matchAll(/case "([\w.-]+)":/g)];
      const owner = cases.at(-1)?.[1];
      return owner === undefined || !bound.has(owner);
    });
    expect(orphaned).toEqual([]);
  });

  it("leaves no listener for a dialog that was deleted rather than wired", () => {
    // About went, so its event must be gone from the file too — a stale listener is how the
    // header came to advertise a door that was not there.
    expect(shellDialogs).not.toContain("gensim:open-about");
  });
});
